# 海外免费永不丢数据部署指南（Render + Turso，\$0 永久方案）

这套架构把「网页服务器」放在 **Render（新加坡免费版）**，把「数据库」放在 **Turso（永久免费海外云 SQLite）**：
- **\$0 费用**，自带免费 HTTPS 网址（苹果 Safari 添加桌面、安卓悬浮窗都能直接用）
- **Render 怎么休眠、重启、更新代码，数据库里的用户、排班、话术和历史工作量报表 100% 永不丢失！**

---

## 第 1 步：拿一个永久免费的 Turso 云数据库（约 1 分钟）

1. 打开 [https://app.turso.tech](https://app.turso.tech) 用你的 **GitHub 账号**一键登录。
2. 点 **Create Database**，名字随便填（如 `live-clipboard`），地区选离国内近的（如 **Tokyo 东京** 或 **Singapore 新加坡**），点创建。
3. 创建好后，点右上角 **Connect** → 复制这两行凭证备用：
   - **Database URL**（形如 `libsql://live-clipboard-xxx.turso.io`） → 对应环境变量 `TURSO_DATABASE_URL`
   - **Auth Token**（点 Create Token 生成一串长字符） → 对应环境变量 `TURSO_AUTH_TOKEN`

---

## 第 2 步：一键部署到 Render 新加坡海外服务器（约 2 分钟）

1. 点击一键部署链接（或去 [https://dashboard.render.com](https://dashboard.render.com) → **New + → Blueprint** 选中仓库 `MYHOPE777/live-floating-clipboard`）：
   - 👉 https://render.com/deploy?repo=https://github.com/MYHOPE777/live-floating-clipboard
2. Render 会自动读取仓库里的 `render.yaml`，弹窗让你填 **3 个环境变量**：
   - `ADMIN_PASS`：你自己设一个后台登录密码（默认账号是 `admin`）
   - `TURSO_DATABASE_URL`：粘贴第 1 步复制的 `libsql://...`
   - `TURSO_AUTH_TOKEN`：粘贴第 1 步生成的 Token
3. 点 **Apply / Deploy**，等 2 分钟构建变绿就上线成功！

---

## 第 3 步：拿到免费 HTTPS 网址直接开用！

上线后 Render 会给你一个类似 `https://live-floating-clipboard.onrender.com` 的地址：
- **📱 手机/电脑管理后台**：`https://你的网址/admin/`（账号 `admin`，密码为你刚才填的 `ADMIN_PASS`）
- **📱 苹果手机话术端**：Safari 打开 `https://你的网址/m/` → 点底部“分享” → **添加到主屏幕**
- **🤖 安卓悬浮窗壳子**：打开 `android-shell` 打包的 APK，把服务器地址填为 `https://你的网址/m/` 即可！

> 💡 **防休眠小技巧（可选）**：Render 免费版 15 分钟没人访问会休眠（下次打开等 30 秒醒来，数据不会丢）。如果想让它白天一直醒着，可以去免费的 [https://uptimerobot.com](https://uptimerobot.com) 建一个每 10 分钟访问一次 `https://你的网址/api/v1/health` 的免费监控，就能 24 小时秒开！
