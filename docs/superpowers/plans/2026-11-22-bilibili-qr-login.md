# Bilibili QR Login Implementation Plan

**Goal:** 在设置侧栏的独立“B 站登录态”页面提供扫码登录、本机保存、退出清理与 Cookie 导入备用入口。

**Architecture:** 原生二维码协议、原生授权存储、前端登录对话框三个职责独立，前端不处理凭据；下载和合集继续调用已有授权快照。

**Tech Stack:** React、Tauri、Rust reqwest、qrcode（无默认功能），复用 Vitest 和 Rust 单元测试。

## Global Constraints

- 仅调整 B 站登录能力及必要注册、文案与隐私说明，保留已有未提交改动。
- 仅 B 站 HTTPS 接口；固定或验证后的目标；禁止任意重定向、响应与时间有上限，错误不回显凭据。
- 私有目录 0700，文件 0600，原子保存；Cookie 不进入 IPC、日志或项目。
- 每个新增或修改文件控制在 700 行内。

## Tasks

- [x] 原生授权存储：更新 `media_auth.rs`，新增 `media_auth_storage.rs` 与测试，支持本机恢复、公开账号名及取消/提交版本边界；旧导入与下载快照兼容。
- [x] 二维码协议：新增 `media_auth_qr.rs` 与测试，消费授权 begin/check/commit/cancel 接口，输出二维码模块和状态；白名单 Cookie、受限跨域票据跳转、nav 验证。
- [x] 前端：扩展 `lib/media-auth.ts`，新增二维码对话框和测试，更新原设置区；生成前分配随机 ID，单次顺序轮询，取消/过期清理。
- [x] 集成：注册命令，增加 qrcode 依赖与来源许可说明，更新隐私说明。
- [x] 设置入口调整：将 B 站登录态移至侧栏独立页面，更新下载失败后的跳转与隐私说明中的路径。
- [x] 验证：相关前端测试、TypeScript、前端生产构建、Rust 授权相关测试及编译；审查取消/刷新/退出后的迟到响应。

## IPC contract

`start_bilibili_qr_login(requestId)` 返回 `{ sessionId, modules: boolean[][], expiresAt }`。

`poll_bilibili_qr_login(sessionId)` 返回 `{ state: waiting | confirming | expired | authenticated, auth?: BilibiliAuthStatus }`。

`cancel_bilibili_qr_login(sessionId)` 无返回内容；即便二维码尚在生成也使该请求失效。

`BilibiliAuthStatus` 维持 `state` 和可选 `expiresAt`，新增可选 `accountName`；有账号名表示本次或已保存的扫码登录经过 nav 验证，刷新状态不声称实时验证。

## 验证结果（2026-11-22）

- `pnpm test src/lib/media-auth.test.ts src/pages/settings/sections/media-auth.test.tsx src/pages/settings/sections/bilibili-qr-dialog.test.tsx src/pages/main/components/idle-hero.test.tsx`：53 项通过。
- 相关前端文件 ESLint、TypeScript 与 `pnpm build` 通过。
- `cargo test -p vibe cmd::media --offline -- --test-threads=1`：94 项通过，2 项原有网络相关测试忽略；其中授权相关 24 项均通过。
- `CARGO_NET_OFFLINE=true pnpm exec tauri build --bundles app --config src-tauri/tauri.macos.conf.json`：构建成功，产物为 `target/release/bundle/macos/Sonatario.app`。补充本机 ad-hoc 签名后，`codesign --verify --deep --strict` 通过，包内包含 course2md MIT 许可。
- `git diff --check` 通过；新增及修改的授权模块均不超过 700 行。
- 首次验证限制：终端直连 B 站二维码接口时连接被重置。后续通过本机现有媒体代理验证成功，详见下方修复记录；手机扫码确认仍需人工完成。
- 独立入口调整后重新运行上述 53 项前端测试和相关文件 ESLint，均通过；TypeScript、前端生产构建及 macOS 应用重新打包通过，更新后的本地签名校验通过。

## 二维码获取失败修复

- 实际生成接口返回 `account.bilibili.com/h5/account-h5/auth/scan-web`，原实现仅接受 `passport.bilibili.com`。二维码链接白名单调整为这两个确切域名，保留 HTTPS、端口、用户信息及凭据边界校验。
- 增加当前/旧二维码域名及伪造域名回归测试；前端根据原生错误码显示固定提示，区分协议、网络、保存和确认失败，不回显原始响应。
- 现有应用媒体代理为 `http://127.0.0.1:7897`。使用实际 `BilibiliTransport` 运行可选联网测试，二维码生成及等待扫码轮询通过，未输出或保存票据、二维码链接及 Cookie。
- 前端 56 项测试与相关 ESLint 通过，原生授权相关 25 项测试通过，另 1 项联网测试默认忽略并已单独显式运行通过。
- TypeScript、前端及 macOS 应用构建通过，本地签名校验通过。重启当前空闲应用后，在“设置 > B 站登录态 > 扫码登录”实见真实二维码和 180 秒倒计时，等待手机扫码；尚未验证手机确认后的保存结果。
