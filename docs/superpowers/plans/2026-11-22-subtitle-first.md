# 人工字幕优先 Implementation Plan

**Goal:** 可信人工原语言字幕通过结构检查后跳过识别模型，其余情况回退 ASR。

**Architecture:** 原生字幕模块负责发现、读取、解析和质量检查；输入处理器读取并将合格字幕快照交给队列；队列复用已有持久化和导出。独立设置及来源展示负责用户选择与质量边界说明。

**Tech Stack:** Rust、现有 yt-dlp/reqwest、React、Tauri、Vitest。

## Global Constraints

- 仅人工原语言字幕；未知类型、语言、错误或不合格字幕回退。
- 音频保留供核对；新可选来源元数据向后兼容；字幕时间单位为百分之一秒。
- 复用代理、登录、取消、超时、大小上限及受限网络请求；不记录凭据、签名字幕 URL 或下载器原始输出。
- 每文件不超过 700 行；保留工作区既有未提交改动；不增加重型依赖。

## Tasks

- [x] 原生字幕读取：新增 `media_subtitles.rs` 和独立解析/质量测试模块；输入 `url, requestId`，返回设计契约。覆盖人工证据、自动/翻译排除、解析及质量阈值、失败和取消；父代理负责命令注册。
- [x] 前端队列：新增 `lib/media-subtitles.ts` 契约；扩展 `transcription-source.ts` 和 `transcribe-queue-types.ts`；修改 composer/queue，在字幕命中时完全跳过 ASR 配置和调用，复用保存导出。测试 `accepted`、`fallback`、取消与重开来源。
- [x] 设置及来源：扩展 Preference 和配置键，新增独立“字幕与转录”设置页；结果展示来源、边界提示和现有重识别入口；父代理负责 settings/page.tsx 的新路由注册。
- [x] 集成验证：注册原生命令和设置页；相关 Vitest、Rust 单元测试、TypeScript/ESLint；联网读取案例；macOS 打包与签名核对。

## 固定交接

`SubtitleTranscriptionSource` 与原生 source 字段严格使用设计文档契约；父代理只编辑注册文件、文档和集成问题，其余职责由不同模块实现，避免共享文件改动。

## 验证记录

- 前端字幕、来源、持久化、设置、进度等 10 个文件 153 项测试通过；现有 composer/queue 与摘要 8 个文件 101 项通过。随后首页提示修订对应 29 项通过；相关 ESLint、TypeScript 和前端生产构建通过。
- 原生字幕模块离线测试 12 项通过，另有 1 项显式联网探测默认忽略；覆盖人工/原语证据、自动/翻译拒绝、格式/时间单位、缺段/重复、Cookie作用域、取消和超时终止进程。
- 真实 YouTube 样例 UF8uR6Z6KLc：使用应用自有 yt-dlp 与既有媒体代理，接受 244 段人工原语言字幕，通过结构检查；未运行 ASR。
- B 站匿名 API 探测返回 HTTP 412，无法据此验证真实人工字幕的正向接受。此分支按读取失败回退；人工标识与原语信息缺失拒绝逻辑由离线用例覆盖。
- 补上字幕极快完成时自动摘要可能漏触发的问题，联合 queue/summaries 回归先失败、修复后通过；保留历史手动及稍后启用不补发的行为。
- macOS release 应用构建通过，输出 `target/release/bundle/macos/Sonatario.app`；本地签名及 `codesign --verify --deep --strict` 通过。已启动新构建并通过原生 UI 点击“设置 → 字幕与转录”，确认默认“仅人工原语言字幕优先”，独立 B 站登录态入口保留。
