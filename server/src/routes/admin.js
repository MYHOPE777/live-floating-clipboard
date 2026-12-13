import express from 'express';
import {
  asyncHandler,
  dbAll,
  dbGet,
  dbRun,
  dbTx,
  isCloudDb,
  parseBjTimeMs,
  verifyPassword,
} from '../db.js';
import { requireAdmin, signToken } from '../auth.js';
import { broadcastScriptsUpdated, getOnlineClientCount } from '../sse.js';
import { clearIpActivity, listIpConflicts, setIpGuardConfig } from '../ipGuard.js';

export const adminRouter = express.Router();

function escapeCsvCell(val) {
  let str = String(val ?? '');
  if (/^[\t\r]*[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// 1. 管理员登录
adminRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      return res.status(400).json({ code: 400, message: '请输入账号和密码' });
    }

    const admin = await dbGet('SELECT id, username, password_hash FROM admins WHERE username = ?', [
      username,
    ]);

    if (!admin || !verifyPassword(password, admin.password_hash)) {
      return res.status(401).json({ code: 401, message: '账号或密码错误' });
    }

    const token = signToken({ adminId: admin.id, username: admin.username });
    return res.json({
      code: 0,
      message: 'ok',
      data: { token, username: admin.username },
    });
  })
);

adminRouter.use(requireAdmin);

// 系统状态
adminRouter.get('/status', (req, res) => {
  res.json({
    code: 0,
    message: 'ok',
    data: {
      online_clients: getOnlineClientCount(),
      admin: req.admin.username,
      storage_mode: isCloudDb ? 'cloud_turso' : 'local_sqlite',
    },
  });
});

// ==================== 同 Wi-Fi / 同 IP 封控管理 ====================

adminRouter.get(
  '/ip-guard',
  asyncHandler(async (req, res) => {
    res.json({ code: 0, message: 'ok', data: await listIpConflicts() });
  })
);

adminRouter.put(
  '/ip-guard',
  asyncHandler(async (req, res) => {
    const cfg = await setIpGuardConfig({
      enabled: req.body?.enabled,
      window_minutes: req.body?.window_minutes,
    });
    broadcastScriptsUpdated('ip_guard_updated');
    res.json({ code: 0, message: 'ok', data: cfg });
  })
);

adminRouter.post(
  '/ip-guard/clear',
  asyncHandler(async (req, res) => {
    const ip = String(req.body?.ip || '').trim();
    await clearIpActivity(ip);
    broadcastScriptsUpdated('ip_guard_cleared');
    res.json({ code: 0, message: 'ok' });
  })
);

// ==================== 用户管理 ====================

adminRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const keyword = String(req.query.keyword || '').trim();
    let rows;
    if (keyword) {
      const like = `%${keyword}%`;
      rows = await dbAll(
        `SELECT id, nickname, remark, device_id, platform, is_active, last_active_at, created_at
         FROM users
         WHERE nickname LIKE ? OR remark LIKE ?
         ORDER BY is_active DESC, id DESC`,
        [like, like]
      );
    } else {
      rows = await dbAll(
        `SELECT id, nickname, remark, device_id, platform, is_active, last_active_at, created_at
         FROM users
         ORDER BY is_active DESC, id DESC`
      );
    }
    res.json({ code: 0, message: 'ok', data: rows });
  })
);

adminRouter.post(
  '/users',
  asyncHandler(async (req, res) => {
    const nickname = String(req.body?.nickname || '').trim();
    const remark = String(req.body?.remark || '').trim().slice(0, 100);
    if (!nickname) {
      return res.status(400).json({ code: 400, message: '抖音账号昵称不能为空' });
    }
    if (nickname.length > 50) {
      return res.status(400).json({ code: 400, message: '抖音昵称长度不能超过 50 个字' });
    }
    try {
      const info = await dbRun('INSERT INTO users (nickname, remark, is_active) VALUES (?, ?, 1)', [
        nickname,
        remark,
      ]);
      const created = await dbGet('SELECT * FROM users WHERE id = ?', [info.lastInsertRowid]);
      return res.json({ code: 0, message: 'ok', data: created });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ code: 409, message: '该抖音昵称已存在，请勿重复添加' });
      }
      throw err;
    }
  })
);

adminRouter.post(
  '/users/batch',
  asyncHandler(async (req, res) => {
    const text = String(req.body?.text || '');
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return res.status(400).json({ code: 400, message: '请输入至少一个抖音昵称' });
    }

    const result = await dbTx(async (tx) => {
      let added = 0;
      let skipped = 0;
      for (const line of lines) {
        const [nickPart, remarkPart = ''] = line.split(/[,，\t]/);
        const nick = nickPart.trim().slice(0, 50);
        if (!nick) continue;
        const info = await tx.run(
          'INSERT OR IGNORE INTO users (nickname, remark, is_active) VALUES (?, ?, 1)',
          [nick, remarkPart.trim().slice(0, 100)]
        );
        if (info.changes > 0) added++;
        else skipped++;
      }
      return { added, skipped };
    });

    res.json({ code: 0, message: 'ok', data: result });
  })
);

