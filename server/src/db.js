import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../data');
fs.mkdirSync(dataDir, { recursive: true });

const localDbPath = process.env.DB_PATH || path.join(dataDir, 'clipboard.db');
const dbUrl = (process.env.TURSO_DATABASE_URL || '').trim() || `file:${localDbPath}`;
const authToken = (process.env.TURSO_AUTH_TOKEN || '').trim() || undefined;

export const isCloudDb = dbUrl.startsWith('libsql://') || dbUrl.startsWith('https://') || dbUrl.startsWith('http://');

export const client = createClient({
  url: dbUrl,
  authToken,
});

// 将 @libsql/client 返回的 Row 转为纯 JSON 对象，避免带上多余的数组下标键
function rowsToObjects(result) {
  const cols = result.columns || [];
  return (result.rows || []).map((row) => {
    const obj = {};
    for (let i = 0; i < cols.length; i++) {
      const val = row[i];
      obj[cols[i]] = typeof val === 'bigint' ? Number(val) : val;
    }
    return obj;
  });
}

export async function dbGet(sql, args = []) {
  const res = await client.execute({ sql, args });
  const rows = rowsToObjects(res);
  return rows[0] || null;
}

export async function dbAll(sql, args = []) {
  const res = await client.execute({ sql, args });
  return rowsToObjects(res);
}

export async function dbRun(sql, args = []) {
  const res = await client.execute({ sql, args });
  return {
    changes: Number(res.rowsAffected || 0),
    lastInsertRowid: Number(res.lastInsertRowid || 0),
  };
}

