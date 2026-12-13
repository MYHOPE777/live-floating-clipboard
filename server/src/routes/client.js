import express from 'express';
import {
  asyncHandler,
  dbAll,
  dbGet,
  dbRun,
  dbTx,
  formatBjTime,
  parseBjTimeMs,
} from '../db.js';
import { addSseClient } from '../sse.js';
import { getClientIp, recordAndCheckIp, touchUserIpActivity } from '../ipGuard.js';

export const clientRouter = express.Router();

function sanitizePlatform(p) {
  const v = String(p || '').toLowerCase();
  if (v === 'android' || v === 'ios' || v === 'web') return v;
  return 'web';
}

async function verifyClientBinding(userId, deviceId) {
  if (!userId || !deviceId) {
    return { ok: false, status: 401, message: '缺少用户或设备凭证，请重新绑定抖音昵称' };
  }
  const user = await dbGet(
    'SELECT id, nickname, remark, device_id, platform, is_active FROM users WHERE id = ?',
    [userId]
  );
  if (!user) return { ok: false, status: 404, message: '未找到用户，请重新输入抖音昵称' };
  if (!user.is_active) {
    return { ok: false, status: 403, message: '该账号已被管理员停用，请联系管理员' };
  }
  if (!user.device_id || user.device_id !== deviceId) {
    return {
      ok: false,
      status: 403,
      message: '设备绑定已失效或在其他设备登录，请重新绑定抖音昵称',
    };
  }
  return { ok: true, user };
}

// 1. 手动输入抖音账号昵称：自动匹配后台预录用户或创建新用户，并绑定 device_id 防冒用
clientRouter.post(
  '/profile',
  asyncHandler(async (req, res) => {
    const rawNickname = String(req.body?.nickname || '').trim();
    const deviceId = String(req.body?.device_id || '').trim().slice(0, 100);
    const platform = sanitizePlatform(req.body?.platform);

    if (!rawNickname) {
      return res.status(400).json({ code: 400, message: '请输入你的抖音账号昵称' });
    }
    if (rawNickname.length > 50) {
      return res.status(400).json({ code: 400, message: '昵称长度不能超过 50 个字' });
    }
    if (!deviceId) {
      return res.status(400).json({ code: 400, message: '缺少设备标识，请刷新页面重试' });
    }

    const existing = await dbGet(
      'SELECT id, nickname, remark, device_id, platform, is_active FROM users WHERE nickname = ?',
      [rawNickname]
    );

    if (existing) {
      if (!existing.is_active) {
        return res.status(403).json({ code: 403, message: '该账号已被管理员停用，请联系管理员' });
      }
      if (existing.device_id && existing.device_id !== deviceId) {
        return res.status(409).json({
          code: 409,
          message: '该抖音昵称已绑定其他手机，如已更换手机请联系管理员在后台「解绑设备」',
        });
      }
      await dbRun(
        `UPDATE users
         SET device_id = ?,
             platform = ?,
             last_active_at = datetime('now', '+8 hours')
         WHERE id = ?`,
        [deviceId, platform, existing.id]
      );

      const updated = await dbGet(
        'SELECT id, nickname, remark, device_id, platform, is_active FROM users WHERE id = ?',
        [existing.id]
      );

      const ipCheck = await recordAndCheckIp(req, updated);
      if (ipCheck.blocked) {
        return res.status(403).json({
          code: 4031,
          message: ipCheck.message,
          data: { user: updated, ip_blocked: true, ip: ipCheck.ip, count: ipCheck.count },
        });
      }

      return res.json({ code: 0, message: 'ok', data: { user: updated, is_new: false } });
    }

    const info = await dbRun(
      `INSERT INTO users (nickname, device_id, platform, is_active, last_active_at)
       VALUES (?, ?, ?, 1, datetime('now', '+8 hours'))`,
      [rawNickname, deviceId, platform]
    );

    const created = await dbGet(
      'SELECT id, nickname, remark, device_id, platform, is_active FROM users WHERE id = ?',
      [info.lastInsertRowid]
    );

    const ipCheck = await recordAndCheckIp(req, created);
    if (ipCheck.blocked) {
      return res.status(403).json({
        code: 4031,
        message: ipCheck.message,
        data: { user: created, ip_blocked: true, ip: ipCheck.ip, count: ipCheck.count },
      });
    }

    return res.json({ code: 0, message: 'ok', data: { user: created, is_new: true } });
  })
);