adminRouter.put(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = await dbGet('SELECT * FROM users WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    const nickname =
      req.body?.nickname !== undefined ? String(req.body.nickname).trim() : existing.nickname;
    const remark =
      req.body?.remark !== undefined ? String(req.body.remark).trim().slice(0, 100) : existing.remark;
    const isActive =
      req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;
    const deviceId = req.body?.unbind_device ? null : existing.device_id;

    if (!nickname) {
      return res.status(400).json({ code: 400, message: '抖音昵称不能为空' });
    }
    if (nickname.length > 50) {
      return res.status(400).json({ code: 400, message: '抖音昵称长度不能超过 50 个字' });
    }

    try {
      await dbRun(
        'UPDATE users SET nickname = ?, remark = ?, is_active = ?, device_id = ? WHERE id = ?',
        [nickname, remark, isActive, deviceId, id]
      );
      const updated = await dbGet('SELECT * FROM users WHERE id = ?', [id]);
      broadcastScriptsUpdated('user_updated', [id]);
      res.json({ code: 0, message: 'ok', data: updated });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ code: 409, message: '该抖音昵称已被占用' });
      }
      throw err;
    }
  })
);

adminRouter.delete(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await dbGet('SELECT COUNT(*) AS cnt FROM copy_logs WHERE user_id = ?', [id]);
    if ((row?.cnt || 0) > 0) {
      await dbRun('UPDATE users SET is_active = 0 WHERE id = ?', [id]);
      await dbRun('DELETE FROM campaign_users WHERE user_id = ?', [id]);
      broadcastScriptsUpdated('user_disabled', [id]);
      return res.json({
        code: 0,
        message: '该用户已有历史复制记录，已自动转为「停用」以保留历史工作量账本',
        data: { soft_disabled: true },
      });
    }
    await dbRun('DELETE FROM users WHERE id = ?', [id]);
    broadcastScriptsUpdated('user_deleted', [id]);
    res.json({ code: 0, message: 'ok', data: { soft_disabled: false } });
  })
);

// ==================== 场次（轮次）与排班管理 ====================

adminRouter.get(
  '/campaigns',
  asyncHandler(async (req, res) => {
    const rows = await dbAll(
      `SELECT
         c.id, c.name, c.status, c.sort_order, c.created_at, c.updated_at,
         (SELECT COUNT(*) FROM campaign_users cu WHERE cu.campaign_id = c.id) AS assigned_user_count,
         (SELECT COUNT(*) FROM scripts s
          INNER JOIN script_groups g ON g.id = s.group_id
          WHERE g.campaign_id = c.id AND g.deleted_at IS NULL AND s.deleted_at IS NULL AND s.is_active = 1) AS active_script_count,
         (SELECT COUNT(*) FROM copy_logs cl WHERE cl.campaign_id = c.id) AS total_copy_count
       FROM campaigns c
       ORDER BY CASE WHEN c.status = 'active' THEN 0 ELSE 1 END, c.sort_order ASC, c.id DESC`
    );
    res.json({ code: 0, message: 'ok', data: rows });
  })
);

adminRouter.post(
  '/campaigns',
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const sortOrder = Number(req.body?.sort_order || 0);
    if (!name) {
      return res.status(400).json({ code: 400, message: '场次名称不能为空' });
    }
    const info = await dbRun('INSERT INTO campaigns (name, status, sort_order) VALUES (?, ?, ?)', [
      name,
      'active',
      sortOrder,
    ]);
    const created = await dbGet('SELECT * FROM campaigns WHERE id = ?', [info.lastInsertRowid]);
    broadcastScriptsUpdated('campaign_created');
    res.json({ code: 0, message: 'ok', data: created });
  })
);

adminRouter.put(
  '/campaigns/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = await dbGet('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ code: 404, message: '场次不存在' });

    const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
    const status =
      req.body?.status === 'archived' || req.body?.status === 'active'
        ? req.body.status
        : existing.status;
    const sortOrder =
      req.body?.sort_order !== undefined ? Number(req.body.sort_order) : existing.sort_order;

    if (!name) return res.status(400).json({ code: 400, message: '场次名称不能为空' });

    await dbRun(
      `UPDATE campaigns SET name = ?, status = ?, sort_order = ?, updated_at = datetime('now', '+8 hours') WHERE id = ?`,
      [name, status, sortOrder, id]
    );
    const updated = await dbGet('SELECT * FROM campaigns WHERE id = ?', [id]);
    broadcastScriptsUpdated('campaign_updated');
    res.json({ code: 0, message: 'ok', data: updated });
  })
);

