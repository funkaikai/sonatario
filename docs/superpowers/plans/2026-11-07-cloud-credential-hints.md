# Cloud Credential Hints Implementation Plan

**Goal:** 为四家云转录和 OSS／TOS 已保存的凭据显示安全的首尾摘要。

**Architecture:** Rust 私有凭据视图生成摘要；TypeScript 增加可选 `credentialHints`；表单仅将摘要用作占位内容。浏览器 mock 同步维护摘要，不保存完整凭据。

**Tech Stack:** Rust、现有 Tauri IPC、React、TypeScript、Vitest。

## Constraints

- 不改变磁盘配置结构、完整密钥保护与空值保留语义。
- 不将摘要当作可提交的密钥值。
- 不修改实际用户凭据或发起云请求。
- 不提交无关工作区改动。

## Tasks

- [x] Rust 增加 `ProviderCredentialHints`／`StorageCredentialHints` 和视图字段 `credentialHints`，只生成脱敏值，覆盖所有服务、短值、清除、空值保留等边界测试。
- [x] TypeScript 在 `CloudProviderView`／`CloudStorageView` 中增加可选摘要；两处表单统一展示后端摘要并保留空值提示兼容。
- [x] 更新 browser mock：仅保存脱敏片段，保存／清除／更换存储时正确更新；补充协议与表单回归测试。
- [x] 运行云凭据相关 Rust／前端测试、TypeScript 检查、构建、差异格式检查。
- [x] 使用合成凭据预览保存后回显；生成 macOS 应用包并验证本地签名。

## Validation

- `cargo test -p vibe cloud_asr::credentials`：11 项通过。
- `pnpm exec vitest run src/pages/settings/sections/cloud-asr.test.tsx src/lib/cloud-asr.test.ts src/mock-tauri/handlers/cloud-asr.test.ts`：36 项通过。
- `pnpm exec tsc --noEmit`、`pnpm build` 和 `git diff --check` 通过。
- 浏览器 mock 已验证百炼 `sk-d…7x9q` 和存储 `LTAI…1234` 的保存回显；未读写真实密钥、未调用云转录。
- `target/release/bundle/macos/Vibe Qwen.app` 已更新，本地 ad-hoc 签名生成及严格递归验证通过。
