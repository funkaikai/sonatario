# Qwen Filetrans Implementation Plan

**Goal:** 在 Vibe 百炼文件转录中支持 `qwen-audio-3.1-asr-flash-filetrans`。

**Architecture:** 扩展既有前端模型选项与原生模型校验，共用已兼容的 DashScope 异步请求、任务恢复、结果解析和项目保存。

**Tech Stack:** React / TypeScript、Tauri / Rust / reqwest、Vitest、现有 cloud_asr 测试。

## Constraints

- 保留默认 Paraformer-v2、北京地域与已有存储／认证配置；不改持久化结构。
- 不新增依赖，不改其他服务接口，不启用新的付费选项，不进行真实云端调用。
- 原生部分由独立子任务负责；前端、文档、集成验证由主任务负责。

## Tasks

- [x] 原生 `credentials.rs` 精确允许 Qwen 模型；在 `credentials_tests.rs` 验证模型切换保留凭据，`providers/aliyun.rs` 验证真实请求构造及官方响应协议。
- [x] `cloud-asr-provider.tsx` 增加模型选项、简短名称／完整 ID 与对应官方文档；设置页回归验证保存不清空凭据、重新打开保持选择。
- [x] 通过现有队列、恢复和详情测试验证 Qwen 模型快照保留；更新 `CLOUD_TRANSCRIPTION.md` 与 `BAILIAN_SETUP.md`。
- [x] 运行相关 Vitest、Rust cloud_asr、TypeScript、生产构建与差异检查，浏览器 mock 验证实际界面。
- [x] 构建 macOS app，重新签名并验证；记录未进行真实收费云调用的验证边界。

## Validation

- 相关前端测试：4 个文件，55 项通过，覆盖模型保存、任务分发、恢复与结果元数据。
- 原生云转录测试：`cargo test -p vibe --bin vibe cloud_asr --offline`，42 项通过。
- `pnpm build`（TypeScript 与 Vite）及 macOS app 构建通过。
- 浏览器 mock 已验证实际模型选择、保存、返回后重新打开，以及完整模型 ID 和官方文档展示。
- macOS app 已重新进行本地签名；`codesign --verify --deep --strict` 验证通过。
- 未使用真实凭据上传音频或调用收费云转录，真实账号额度、模型权限与转录质量仍需用户实际任务验证。