adminRouter.delete(
  '/campaigns/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await dbGet('SELECT COUNT(*) AS cnt FROM copy_logs WHERE campaign_id = ?', [id]);
    if ((row?.cnt || 0) > 0) {
      await dbRun(
        "UPDATE campaigns SET status = 'archived', updated_at = datetime('now', '+8 hours') WHERE id = ?",
        [id]
      );
      broadcastScriptsUpdated('campaign_archived');
      return res.json({
        code: 0,
        message: '该场次已有复制记录，已自动归档以保留历史工作量报表',
        data: { archived: true },
      });
    }
    await dbRun('DELETE FROM campaigns WHERE id = ?', [id]);
    broadcastScriptsUpdated('campaign_deleted');
    res.json({ code: 0, message: 'ok', data: { archived: false } });
  })
);

adminRouter.post(
  '/campaigns/:id/clone',
  asyncHandler(async (req, res) => {
    const sourceId = Number(req.params.id);
    const source = await dbGet('SELECT * FROM campaigns WHERE id = ?', [sourceId]);
    if (!source) return res.status(404).json({ code: 404, message: '原场次不存在' });

    const newName = String(req.body?.name || `${source.name} (新轮次)`).trim();
    const cloneUsers = Boolean(req.body?.clone_users);

    const newCampaignId = await dbTx(async (tx) => {
      const campInfo = await tx.run(
        'INSERT INTO campaigns (name, status, sort_order) VALUES (?, ?, ?)',
        [newName, 'active', source.sort_order]
      );
      const cid = campInfo.lastInsertRowid;

      const groups = await tx.all(
        'SELECT * FROM script_groups WHERE campaign_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, id ASC',
        [sourceId]
      );

      for (const g of groups) {
        const gInfo = await tx.run(
          'INSERT INTO script_groups (campaign_id, name, sort_order, is_active) VALUES (?, ?, ?, ?)',
          [cid, g.name, g.sort_order, g.is_active]
        );
        const newGroupId = gInfo.lastInsertRowid;
        const scripts = await tx.all(
          'SELECT * FROM scripts WHERE group_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, id ASC',
          [g.id]
        );
        for (const s of scripts) {
          await tx.run(
            "INSERT INTO scripts (group_id, title, content, sort_order, is_active, published_at) VALUES (?, ?, ?, ?, ?, datetime('now', '+8 hours'))",
            [newGroupId, s.title, s.content, s.sort_order, s.is_active]
          );
        }
      }

      if (cloneUsers) {
        const assigned = await tx.all(
          'SELECT user_id FROM campaign_users WHERE campaign_id = ?',
          [sourceId]
        );
        for (const a of assigned) {
          await tx.run('INSERT OR IGNORE INTO campaign_users (campaign_id, user_id) VALUES (?, ?)', [
            cid,
            a.user_id,
          ]);
        }
      }
      return cid;
    });

    const created = await dbGet('SELECT * FROM campaigns WHERE id = ?', [newCampaignId]);
    broadcastScriptsUpdated('campaign_cloned');
    res.json({ code: 0, message: 'ok', data: created });
  })
);

adminRouter.get(
  '/campaigns/:id/users',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.params.id);
    const rows = await dbAll(
      `SELECT u.id, u.nickname, u.remark, u.platform, u.is_active, cu.assigned_at
       FROM campaign_users cu
       INNER JOIN users u ON u.id = cu.user_id
       WHERE cu.campaign_id = ?
       ORDER BY u.id ASC`,
      [campaignId]
    );
    res.json({
      code: 0,
      message: 'ok',
      data: {
        user_ids: rows.map((r) => r.id),
        users: rows,
      },
    });
  })
);

adminRouter.put(
  '/campaigns/:id/users',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.params.id);
    const camp = await dbGet('SELECT id FROM campaigns WHERE id = ?', [campaignId]);
    if (!camp) return res.status(404).json({ code: 404, message: '场次不存在' });

    const userIds = Array.isArray(req.body?.user_ids)
      ? [...new Set(req.body.user_ids.map((n) => Number(n)).filter((n) => n > 0))]
      : [];

    await dbTx(async (tx) => {
      await tx.run('DELETE FROM campaign_users WHERE campaign_id = ?', [campaignId]);
      for (const uid of userIds) {
        await tx.run('INSERT OR IGNORE INTO campaign_users (campaign_id, user_id) VALUES (?, ?)', [
          campaignId,
          uid,
        ]);
      }
      await tx.run("UPDATE campaigns SET updated_at = datetime('now', '+8 hours') WHERE id = ?", [
        campaignId,
      ]);
    });

    broadcastScriptsUpdated('assignment_updated');
    res.json({
      code: 0,
      message: 'ok',
      data: { campaign_id: campaignId, assigned_count: userIds.length },
    });
  })
);

