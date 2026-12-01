# 图文笔记 Implementation Plan

**Goal:** 对本地或网络视频生成可保存、可阅读、可导出的截图加讲解笔记。

**Architecture:** 独立原生图文模块管理视频读取、稳定画面抽帧及附件；前端 hook 管理各任务状态和自动加载，独立图文视图与导出复用转录时间轴。项目侧车文件避免更改既有转录持久化协议。

**Tech Stack:** Tauri Rust、已有 FFmpeg/yt-dlp、React、Vitest。

## Tasks

- [x] 原生模块：实现设计中的四个命令及事件、受限存储、取消与资源上限；添加合成视频和附件安全测试。职责独立文件，父代理只注册命令。
- [x] 前端模块：`lib/illustrated-notes.ts` 定义解析契约和时间对齐；`lib/illustrated-export.ts` 实现带图片 HTML/Markdown；`hooks/use-illustrated-notes.ts` 管理生成、取消、保存和自动加载；添加回归测试。
- [x] 图文 UI：新增图文视图、放大查看和生成/取消/重试/导出入口；扩展 TranscriptTab、toolbar 和 SessionView。仅使用固定 Session illustrations 契约。
- [x] 集成：Session 接通 hook，注册原生命令，同步隐私/功能说明；相关前后端检查、合成视频与 macOS 构建签名，界面核对。

验证证据与边界见 [实测记录](../../../plans/illustrated-notes/illustrated-notes_001.md)。

## Shared contract

以设计文件为接口唯一来源。并行工作分成原生、前端业务、UI 三组；共享 Session、命令注册、文档仅由父代理修改；不修改与任务无关文件。
