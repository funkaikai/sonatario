# 百炼说话人分离临时测试 Implementation Plan

**Goal:** 临时启用百炼文件转录的说话人分离。

**Architecture:** 仅在 `providers/aliyun.rs` 既有提交请求的 `parameters` 内增加 `diarization_enabled: true`；复用现有结果解析与发言者展示。

**Tech Stack:** Rust、reqwest、serde_json、现有 Cargo 测试与 Tauri 构建。

## Constraints

- 不新增依赖、设置或持久化字段；不改实时转录、其他厂商与真实凭据。
- 不调用收费服务、不执行压测；保留已有工作区改动。

## Steps

- [x] 核对官方参数名，增加 `"parameters": {"channel_id": [0], "diarization_enabled": true}`，更新现有三模型/双域名请求断言及使用说明。
- [x] 运行 `cargo test -p vibe --bin vibe cloud_asr::providers::aliyun --offline`，4 项通过（包含实际三模型/双域名请求构造和说话人结果解析）；`rustfmt --edition 2021 --check`、`git diff --check` 通过。
- [x] `pnpm exec tauri build --bundles app` 完成（包含完整 TypeScript 和前端生产构建）；产物 `target/release/bundle/macos/Vibe Qwen.app` 已本地 ad-hoc 签名，`codesign --verify --deep --strict` 通过。未发起真实百炼任务，服务端分离质量仍需用户提交新音频验证。