adminRouter.post(
  '/campaigns/:id/clear-scripts',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.params.id);
    const camp = await dbGet('SELECT id FROM campaigns WHERE id = ?', [campaignId]);
    if (!camp) return res.status(404).json({ code: 404, message: '场次不存在' });

    const clearUsers = Boolean(req.body?.clear_users);
    const archiveCampaign = Boolean(req.body?.archive_campaign);

    const { clearedGroups, clearedScripts } = await dbTx(async (tx) => {
      const sInfo = await tx.run(
        `UPDATE scripts
         SET deleted_at = datetime('now', '+8 hours')
         WHERE deleted_at IS NULL
           AND group_id IN (SELECT id FROM script_groups WHERE campaign_id = ?)`,
        [campaignId]
      );
      const gInfo = await tx.run(
        `UPDATE script_groups
         SET deleted_at = datetime('now', '+8 hours')
         WHERE campaign_id = ? AND deleted_at IS NULL`,
        [campaignId]
      );
      if (clearUsers) {
        await tx.run('DELETE FROM campaign_users WHERE campaign_id = ?', [campaignId]);
      }
      if (archiveCampaign) {
        await tx.run(
          "UPDATE campaigns SET status = 'archived', updated_at = datetime('now', '+8 hours') WHERE id = ?",
          [campaignId]
        );
      } else {
        await tx.run("UPDATE campaigns SET updated_at = datetime('now', '+8 hours') WHERE id = ?", [
          campaignId,
        ]);
      }
      return { clearedGroups: gInfo.changes, clearedScripts: sInfo.changes };
    });

    broadcastScriptsUpdated('scripts_cleared');
    res.json({
      code: 0,
      message: 'ok',
      data: { cleared_groups: clearedGroups, cleared_scripts: clearedScripts },
    });
  })
);

adminRouter.get(
  '/campaigns/:id/tree',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.params.id);
    const groups = await dbAll(
      `SELECT id, campaign_id, name, sort_order, is_active
       FROM script_groups
       WHERE campaign_id = ? AND deleted_at IS NULL
       ORDER BY sort_order ASC, id ASC`,
      [campaignId]
    );

    const tree = [];
    for (const g of groups) {
      const scripts = await dbAll(
        `SELECT id, group_id, title, content, sort_order, is_active, published_at, expires_at, updated_at,
                CASE
                  WHEN expires_at IS NOT NULL THEN CAST((julianday(expires_at) - julianday(datetime('now', '+8 hours'))) * 86400 AS INTEGER)
                  ELSE NULL
                END AS remaining_seconds
         FROM scripts
         WHERE group_id = ? AND deleted_at IS NULL
         ORDER BY sort_order ASC, id ASC`,
        [g.id]
      );
      tree.push({ ...g, scripts });
    }

    res.json({ code: 0, message: 'ok', data: tree });
  })
);

// ==================== 分组管理 ====================

adminRouter.post(
  '/groups',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.body?.campaign_id || 0);
    const name = String(req.body?.name || '').trim();
    const sortOrder = Number(req.body?.sort_order || 0);
    if (!campaignId || !name) {
      return res.status(400).json({ code: 400, message: '场次和分组名称不能为空' });
    }
    const info = await dbRun(
      'INSERT INTO script_groups (campaign_id, name, sort_order, is_active) VALUES (?, ?, ?, 1)',
      [campaignId, name, sortOrder]
    );
    const created = await dbGet('SELECT * FROM script_groups WHERE id = ?', [info.lastInsertRowid]);
    broadcastScriptsUpdated('group_created');
    res.json({ code: 0, message: 'ok', data: created });
  })
);

adminRouter.put(
  '/groups/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = await dbGet(
      'SELECT * FROM script_groups WHERE id = ? AND deleted_at IS NULL',
      [id]
    );
    if (!existing) return res.status(404).json({ code: 404, message: '分组不存在' });

    const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
    const sortOrder =
      req.body?.sort_order !== undefined ? Number(req.body.sort_order) : existing.sort_order;
    const isActive =
      req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;

    if (!name) return res.status(400).json({ code: 400, message: '分组名称不能为空' });

    await dbRun(
      'UPDATE script_groups SET name = ?, sort_order = ?, is_active = ? WHERE id = ?',
      [name, sortOrder, isActive, id]
    );
    broadcastScriptsUpdated('group_updated');
    res.json({ code: 0, message: 'ok', data: await dbGet('SELECT * FROM script_groups WHERE id = ?', [id]) });
  })
);

