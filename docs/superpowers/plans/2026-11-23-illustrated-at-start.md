# Illustrated At Start Implementation Plan

**Goal:** 开始转录前选择图文，首次保留视频并自动生成，同时修复已有 B站下载失败。

**Architecture:** composer 在任务项冻结 `generateIllustrations?: boolean`；下载 IPC 可选 `preserveVideo?: boolean` 返回同一 `path` 的完整视频；queue 传递会话标记；图文 hook 等保存位置稳定后复用本地视频，自动尝试一次。旧项目结构和默认音频行为保持兼容。

**Tech Stack:** React / TypeScript / Tauri / Rust / 现有 yt-dlp 和 FFmpeg。

- [x] 原生下载：`media_download.rs` 支持可选视频模式，复用取消/边界/错误分类；真实视频和声音验证。
- [x] 输入区：`use-media-composer.ts` 和 `idle-hero.tsx` 开关、提交快照、合集/重试继承；`media-download.ts` 可选参数。
- [x] 自动生成：`transcribe-queue-types.ts`、`use-transcribe-queue.ts` 传播会话标记；`use-illustrated-notes.ts` 等待保存后的媒体路径并自动一次，失败不循环。
- [x] 下载修复：H.264 优先和短边720p，固定分类错误贯通 IPC；567无自动重试且不使登录态失效。
- [x] 验证：相关 Vitest、Rust测试、类型检查、构建、原链接/应用生成及重开；记录到 `plans/illustrated-notes/illustrated-notes_001.md`。

具体测试：默认 `download_media` 参数不新增字段；开启时传 `preserveVideo: true`，queue携带标记；重试沿用初始值；已done且savedPath稳定的请求一次调用create，本地音频跳过，save延迟期间不运行，失败/取消不自动重试，hydrated不运行。使用本地官方yt-dlp离线格式夹具验证H.264优先和竖屏选择，无外网数据输出。