export async function dbTx(fn) {
  const tx = await client.transaction('write');
  const helper = {
    async get(sql, args = []) {
      const res = await tx.execute({ sql, args });
      return rowsToObjects(res)[0] || null;
    },
    async all(sql, args = []) {
      const res = await tx.execute({ sql, args });
      return rowsToObjects(res);
    },
    async run(sql, args = []) {
      const res = await tx.execute({ sql, args });
      return {
        changes: Number(res.rowsAffected || 0),
        lastInsertRowid: Number(res.lastInsertRowid || 0),
      };
    },
  };
  try {
    const result = await fn(helper);
    await tx.commit();
    return result;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// 统一北京时间（UTC+8），确保海外服务器（新加坡/美国）上的统计时间与国内完全一致
export function formatBjTime(ms = Date.now()) {
  const bj = new Date(ms + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(
    bj.getUTCHours()
  )}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;
}

export function parseBjTimeMs(str) {
  if (!str) return NaN;
  return new Date(String(str).replace(' ', 'T') + '+08:00').getTime();
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT NOT NULL UNIQUE,
    remark TEXT NOT NULL DEFAULT '',
    device_id TEXT DEFAULT NULL,
    platform TEXT NOT NULL DEFAULT 'unknown',
    is_active INTEGER NOT NULL DEFAULT 1,
    last_active_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  )`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  )`,
  `CREATE TABLE IF NOT EXISTS campaign_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    assigned_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    UNIQUE(campaign_id, user_id),
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS script_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS scripts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    published_at TEXT DEFAULT NULL,
    expires_at TEXT DEFAULT NULL,
    deleted_at TEXT DEFAULT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    FOREIGN KEY (group_id) REFERENCES script_groups(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS copy_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_event_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    device_id TEXT NOT NULL DEFAULT '',
    nickname_snapshot TEXT NOT NULL,
    campaign_id INTEGER NOT NULL,
    script_id INTEGER NOT NULL,
    script_title_snapshot TEXT NOT NULL,
    script_content_snapshot TEXT NOT NULL,
    is_timed_script INTEGER NOT NULL DEFAULT 0,
    response_seconds INTEGER DEFAULT NULL,
    source TEXT NOT NULL DEFAULT 'ios_pwa',
    copied_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id),
    FOREIGN KEY (script_id) REFERENCES scripts(id)
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ip_activity (
    ip TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    nickname TEXT NOT NULL,
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    PRIMARY KEY (ip, user_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_copy_logs_campaign_user_time ON copy_logs(campaign_id, user_id, copied_at)`,
  `CREATE INDEX IF NOT EXISTS idx_copy_logs_campaign_script ON copy_logs(campaign_id, script_id)`,
  `CREATE INDEX IF NOT EXISTS idx_copy_logs_copied_at ON copy_logs(copied_at)`,
  `CREATE INDEX IF NOT EXISTS idx_ip_activity_ip_time ON ip_activity(ip, last_seen_at)`,
  `CREATE INDEX IF NOT EXISTS idx_campaign_users_user ON campaign_users(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_script_groups_campaign ON script_groups(campaign_id, deleted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_scripts_group ON scripts(group_id, deleted_at)`,
];

async function ensureColumn(table, column, definition) {
  const cols = await dbAll(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    await dbRun(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function initDatabase() {
  if (!isCloudDb) {
    await dbRun('PRAGMA journal_mode = WAL').catch(() => {});
    await dbRun('PRAGMA busy_timeout = 5000').catch(() => {});
  }
  await dbRun('PRAGMA foreign_keys = ON').catch(() => {});

  for (const sql of SCHEMA_STATEMENTS) {
    await dbRun(sql);
  }

  await ensureColumn('scripts', 'published_at', 'TEXT DEFAULT NULL');
  await ensureColumn('scripts', 'expires_at', 'TEXT DEFAULT NULL');
  await ensureColumn('copy_logs', 'is_timed_script', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('copy_logs', 'response_seconds', 'INTEGER DEFAULT NULL');

  await seedInitialData();
}

async function seedInitialData() {
  await dbRun("INSERT OR IGNORE INTO settings (key, value) VALUES ('ip_block_enabled', '1')");
  await dbRun("INSERT OR IGNORE INTO settings (key, value) VALUES ('ip_window_minutes', '30')");

  const adminRow = await dbGet('SELECT COUNT(*) AS cnt FROM admins');
  if (!adminRow || adminRow.cnt === 0) {
    const defaultUser = process.env.ADMIN_USER || 'admin';
    const defaultPass = process.env.ADMIN_PASS || 'admin123';
    await dbRun('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [
      defaultUser,
      hashPassword(defaultPass),
    ]);
  }

  const campRow = await dbGet('SELECT COUNT(*) AS cnt FROM campaigns');
  if (!campRow || campRow.cnt === 0) {
    await dbRun('INSERT OR IGNORE INTO users (nickname, remark, platform) VALUES (?, ?, ?)', [
      '抖音号_小王',
      '测试员工A',
      'android',
    ]);
    await dbRun('INSERT OR IGNORE INTO users (nickname, remark, platform) VALUES (?, ?, ?)', [
      '抖音号_小李',
      '测试员工B',
      'ios',
    ]);

    const users = await dbAll('SELECT id FROM users ORDER BY id ASC');
    const campRes = await dbRun(
      'INSERT INTO campaigns (name, status, sort_order) VALUES (?, ?, ?)',
      ['演示场次 · 晚8点福利专场', 'active', 1]
    );
    const campaignId = campRes.lastInsertRowid;

    for (const u of users) {
      await dbRun('INSERT OR IGNORE INTO campaign_users (campaign_id, user_id) VALUES (?, ?)', [
        campaignId,
        u.id,
      ]);
    }

    const g1 = (
      await dbRun('INSERT INTO script_groups (campaign_id, name, sort_order) VALUES (?, ?, ?)', [
        campaignId,
        '开场暖场',
        1,
      ])
    ).lastInsertRowid;
    const g2 = (
      await dbRun('INSERT INTO script_groups (campaign_id, name, sort_order) VALUES (?, ?, ?)', [
        campaignId,
        '互动促单',
        2,
      ])
    ).lastInsertRowid;

    const demoScripts = [
      [g1, '进场打招呼', '主播晚上好！准时来蹲今天的福利专场啦～', 1],
      [g1, '夸颜值状态', '今天主播状态好好，这件衣服上身也太显白了吧！', 2],
      [g2, '询问1号链接', '主播1号链接还有库存吗？刚刚手慢没抢到求加单！', 1],
      [g2, '已拍反馈', '已拍2单！上次买的用了特别舒服，今天再来囤一点～', 2],
    ];
    for (const [gid, title, content, sort] of demoScripts) {
      await dbRun(
        "INSERT INTO scripts (group_id, title, content, sort_order, published_at) VALUES (?, ?, ?, ?, datetime('now', '+8 hours'))",
        [gid, title, content, sort]
      );
    }
  }
}