adminRouter.delete(
  '/groups/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    await dbTx(async (tx) => {
      await tx.run(
        "UPDATE scripts SET deleted_at = datetime('now', '+8 hours') WHERE group_id = ? AND deleted_at IS NULL",
        [id]
      );
      await tx.run(
        "UPDATE script_groups SET deleted_at = datetime('now', '+8 hours') WHERE id = ? AND deleted_at IS NULL",
        [id]
      );
    });
    broadcastScriptsUpdated('group_deleted');
    res.json({ code: 0, message: 'ok' });
  })
);

// ==================== 话术管理 ====================

adminRouter.post(
  '/scripts',
  asyncHandler(async (req, res) => {
    const groupId = Number(req.body?.group_id || 0);
    const title = String(req.body?.title || '').trim();
    const content = String(req.body?.content || '').trim();
    const sortOrder = Number(req.body?.sort_order || 0);
    const ttlMinutes = Math.max(0, Math.min(180, Number(req.body?.ttl_minutes || 0)));

    if (!groupId || !title || !content) {
      return res.status(400).json({ code: 400, message: '分组、话术标题和正文不能为空' });
    }

    let info;
    if (ttlMinutes > 0) {
      info = await dbRun(
        `INSERT INTO scripts (group_id, title, content, sort_order, is_active, published_at, expires_at)
         VALUES (?, ?, ?, ?, 1, datetime('now', '+8 hours'), datetime('now', '+8 hours', ?))`,
        [groupId, title, content, sortOrder, `+${ttlMinutes} minutes`]
      );
    } else {
      info = await dbRun(
        `INSERT INTO scripts (group_id, title, content, sort_order, is_active, published_at, expires_at)
         VALUES (?, ?, ?, ?, 1, datetime('now', '+8 hours'), NULL)`,
        [groupId, title, content, sortOrder]
      );
    }

    const created = await dbGet('SELECT * FROM scripts WHERE id = ?', [info.lastInsertRowid]);
    broadcastScriptsUpdated(ttlMinutes > 0 ? 'timed_script_created' : 'script_created');
    res.json({ code: 0, message: 'ok', data: created });
  })
);

adminRouter.put(
  '/scripts/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = await dbGet('SELECT * FROM scripts WHERE id = ? AND deleted_at IS NULL', [id]);
    if (!existing) return res.status(404).json({ code: 404, message: '话术不存在' });

    const title = req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;
    const content =
      req.body?.content !== undefined ? String(req.body.content).trim() : existing.content;
    const sortOrder =
      req.body?.sort_order !== undefined ? Number(req.body.sort_order) : existing.sort_order;
    const isActive =
      req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;

    if (!title || !content) {
      return res.status(400).json({ code: 400, message: '话术标题和正文不能为空' });
    }

    if (req.body?.ttl_minutes !== undefined && Number(req.body.ttl_minutes) >= 0) {
      const ttlMinutes = Math.max(0, Math.min(180, Number(req.body.ttl_minutes || 0)));
      if (ttlMinutes > 0) {
        await dbRun(
          `UPDATE scripts
           SET title = ?, content = ?, sort_order = ?, is_active = ?,
               published_at = datetime('now', '+8 hours'),
               expires_at = datetime('now', '+8 hours', ?),
               updated_at = datetime('now', '+8 hours')
           WHERE id = ?`,
          [title, content, sortOrder, isActive, `+${ttlMinutes} minutes`, id]
        );
      } else {
        await dbRun(
          `UPDATE scripts
           SET title = ?, content = ?, sort_order = ?, is_active = ?,
               expires_at = NULL,
               updated_at = datetime('now', '+8 hours')
           WHERE id = ?`,
          [title, content, sortOrder, isActive, id]
        );
      }
    } else {
      await dbRun(
        `UPDATE scripts
         SET title = ?, content = ?, sort_order = ?, is_active = ?, updated_at = datetime('now', '+8 hours')
         WHERE id = ?`,
        [title, content, sortOrder, isActive, id]
      );
    }

    broadcastScriptsUpdated(
      Number(req.body?.ttl_minutes) > 0 ? 'timed_script_created' : 'script_updated'
    );
    res.json({ code: 0, message: 'ok', data: await dbGet('SELECT * FROM scripts WHERE id = ?', [id]) });
  })
);

adminRouter.delete(
  '/scripts/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    await dbRun(
      "UPDATE scripts SET deleted_at = datetime('now', '+8 hours') WHERE id = ? AND deleted_at IS NULL",
      [id]
    );
    broadcastScriptsUpdated('script_deleted');
    res.json({ code: 0, message: 'ok' });
  })
);

// ==================== 场次工作量统计与导出 ====================

