# Media collections implementation plan

**Goal:** 合集清单导入及持久化最近记录归组。

**Architecture:** 原生只读提取、共享合集 DTO、现有任务队列逐条接收、侧栏统一分组；不增加依赖。

**Tech Stack:** React/TypeScript、Tauri/Rust、yt-dlp、Vitest。

## Tasks

- [x] 新建 `desktop/src/lib/media-collection.ts` 定义合集 DTO、URL 检测及校验；新建原生 `cmd/media_collection.rs` 使用 yt-dlp 输出 JSON，复用代理和 Cookie，具备超时、输出上限、取消和错误分类。
- [x] 在 `transcribe-queue-types.ts`、`use-transcribe-queue.ts`、`use-project-edits.ts` 和 `transcripts-store.ts` 传递并保存 `collection?: CollectionMembership`；轻量元信息独立保存并随重命名和重新打开保留。
- [x] 扩展 `use-media-composer.ts` 检测合集并暂停至清单确认；新增选择弹窗，逐条下载后加入队列，重试时不重复提交成功项。
- [x] 扩展最近记录统一分组，复用现有单条操作；搜索、折叠、状态、排序与运行中任务保持隔离。
- [x] 验证解析和持久化边界、分批归组、取消、选择和队列行为；运行相关 Vitest、前端构建、原生目标测试及应用打包签名。

## Validation cases

- 相同 ID 不同跟踪参数合并；相同标题不同 ID 不合并；独立视频不自动加入合集。
- 旧记录兼容、损坏元信息容错、重启后恢复、重命名保持分组。
- 不选择时不下载；最多 20 条；下一页保留选择；取消不会留下悬挂任务；每条下载完成即可转录。
- 列表搜索组名/视频名、展开折叠、运行中与完成条目无重复；用户选择任务不被后续入队抢走。

## Verification

- Vitest：合集 URL、预览选择、取消与重试、逐条入队、标题保留、侧栏混合状态、搜索与折叠、项目持久化及重命名相关测试通过。
- Rust：`cargo test -p vibe media_collection -- --nocapture`，14 个测试通过，包含超时、取消、输出上限及子进程清理。
- `pnpm build` 通过；应用打包成功，并通过 `codesign --verify --deep --strict`。
- 浏览器模拟流程验证：解析清单、选择两条、逐条转录、标题保留、最近记录自动归组及折叠。截图 `/tmp/vibe-collection-preview.jpg`。
- 未运行真实 B 站合集提取、媒体下载或付费 STT；模拟结果不代表平台网络及登录态已经验收。
