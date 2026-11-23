# 媒体下载网络代理 Implementation Plan

**Goal:** 使用本机可选代理替换写死的下载地址，未配置时明确直连。

**Architecture:** 独立 typed 原生配置命令 + 表单，原生下载入口固定路由快照传入 yt-dlp 和媒体预检；保留 API 入口在高级设置子页。

**Tech Stack:** React、TypeScript、Rust、Tauri Store、现有 reqwest/yt-dlp。

原生预检使用逐请求 TCP 隧道：HTTP CONNECT / SOCKS5 始终发送已校验公网 IP，reqwest 保留原始域名的 Host、SNI 和证书校验。隧道只绑定回环临时端口，固定单个目标和单个请求，取消或响应处理结束后关闭，不作为通用代理服务。

## Global Constraints

- 默认关闭，不迁移或预置 7890；只影响媒体链接处理和下载。
- 不绕过已有媒体 URL / DNS / 跳转限制，不记录代理地址与敏感数据。
- 每文件不超过 700 行，不重置已有工作区改动，不调用付费云或压测。

### Task 1: 原生配置及路由

- [x] 定义 `MediaProxyConfig { enabled, protocol, host, port }`，读取和保存 `network.mediaProxy`；校验 IP 与端口。
- [x] `download_media` 读取路由快照，移除硬编码平台代理，重试沿用快照。
- [x] 始终显式传入 yt-dlp 代理参数或空值，移除环境代理覆盖，日志仅固定模式。
- [x] 媒体预检支持相同路由，保留地址和跳转安全边界。
- [x] 原生定向测试覆盖配置、参数、环境、预检及快照。

### Task 2: 网络代理设置

- [x] typed TS 封装读取与保存命令、原生验证错误固定提示。
- [x] 默认关闭的设置卡片，提供 HTTP/SOCKS5、IP、端口、保存及状态；字段和错误有明确标签。
- [x] 只主动保存，不轮询或自动测试外部连接；模拟层支持命令。
- [x] 默认、保存、禁用保留、输入校验、失败和卸载测试。

### Task 3: 集成与交付

- [x] 菜单改为网络代理，原 API 进入高级设置“开发者接口”子页，保留旧 api 深链兼容。
- [x] 同步产品文档、配置键和真实作用域。
- [x] 关联测试、类型、lint、浏览器模拟和 macOS 构建/签名验证。

## 验证结果

- 5 个相关 Vitest 文件：129 项通过（包含网络代理与云端设置回归）。
- `cargo test -p vibe cmd::media_ -- --nocapture`：55 项通过，真实外网下载用例 1 项按原设置忽略。
- `pnpm exec tsc --noEmit`、相关 ESLint、`git diff --check` 通过。
- 本地浏览器 Mock 验证默认关闭空配置、启用保存、切页后保留、禁用后保留 IP 直连、开发者接口导航。未修改用户本机配置。
- `pnpm exec tauri build --bundles app` 成功；产物为 `target/release/bundle/macos/Vibe Qwen.app`，进行本机开发签名及严格验证。构建仍有现有大分块提示。
- 无真实平台下载、付费云调用或压测；公网平台可用性仍需使用实际网络和授权登录态验证。
