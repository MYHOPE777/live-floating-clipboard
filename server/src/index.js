import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase, isCloudDb } from './db.js';
import { clientRouter } from './routes/client.js';
import { adminRouter } from './routes/admin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

await initDatabase();

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// 健康检查
app.get('/api/v1/health', (req, res) => {
  res.json({
    code: 0,
    message: 'ok',
    data: {
      status: 'healthy',
      storage: isCloudDb ? 'cloud_turso' : 'local_sqlite',
      ts: Date.now(),
    },
  });
});

// API 路由
app.use('/api/v1/client', clientRouter);
app.use('/api/v1/admin', adminRouter);

// 静态托管手机话术网页 (mobile-web) 与管理后台 (admin-web)
const mobileWebDir = path.join(rootDir, 'mobile-web');
const adminWebDir = path.join(rootDir, 'admin-web');

if (fs.existsSync(mobileWebDir)) {
  app.use('/m', express.static(mobileWebDir));
}
if (fs.existsSync(adminWebDir)) {
  app.use('/admin', express.static(adminWebDir));
}

// 根路径引导页
app.get('/', (req, res) => {
  res.redirect('/m/');
});

// 安卓 APK 国内友好直链下载（由新加坡 Render 服务器代理拉取 GitHub 最新版并缓存 10 分钟）
const APK_UPSTREAM_URL =
  process.env.APK_UPSTREAM_URL ||
  'https://github.com/MYHOPE777/live-floating-clipboard/releases/latest/download/live-floating-clipboard.apk';
let cachedApk = { buffer: null, fetchedAt: 0 };
const APK_CACHE_TTL_MS = 10 * 60 * 1000;

app.get('/download/android.apk', async (req, res) => {
  try {
    const now = Date.now();
    if (!cachedApk.buffer || now - cachedApk.fetchedAt > APK_CACHE_TTL_MS) {
      const upstream = await fetch(APK_UPSTREAM_URL, { redirect: 'follow' });
      if (!upstream.ok) {
        return res.status(502).send('获取最新安装包失败，请稍后重试');
      }
      const arrBuf = await upstream.arrayBuffer();
      cachedApk = { buffer: Buffer.from(arrBuf), fetchedAt: now };
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="live-floating-clipboard.apk"');
    res.setHeader('Content-Length', String(cachedApk.buffer.length));
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(cachedApk.buffer);
  } catch (err) {
    console.error('[apk proxy] error:', err);
    res.status(502).send('下载服务暂时繁忙，请稍后重试');
  }
});

// 统一兜底错误处理
app.use((err, req, res, _next) => {
  console.error('[server error]', err);
  res.status(500).json({ code: 500, message: '服务器内部错误' });
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

app.listen(PORT, HOST, () => {
  console.log(`\n🚀 直播悬浮剪贴板服务已启动!`);
  console.log(`   💾 数据存储模式: ${isCloudDb ? 'Turso 海外云端持久化（重启永不丢数据）' : '本地 SQLite 文件'}`);
  console.log(`   📱 手机话术端 (苹果PWA / 安卓悬浮Web): http://localhost:${PORT}/m/`);
  console.log(`   💻 手机/电脑运营管理后台:              http://localhost:${PORT}/admin/`);
  console.log(`   🔑 默认管理员账号: admin / admin123 (可通过 ADMIN_PASS 环境变量修改)\n`);
});