async function computeWorkloadData(campaignId, startDate, endDate, keyword) {
  const whereLogs = ['cl.campaign_id = ?'];
  const paramsLogs = [campaignId];

  if (startDate) {
    whereLogs.push('cl.copied_at >= ?');
    paramsLogs.push(`${startDate} 00:00:00`);
  }
  if (endDate) {
    whereLogs.push('cl.copied_at <= ?');
    paramsLogs.push(`${endDate} 23:59:59`);
  }

  const logWhereSql = whereLogs.join(' AND ');

  const assignedUsers = await dbAll(
    `SELECT u.id, u.nickname, u.remark, u.platform, 1 AS is_assigned
     FROM campaign_users cu
     INNER JOIN users u ON u.id = cu.user_id
     WHERE cu.campaign_id = ?`,
    [campaignId]
  );

  const loggedUsers = await dbAll(
    `SELECT DISTINCT u.id, u.nickname, u.remark, u.platform, 0 AS is_assigned
     FROM copy_logs cl
     INNER JOIN users u ON u.id = cl.user_id
     WHERE ${logWhereSql}`,
    paramsLogs
  );

  const userMap = new Map();
  for (const u of assignedUsers) {
    userMap.set(u.id, {
      user_id: u.id,
      nickname: u.nickname,
      remark: u.remark,
      platform: u.platform,
      is_assigned: true,
      total_copies: 0,
      distinct_scripts: 0,
      timed_hit: 0,
      avg_response_seconds: null,
      max_gap_minutes: null,
      active_slots: 0,
      slot_counts: [],
      last_copied_at: null,
      script_breakdown: [],
    });
  }
  for (const u of loggedUsers) {
    if (!userMap.has(u.id)) {
      userMap.set(u.id, {
        user_id: u.id,
        nickname: u.nickname,
        remark: u.remark,
        platform: u.platform,
        is_assigned: false,
        total_copies: 0,
        distinct_scripts: 0,
        timed_hit: 0,
        avg_response_seconds: null,
        max_gap_minutes: null,
        active_slots: 0,
        slot_counts: [],
        last_copied_at: null,
        script_breakdown: [],
      });
    }
  }

  const aggRows = await dbAll(
    `SELECT
       cl.user_id,
       COUNT(*) AS total_copies,
       COUNT(DISTINCT cl.script_id) AS distinct_scripts,
       COUNT(DISTINCT CASE WHEN cl.is_timed_script = 1 THEN cl.script_id END) AS timed_hit,
       ROUND(AVG(CASE WHEN cl.is_timed_script = 1 THEN cl.response_seconds END)) AS avg_response_seconds,
       MAX(cl.copied_at) AS last_copied_at
     FROM copy_logs cl
     WHERE ${logWhereSql}
     GROUP BY cl.user_id`,
    paramsLogs
  );

  for (const r of aggRows) {
    const entry = userMap.get(r.user_id);
    if (entry) {
      entry.total_copies = Number(r.total_copies || 0);
      entry.distinct_scripts = Number(r.distinct_scripts || 0);
      entry.timed_hit = Number(r.timed_hit || 0);
      entry.avg_response_seconds =
        r.avg_response_seconds !== null && r.avg_response_seconds !== undefined
          ? Number(r.avg_response_seconds)
          : null;
      entry.last_copied_at = r.last_copied_at;
    }
  }

  const allTimestamps = await dbAll(
    `SELECT cl.user_id, cl.copied_at
     FROM copy_logs cl
     WHERE ${logWhereSql}
     ORDER BY cl.copied_at ASC`,
    paramsLogs
  );

  const formatHm = (ms) => {
    const bj = new Date(ms + 8 * 3600 * 1000);
    return `${String(bj.getUTCHours()).padStart(2, '0')}:${String(bj.getUTCMinutes()).padStart(2, '0')}`;
  };

  let timelineSlots = [];
  const SLOT_MS = 15 * 60 * 1000;
  if (allTimestamps.length > 0) {
    const campRow = await dbGet('SELECT status FROM campaigns WHERE id = ?', [campaignId]);
    const minMs = parseBjTimeMs(allTimestamps[0].copied_at);
    let maxMs = parseBjTimeMs(allTimestamps[allTimestamps.length - 1].copied_at);
    if (campRow?.status === 'active' && !endDate && Date.now() > maxMs) {
      maxMs = Math.min(Date.now(), maxMs + 4 * 60 * 60 * 1000);
    }
    const alignedStart = Math.floor(minMs / SLOT_MS) * SLOT_MS;
    const rawSlotCount = Math.max(1, Math.ceil((maxMs - alignedStart + 1) / SLOT_MS));
    const slotCount = Math.min(16, rawSlotCount);
    const effectiveSlotMs =
      rawSlotCount > 16 ? Math.ceil((maxMs - alignedStart + 1) / 16) : SLOT_MS;

    for (let i = 0; i < slotCount; i++) {
      const sMs = alignedStart + i * effectiveSlotMs;
      const eMs = sMs + effectiveSlotMs;
      timelineSlots.push({
        label: `${formatHm(sMs)}-${formatHm(eMs)}`,
        start_ms: sMs,
        end_ms: eMs,
      });
    }

    const userTimesMap = new Map();
    for (const row of allTimestamps) {
      const ts = parseBjTimeMs(row.copied_at);
      if (Number.isNaN(ts)) continue;
      if (!userTimesMap.has(row.user_id)) userTimesMap.set(row.user_id, []);
      userTimesMap.get(row.user_id).push(ts);
    }

    for (const entry of userMap.values()) {
      const counts = new Array(timelineSlots.length).fill(0);
      const times = userTimesMap.get(entry.user_id) || [];
      for (const ts of times) {
        const idx = Math.min(
          timelineSlots.length - 1,
          Math.max(0, Math.floor((ts - alignedStart) / effectiveSlotMs))
        );
        counts[idx]++;
      }
      entry.slot_counts = counts;
      entry.active_slots = counts.filter((c) => c > 0).length;

      if (times.length === 0) {
        entry.max_gap_minutes = Math.max(1, Math.round((maxMs - minMs) / 60000));
      } else {
        let maxGapMs = Math.max(times[0] - minMs, maxMs - times[times.length - 1]);
        for (let i = 1; i < times.length; i++) {
          const gap = times[i] - times[i - 1];
          if (gap > maxGapMs) maxGapMs = gap;
        }
        entry.max_gap_minutes = Math.round(maxGapMs / 60000);
      }
    }
  }

  const timedWhere = ['g.campaign_id = ?', 's.expires_at IS NOT NULL'];
  const timedParams = [campaignId];
  if (startDate) {
    timedWhere.push('COALESCE(s.published_at, s.updated_at) >= ?');
    timedParams.push(`${startDate} 00:00:00`);
  }
  if (endDate) {
    timedWhere.push('COALESCE(s.published_at, s.updated_at) <= ?');
    timedParams.push(`${endDate} 23:59:59`);
  }
  const timedRow = await dbGet(
    `SELECT COUNT(*) AS cnt
     FROM scripts s
     INNER JOIN script_groups g ON g.id = s.group_id
     WHERE ${timedWhere.join(' AND ')}`,
    timedParams
  );
  const totalTimedScripts = Number(timedRow?.cnt || 0);

  const breakdownRows = await dbAll(
    `SELECT
       cl.user_id,
       cl.script_id,
       cl.script_title_snapshot AS script_title,
       COUNT(*) AS cnt
     FROM copy_logs cl
     WHERE ${logWhereSql}
     GROUP BY cl.user_id, cl.script_id, cl.script_title_snapshot
     ORDER BY cnt DESC`,
    paramsLogs
  );

  for (const b of breakdownRows) {
    const entry = userMap.get(b.user_id);
    if (entry) {
      entry.script_breakdown.push({
        script_id: b.script_id,
        script_title: b.script_title,
        count: Number(b.cnt || 0),
      });
    }
  }

  let users = Array.from(userMap.values());
  if (keyword) {
    const kw = keyword.toLowerCase();
    users = users.filter(
      (u) => u.nickname.toLowerCase().includes(kw) || u.remark.toLowerCase().includes(kw)
    );
  }

  users.sort((a, b) => b.total_copies - a.total_copies || a.user_id - b.user_id);

  const activeScriptsRow = await dbGet(
    `SELECT COUNT(*) AS cnt
     FROM scripts s
     INNER JOIN script_groups g ON g.id = s.group_id
     WHERE g.campaign_id = ? AND g.deleted_at IS NULL AND s.deleted_at IS NULL AND s.is_active = 1`,
    [campaignId]
  );

  const assignedCount = users.filter((u) => u.is_assigned).length;
  const activeUserCount = users.filter((u) => u.total_copies > 0).length;
  const idleUserCount = users.filter((u) => u.is_assigned && u.total_copies === 0).length;
  const totalCopies = users.reduce((sum, u) => sum + u.total_copies, 0);

  return {
    summary: {
      assigned_count: assignedCount,
      active_user_count: activeUserCount,
      idle_user_count: idleUserCount,
      total_copies: totalCopies,
      total_active_scripts: Number(activeScriptsRow?.cnt || 0),
      total_timed_scripts: totalTimedScripts,
      timeline_slots: timelineSlots,
    },
    users,
  };
}