// 2. 按人定向拉取：严格校验设备绑定 + 同 IP 封控
clientRouter.get(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    const userId = Number(req.query.user_id || 0);
    const deviceId = String(req.query.device_id || '').trim();

    const check = await verifyClientBinding(userId, deviceId);
    if (!check.ok) {
      return res.status(check.status).json({ code: check.status, message: check.message });
    }
    const { user } = check;

    const ipCheck = await recordAndCheckIp(req, user);
    if (ipCheck.blocked) {
      return res.status(403).json({
        code: 4031,
        message: ipCheck.message,
        data: { ip_blocked: true, ip: ipCheck.ip, count: ipCheck.count },
      });
    }

    await dbRun("UPDATE users SET last_active_at = datetime('now', '+8 hours') WHERE id = ?", [
      user.id,
    ]);

    const campaigns = await dbAll(
      `SELECT c.id, c.name, c.status, c.sort_order, c.updated_at
       FROM campaigns c
       INNER JOIN campaign_users cu ON cu.campaign_id = c.id
       WHERE cu.user_id = ? AND c.status = 'active'
       ORDER BY c.sort_order ASC, c.id DESC`,
      [user.id]
    );

    const resultCampaigns = [];
    for (const camp of campaigns) {
      const groups = await dbAll(
        `SELECT id, campaign_id, name, sort_order
         FROM script_groups
         WHERE campaign_id = ? AND deleted_at IS NULL AND is_active = 1
         ORDER BY sort_order ASC, id ASC`,
        [camp.id]
      );
      const groupList = [];
      for (const g of groups) {
        const scripts = await dbAll(
          `SELECT id, group_id, title, content, sort_order, published_at, expires_at, updated_at,
                  CASE
                    WHEN expires_at IS NOT NULL THEN CAST((julianday(expires_at) - julianday(datetime('now', '+8 hours'))) * 86400 AS INTEGER)
                    ELSE NULL
                  END AS remaining_seconds
           FROM scripts
           WHERE group_id = ? AND deleted_at IS NULL AND is_active = 1
             AND (expires_at IS NULL OR expires_at > datetime('now', '+8 hours'))
           ORDER BY CASE WHEN expires_at IS NOT NULL THEN 0 ELSE 1 END, sort_order ASC, id ASC`,
          [g.id]
        );
        groupList.push({ ...g, scripts });
      }
      resultCampaigns.push({ ...camp, groups: groupList });
    }

    return res.json({
      code: 0,
      message: 'ok',
      data: {
        user,
        campaigns: resultCampaigns,
        server_time: new Date().toISOString(),
      },
    });
  })
);

