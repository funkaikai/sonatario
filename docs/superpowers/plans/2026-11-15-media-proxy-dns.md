# 媒体代理 DNS 路由修复 Implementation Plan

**Goal:** 解决本地 DNS 异常导致媒体链接在启用代理前被错误拦截的问题，保留直连和内网防护边界。

**Architecture:** 独立 `media_dns.rs` 负责按代理快照选择 DNS 路径；`media_input.rs` 原有每跳地址校验调用它；复用已有 HTTP / SOCKS5 数字地址隧道和 TLS。

**Tech Stack:** Rust、reqwest、serde、Tokio、现有 Tauri / pnpm 工具链。

## Steps

- [x] 核实用户域名、本机 DNS 与直连/显式代理的差异，不修改网络设置和真实凭据。
- [x] 实现按路由解析、固定加密解析服务、受限响应与失败提示，保留私网/特殊地址拦截。
- [x] 同步代理设置页、首页使用说明和隐私文档。
- [x] 定向测试与用户链接只读实测。
- [x] 生产构建、应用签名验证与交付。

## 验证结果

- `cargo test -p vibe --bin vibe cmd::media_ --offline`：61 项通过，2 项外网用例默认忽略；覆盖现有下载、登录态、路由、安全边界及新增 DNS 行为。
- `pnpm exec vitest run src/pages/settings/sections/network-proxy.test.tsx src/lib/media-proxy.test.ts`：51 项通过；相关 ESLint 通过。
- 显式提供用户链接与 `http://127.0.0.1:7890` 运行 `live_proxy_source_preflight`：通过，确认原本的 DNS 拦截已经解除。
- 同一 yt-dlp 经同一代理获取该链接的元信息成功：时长 1139 秒，49 个可用格式。
- 扩展原有默认忽略的 `downloads_and_verifies_real_public_media`，允许通过 `VIBE_MEDIA_TEST_PROXY` 指定代理，不修改用户配置。使用原应用下载器、相同代理和用户链接执行完整下载、M4A 音轨提取及 FFmpeg 解码检查，1 项通过，耗时约 74 秒；测试临时文件随作用域清理。未触发 STT、云收费任务或压测。
- `rustfmt --edition 2021 --check`、`git diff --check` 通过；`pnpm exec tauri build --bundles app` 完成，包含 TypeScript 和前端生产构建，仍有已有大分块提示。产物为 `target/release/bundle/macos/Vibe Qwen.app`，使用项目 entitlements 本地 ad-hoc 签名并通过 `codesign --verify --deep --strict`。
