# 云端文件转录实施计划

**Goal:** 四家整文件云转录、私有 OSS/TOS 上传、原有队列和 CLI 校对闭环。

**Architecture:** Rust cloud_asr 模块负责凭据、音轨、存储和远端任务。前端仅持有公开设置、服务选择和任务状态；按原有 Transcript 保存结果。各模块并行开发，共享类型由协调者维护。

**Tech Stack:** 现有 Tauri、reqwest、tokio、FFmpeg、Serde、React；增加小型 HMAC/SHA1/Base64 库用于厂商协议。

## 约束

- 整文件提交，完成后展示全文，首阶段不做实时录音。
- 不自动切片、不静默更换厂商、不对不确定是否受理的提交请求自动重试。
- 普通 JSON 设置和事件中不包含密钥；不记录签名 URL 和原始云端错误。
- 文件不超过 700 行，JS 验证使用 pnpm，保留当前未提交改动。

## 实施任务

- [x] 定义 `cloud_asr/types.rs`、`task.rs` 和 `lib/cloud-asr.ts` 的统一配置／任务契约。
- [x] 凭据：`cloud_asr/credentials.rs` 原子私有文件，公开视图、保存和清除；测试符号链接、权限和脱敏。
- [x] 四家适配器：`providers/` 提交和查询；测试官方响应、签名、非成功状态与时间转换。
- [x] 对象存储：`storage/` 实现 OSS/TOS V4 PUT、GET 签名、受限 DELETE；测试官方签名、流式取消和清理边界。
- [x] 任务：`audio.rs` 准备单声道16k MP3；`commands.rs` 注册取消、查询、终态清理、恢复记录；验证取消不重提，结果保存后确认消费。
- [x] 前端：设置与模型选择、文件队列分流、无本地模型也能云转录、任务阶段和持久化来源。
- [x] 回归：相关 Rust、前端测试、TypeScript、应用构建；本地 HTTP 取消／响应上限／查询回退、浏览器 mock 页面；更新隐私和使用说明。尚未用本地 HTTP 服务模拟完整四家上传至清理的协议链路。
- [x] 明确真实服务验证状态：需要用户在设置中填凭据后再以指定音频联调，不搜集本机其他程序密钥。

验证记录见 `plans/cloud-file-transcription/cloud-file-transcription_001.md`。原生全量回归中既有媒体下载取消测试一次超时，单独复测通过。

## 固定接口

`cloud_asr_settings() -> CloudSettingsView`；`cloud_asr_save_provider(update: ProviderUpdate)`；`cloud_asr_save_storage(update: StorageUpdate)`；`cloud_asr_transcribe(options: CloudTranscribeOptions) -> Transcript`；`cloud_asr_cancel(requestId)`。

任务事件 `cloud_asr_progress` 携带 `{requestId, provider, stage, progress?}`，只更新匹配的 active job。配置字段均 camelCase，provider 为 `aliyun | volcengine | tencent | iflytek`。

原生 provider 接口：`submit(ctx, config, secrets, audio, source_url) -> RemoteTask`，`poll(ctx, config, secrets, remote) -> PollResult`。存储接口：`upload(ctx, config, secrets, audio) -> StoredObject`，`delete(ctx, config, secrets, key)`。任务编排负责轮询和取消。

最小验证命令：`cargo test -p vibe cloud_asr --offline`；`pnpm test` 选择 cloud-asr、转录队列及设置相关测试；`pnpm exec tsc --noEmit`；`pnpm exec tauri build --bundles app`。