// 3. SSE 实时同步频道（校验设备绑定 + 心跳自动续期活跃 IP）
clientRouter.get(
  '/events',
  asyncHandler(async (req, res) => {
    const userId = Number(req.query.user_id || 0);
    const deviceId = String(req.query.device_id || '').trim();
    const check = await verifyClientBinding(userId, deviceId);
    if (!check.ok) {
      return res.status(check.status).json({ code: check.status, message: check.message });
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clientIp = getClientIp(req);
    addSseClient(res, userId, () => {
      touchUserIpActivity(clientIp, check.user.id);
    });

    await recordAndCheckIp(req, check.user);
  })
);

// 4. 复制行为上报（设备校验 + 同IP拦截 + 排班校验 + 限时防伪造时间 + 幂等去重）
clientRouter.post(
  '/copy-logs',
  asyncHandler(async (req, res) => {
    const userId = Number(req.body?.user_id || 0);
    const deviceId = String(req.body?.device_id || '').trim().slice(0, 100);
    const logs = Array.isArray(req.body?.logs) ? req.body.logs : [];

    if (!userId || !deviceId || logs.length === 0) {
      return res.status(400).json({ code: 400, message: '缺少身份参数或上报记录为空' });
    }
    if (logs.length > 100) {
      return res.status(400).json({ code: 400, message: '单次最多补报 100 条记录' });
    }

    const check = await verifyClientBinding(userId, deviceId);
    if (!check.ok) {
      return res.status(check.status).json({ code: check.status, message: check.message });
    }
    const { user } = check;

    const ipCheck = await recordAndCheckIp(req, user);
    if (ipCheck.blocked) {
      return res.status(403).json({
        code: 4031,
        message: ipCheck.message,
        data: { ip_blocked: true, ip: ipCheck.ip, count: ipCheck.count },
      });
    }

    const { accepted, ignored } = await dbTx(async (tx) => {
      let acc = 0;
      let ign = 0;
      const serverNowMs = Date.now();

      for (const item of logs) {
        const eventId = String(item?.client_event_id || '').trim().slice(0, 80);
        const scriptId = Number(item?.script_id || 0);
        const source =
          item?.source === 'android_floating_web' ? 'android_floating_web' : 'ios_pwa';

        if (!eventId || !scriptId) {
          ign++;
          continue;
        }

        const script = await tx.get(
          `SELECT s.id, s.title, s.content, s.published_at, s.expires_at, g.campaign_id
           FROM scripts s
           INNER JOIN script_groups g ON g.id = s.group_id
           WHERE s.id = ?`,
          [scriptId]
        );
        if (!script) {
          ign++;
          continue;
        }

        const assigned = await tx.get(
          'SELECT 1 AS ok FROM campaign_users WHERE campaign_id = ? AND user_id = ?',
          [script.campaign_id, user.id]
        );
        if (!assigned) {
          ign++;
          continue;
        }

        let copiedMs = serverNowMs;
        if (item?.copied_at) {
          const parsed = new Date(item.copied_at);
          if (!Number.isNaN(parsed.getTime())) {
            const t = parsed.getTime();
            if (t <= serverNowMs + 30000 && t >= serverNowMs - 12 * 3600 * 1000) {
              copiedMs = t;
            }
          }
        }

        const isTimed = script.expires_at ? 1 : 0;
        let responseSeconds = null;
        if (isTimed) {
          const expiresMs = parseBjTimeMs(script.expires_at);
          const pubMs = parseBjTimeMs(script.published_at);
          if (
            !Number.isNaN(expiresMs) &&
            (serverNowMs > expiresMs + 60000 || copiedMs > expiresMs + 15000)
          ) {
            ign++;
            continue;
          }
          if (!Number.isNaN(pubMs) && copiedMs < pubMs) {
            copiedMs = Math.max(pubMs, serverNowMs);
          }
          if (!Number.isNaN(pubMs)) {
            responseSeconds = Math.max(0, Math.round((copiedMs - pubMs) / 1000));
          }
        }

        const copiedAt = formatBjTime(copiedMs);

        const info = await tx.run(
          `INSERT OR IGNORE INTO copy_logs (
             client_event_id, user_id, device_id, nickname_snapshot,
             campaign_id, script_id, script_title_snapshot, script_content_snapshot,
             is_timed_script, response_seconds, source, copied_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            eventId,
            user.id,
            deviceId,
            user.nickname,
            script.campaign_id,
            script.id,
            script.title,
            script.content,
            isTimed,
            responseSeconds,
            source,
            copiedAt,
          ]
        );
        if (info.changes > 0) acc++;
        else ign++;
      }

      await tx.run("UPDATE users SET last_active_at = datetime('now', '+8 hours') WHERE id = ?", [
        user.id,
      ]);
      return { accepted: acc, ignored: ign };
    });

    return res.json({
      code: 0,
      message: 'ok',
      data: { accepted, ignored, total: logs.length },
    });
  })
);