adminRouter.get(
  '/stats/workload',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.query.campaign_id || 0);
    if (!campaignId) {
      return res.status(400).json({ code: 400, message: '请选择要统计的场次' });
    }
    const startDate = String(req.query.start_date || '').trim();
    const endDate = String(req.query.end_date || '').trim();
    const keyword = String(req.query.keyword || '').trim();

    const data = await computeWorkloadData(campaignId, startDate, endDate, keyword);
    res.json({ code: 0, message: 'ok', data });
  })
);

adminRouter.get(
  '/stats/by-script',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.query.campaign_id || 0);
    if (!campaignId) {
      return res.status(400).json({ code: 400, message: '请选择要统计的场次' });
    }
    const startDate = String(req.query.start_date || '').trim();
    const endDate = String(req.query.end_date || '').trim();

    const where = ['campaign_id = ?'];
    const params = [campaignId];
    if (startDate) {
      where.push('copied_at >= ?');
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      where.push('copied_at <= ?');
      params.push(`${endDate} 23:59:59`);
    }

    const rows = await dbAll(
      `SELECT
         script_id,
         script_title_snapshot AS script_title,
         script_content_snapshot AS script_content,
         COUNT(*) AS total_copies,
         COUNT(DISTINCT user_id) AS unique_users
       FROM copy_logs
       WHERE ${where.join(' AND ')}
       GROUP BY script_id, script_title_snapshot, script_content_snapshot
       ORDER BY total_copies DESC`,
      params
    );

    res.json({ code: 0, message: 'ok', data: rows });
  })
);

