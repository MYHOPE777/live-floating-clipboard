# 安卓悬浮窗壳子（android-shell）打包说明

这是一个极轻量的原生 Kotlin 安卓项目，**绝不申请无障碍权限**，只做两件事：
1. 在抖音直播间上方显示一个可拖动的悬浮球 + 悬浮话术 Web 窗口；
2. 点击网页里的「复制」按钮时，通过原生 `FloatingBridge` 直接写入系统剪贴板，并触发清脆的手机马达短震动。

## 如何打包成 APK 发给内部团队安装？

1. 用 **Android Studio** 打开本目录 `android-shell/`。
2. 等待 Gradle 自动同步完成。
3. 点击顶部菜单：**Build → Build Bundle(s) / APK(s) → Build APK(s)**。
4. 在 `app/build/outputs/apk/debug/app-debug.apk` 找到安装包，直接发到内部群即可安装使用。
5. 首次打开 App，填入你的后端服务器地址（如 `http://你的服务器IP:3000/m/`），授予「悬浮窗权限」，点「开启悬浮话术窗」即可！
