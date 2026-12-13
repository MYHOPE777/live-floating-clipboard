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
