# AGENTS.md — 直播悬浮剪贴板（省心版）

## 项目定位与合规红线（最高优先级）
1. **绝不做自动发送弹幕**，绝不自动点击“发送”按钮。
2. **绝不使用敏感权限**（如安卓无障碍服务 AccessibilityService），绝不读取/注入抖音等直播 App。
3. **纯人工复制闭环**：App/网页只负责将话术写入系统剪贴板并静默上报统计；粘贴与发送 100% 由人工在直播 App 完成。

## 目录与技术栈
- `server/`：Node.js v24 + Express + 原生 `node:sqlite`（零编译）+ SSE 实时推送
- `mobile-web/`：手机话术端 H5/PWA（安卓悬浮窗 & 苹果桌面端共用一套，自适应布局）
- `admin-web/`：电脑运营管理后台（登录、用户管理、场次排班与话术管理、下播一键清空、工作量统计与 CSV 导出）
- `android-shell/`：原生 Kotlin 安卓轻量悬浮窗壳子（悬浮球 + 悬浮 WebView + `FloatingBridge` 剪贴板与马达短震动）

## 运行与验证命令
- 启动后端（同时托管前端静态页面）：`cd server && npm start`（默认端口 `3000`）
- 健康检查：`curl http://localhost:3000/api/v1/health`

## 编码约定
- 所有 API 返回 `{ code: 0, message: "ok", data }`，错误返回非 0 `code` 与明确中文 `message`。
- 话术下播清空采用**软删除 (`deleted_at`)**，`copy_logs` 必须保存 `nickname_snapshot`、`script_title_snapshot`、`script_content_snapshot`，严禁破坏历史工作量报表。
- 复制上报必须支持 `client_event_id` 幂等去重（UNIQUE 索引）。