adminRouter.get(
  '/logs',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.query.campaign_id || 0);
    const keyword = String(req.query.keyword || '').trim();
    const startDate = String(req.query.start_date || '').trim();
    const endDate = String(req.query.end_date || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size || 50)));
    const offset = (page - 1) * pageSize;

    const where = ['1=1'];
    const params = [];

    if (campaignId > 0) {
      where.push('cl.campaign_id = ?');
      params.push(campaignId);
    }
    if (keyword) {
      where.push('(cl.nickname_snapshot LIKE ? OR cl.script_title_snapshot LIKE ?)');
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
    if (startDate) {
      where.push('cl.copied_at >= ?');
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      where.push('cl.copied_at <= ?');
      params.push(`${endDate} 23:59:59`);
    }

    const whereSql = where.join(' AND ');
    const totalRow = await dbGet(
      `SELECT COUNT(*) AS cnt FROM copy_logs cl WHERE ${whereSql}`,
      params
    );

    const items = await dbAll(
      `SELECT
         cl.id, cl.copied_at, cl.nickname_snapshot, cl.source,
         cl.script_title_snapshot, cl.script_content_snapshot,
         c.name AS campaign_name
       FROM copy_logs cl
       LEFT JOIN campaigns c ON c.id = cl.campaign_id
       WHERE ${whereSql}
       ORDER BY cl.copied_at DESC, cl.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    res.json({
      code: 0,
      message: 'ok',
      data: { total: Number(totalRow?.cnt || 0), page, page_size: pageSize, items },
    });
  })
);

adminRouter.get(
  '/stats/workload/export',
  asyncHandler(async (req, res) => {
    const campaignId = Number(req.query.campaign_id || 0);
    if (!campaignId) return res.status(400).send('缺少 campaign_id');
    const camp = await dbGet('SELECT name FROM campaigns WHERE id = ?', [campaignId]);
    const startDate = String(req.query.start_date || '').trim();
    const endDate = String(req.query.end_date || '').trim();
    const keyword = String(req.query.keyword || '').trim();

    const { summary, users } = await computeWorkloadData(campaignId, startDate, endDate, keyword);

    const header = [
      '场次名称',
      '抖音账号昵称',
      '内部备注',
      '本轮排班状态',
      '复制总次数',
      '覆盖话术条数',
      '限时话术接单',
      '平均响应(秒)',
      '活跃时段数',
      '最长发呆(分钟)',
      '最后复制时间',
      '复制话术明细',
    ];
    const lines = [header.map(escapeCsvCell).join(',')];

    for (const u of users) {
      const detail = u.script_breakdown.map((b) => `${b.script_title}(${b.count}次)`).join(' / ');
      lines.push(
        [
          camp?.name || `场次#${campaignId}`,
          u.nickname,
          u.remark,
          u.is_assigned ? '本轮预选' : '历史记录',
          u.total_copies,
          u.distinct_scripts,
          `${u.timed_hit}/${summary.total_timed_scripts}`,
          u.avg_response_seconds !== null ? u.avg_response_seconds : '-',
          `${u.active_slots}/${summary.timeline_slots.length}`,
          u.max_gap_minutes !== null ? u.max_gap_minutes : '-',
          u.last_copied_at || '未开始',
          detail || '无',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    const csv = '\uFEFF' + lines.join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="workload-campaign-${campaignId}.csv"`
    );
    res.send(csv);
  })
);
