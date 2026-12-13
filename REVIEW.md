# REVIEW.md — 多模型交叉审核与整改记录

- **审核模型**：DeepSeek (`dsh headless`) + Codex (`gpt-6.1-sol`) 独立并行审查
- **整改执行**：Antigravity
- **合规红线核查结果**：✅ **双模型均确认 100% 通过**（绝无自动发送弹幕、绝无 `AccessibilityService` 无障碍权限、绝无读取/注入直播 App、无 SQL 注入与 XSS）。

---

## 已发现并完成修复的问题清单

### High（高危）
- [x] **H1. 默认硬编码 JWT 签名密钥与登录页预填密码** (`server/src/auth.js`, `admin-web/index.html`)
  - **修复**：取消硬编码公开默认密钥；未设 `TOKEN_SECRET` 时自动生成 32 字节强随机密钥并持久化到 `server/data/.token_secret` (`0600`)；移除登录页密码框默认 `value="admin123"` 预填。
- [x] **H2. 客户端接口未校验 `device_id` 设备绑定，且 `copy-logs` 未校验本轮排班归属** (`server/src/routes/client.js`)
  - **修复**：`/profile` 强制绑定唯一 `device_id`（已绑定他机时提示联系管理员一键解绑）；`/bootstrap`、`/events`、`/copy-logs` 全部强制校验 `user_id + device_id` 匹配；`/copy-logs` 校验该用户确实在本场次 `campaign_users` 排班名单中。
- [x] **H3. Android WebView 暴露 `FloatingBridge` 未限制同源导航 + 剪贴板非主线程调用** (`android-shell/.../FloatingWindowService.kt`)
  - **修复**：在 `WebViewClient.shouldOverrideUrlLoading` 严格拦截非目标同源 URL，关闭 `allowFileAccess/allowContentAccess`；`FloatingBridge.copyText` 通过 `mainHandler` + `CountDownLatch` 切回主线程执行 `ClipboardManager.setPrimaryClip` 与马达震动。
- [x] **H4. CSV 导出存在 Excel 公式注入风险** (`server/src/routes/admin.js`)
  - **修复**：`escapeCsvCell` 对以 `=`, `+`, `-`, `@` 或前导 `\t`/`\r` 开头的单元格前置单引号 `'` 安全文本化。

### Medium（中危）
- [x] **M1. CSV 下载将管理员 Token 放入 URL Query** (`server/src/auth.js`, `admin-web/app.js`)
  - **修复**：移除服务端 `req.query.token` 鉴权；前端改用携带 `Authorization: Bearer` 头的 `fetch` 下载 Blob。
- [x] **M2. 离线队列 `slice(-100)` 截断丢账 & 换账号串账** (`mobile-web/app.js`)
  - **修复**：完整持久化离线队列，按每批 100 条循环提交；每条离线记录固定入队时的 `user_id`/`nickname`，按用户隔离上传；换账号或收到 401/403/404 时立即清空旧缓存与展示。
- [x] **M3. 剪贴板异步失败仍提示成功并记账** (`mobile-web/app.js`)
  - **修复**：改为 `copyToClipboardAsync` 等待真实剪贴板结果（失败自动 `legacyCopy` 兜底），确认成功后才亮绿勾、记账与自动收起。
- [x] **M4. SSE 断线重连不补拉 & 并发同步乱序覆盖** (`mobile-web/app.js`)
  - **修复**：SSE 重连触发 `connected` 时自动 `syncBootstrap(true)`；引入递增 `syncSeq` 丢弃过期响应。
- [x] **M5. Android 服务重启恢复 URL、权限校验、返回键与 `confirm()` 兼容** (`FloatingWindowService.kt`, `mobile-web/app.js`)
  - **修复**：`onStartCommand` 校验 `Settings.canDrawOverlays` 并从 `SharedPreferences` 恢复 `server_url`；添加 `WebChromeClient`、重写返回键自动收起面板、`onDestroy` 清理 `mainHandler` 回调；个人话术删除改为页面内二次点击确认，不依赖原生 `confirm()`。
- [x] **M6. 后台排班搜索后“全选”误选隐藏人员** (`admin-web/app.js`)
  - **修复**：改为“全选当前筛选 / 取消当前筛选”，并实时展示“已选 X / 总计 Y 人”。

### Low（低危优化）
- [x] **L1. 下播清空后工作量完成率显示 `1 / 0`** (`admin-web/app.js`) → 已清空时改为展示 `已覆盖 X 条（话术已清空）`。
- [x] **L2. 复制明细流水仅展示前 100 条** (`admin-web/index.html`, `admin-web/app.js`) → 已补齐分页栏（上一页 / 下一页 / 总条数）。
- [x] **L3. SQLite 并发锁库与索引、昵称长度一致性** (`server/src/db.js`, `server/src/routes/admin.js`) → 增加 `PRAGMA busy_timeout = 5000`、`idx_copy_logs_copied_at` 索引、统一管理员建号昵称 ≤ 50 字。

---

## 生产部署上线建议（来自双模型提醒）
- 内网/生产公网部署时，建议在后端前套一层 **HTTPS 反向代理（如 Nginx / Caddy）**，并设置强环境变量 `ADMIN_PASS` 与 `TOKEN_SECRET`。
- 安卓真机（尤其小米/OPPO/vivo）打包安装前，建议先实测悬浮窗权限、键盘输入与马达震动。
