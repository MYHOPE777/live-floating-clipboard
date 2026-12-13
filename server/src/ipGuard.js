import { dbAll, dbRun } from './db.js';
import { broadcastIpBlocked } from './sse.js';

const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';

export function normalizeIp(raw) {
  let ip = String(raw || '').trim();
  if (!ip) return 'unknown';
  if (ip.includes(',')) {
    const parts = ip
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    ip = parts[parts.length - 1] || '';
  }
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

export function getClientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) {
    return normalizeIp(req.headers['x-forwarded-for']);
  }
  return normalizeIp(req.socket?.remoteAddress || req.ip);
}

export async function touchUserIpActivity(ip, userId) {
  if (!ip || !userId) return;
  await dbRun(
    "UPDATE ip_activity SET last_seen_at = datetime('now', '+8 hours') WHERE ip = ? AND user_id = ?",
    [ip, userId]
  ).catch(() => {});
}

export async function getIpGuardConfig() {
  const rows = await dbAll(
    "SELECT key, value FROM settings WHERE key IN ('ip_block_enabled', 'ip_window_minutes')"
  );
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    enabled: map.ip_block_enabled !== '0',
    window_minutes: Math.max(1, Math.min(1440, Number(map.ip_window_minutes || 30))),
  };
}

export async function setIpGuardConfig({ enabled, window_minutes }) {
  if (enabled !== undefined) {
    await dbRun(
      "INSERT INTO settings (key, value) VALUES ('ip_block_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [enabled ? '1' : '0']
    );
  }
  if (window_minutes !== undefined) {
    const mins = Math.max(1, Math.min(1440, Math.floor(Number(window_minutes) || 30)));
    await dbRun(
      "INSERT INTO settings (key, value) VALUES ('ip_window_minutes', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(mins)]
    );
  }
  return getIpGuardConfig();
}

async function cleanupExpiredActivity(windowMinutes) {
  await dbRun(
    "DELETE FROM ip_activity WHERE last_seen_at < datetime('now', '+8 hours', ?)",
    [`-${windowMinutes} minutes`]
  );
}

export async function recordAndCheckIp(req, user) {
  const ip = getClientIp(req);
  const cfg = await getIpGuardConfig();

  await cleanupExpiredActivity(cfg.window_minutes);

  if (user && user.id) {
    await dbRun('DELETE FROM ip_activity WHERE user_id = ? AND ip != ?', [user.id, ip]);
    await dbRun(
      `INSERT INTO ip_activity (ip, user_id, nickname, last_seen_at)
       VALUES (?, ?, ?, datetime('now', '+8 hours'))
       ON CONFLICT(ip, user_id) DO UPDATE SET
         nickname = excluded.nickname,
         last_seen_at = excluded.last_seen_at`,
      [ip, user.id, user.nickname]
    );
  }

  if (!cfg.enabled) {
    return { blocked: false, ip, users: [] };
  }

  const activeOnSameIp = await dbAll(
    `SELECT user_id, nickname, last_seen_at
     FROM ip_activity
     WHERE ip = ? AND last_seen_at >= datetime('now', '+8 hours', ?)
     ORDER BY user_id ASC`,
    [ip, `-${cfg.window_minutes} minutes`]
  );

  if (activeOnSameIp.length >= 2) {
    const conflictUserIds = activeOnSameIp.map((r) => r.user_id);
    const message = `检测到当前网络（同 Wi-Fi / IP: ${ip}）有 ${activeOnSameIp.length} 个账号同时在线，已禁止使用剪贴板。请关闭 Wi-Fi 改用独立手机流量后重试。`;
    broadcastIpBlocked(conflictUserIds, { ip, count: activeOnSameIp.length, message });
    return {
      blocked: true,
      ip,
      count: activeOnSameIp.length,
      users: activeOnSameIp,
      message,
    };
  }

  return { blocked: false, ip, users: activeOnSameIp };
}

export async function listIpConflicts() {
  const cfg = await getIpGuardConfig();
  await cleanupExpiredActivity(cfg.window_minutes);

  const rows = await dbAll(
    `SELECT ip, user_id, nickname, last_seen_at
     FROM ip_activity
     WHERE last_seen_at >= datetime('now', '+8 hours', ?)
     ORDER BY ip ASC, last_seen_at DESC`,
    [`-${cfg.window_minutes} minutes`]
  );

  const byIp = new Map();
  for (const r of rows) {
    if (!byIp.has(r.ip)) byIp.set(r.ip, []);
    byIp.get(r.ip).push({ user_id: r.user_id, nickname: r.nickname, last_seen_at: r.last_seen_at });
  }

  const conflicts = [];
  for (const [ip, users] of byIp.entries()) {
    if (users.length >= 2) {
      conflicts.push({ ip, count: users.length, users });
    }
  }
  return { config: cfg, conflicts, active_ips_count: byIp.size };
}

export async function clearIpActivity(targetIp = '') {
  if (targetIp) {
    await dbRun('DELETE FROM ip_activity WHERE ip = ?', [targetIp]);
  } else {
    await dbRun('DELETE FROM ip_activity');
  }
}
