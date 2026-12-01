# Transcript Chat Implementation Plan

**Goal:** 用围绕当前文稿的 Codex 对话替换底部播放器 UI。

**Architecture:** 新增文稿问答上下文规划模块、任务级问答 hook 和底部组件，复用现有 `createClient` 与 `setJobThread`。不改动 STT、自动校对、默认 Agent 与项目协议。

**Tech Stack:** React、TypeScript、现有 Tauri CLI 通道、Vitest；无新增依赖。

## Global Constraints

- Codex 专用路径、认证和模型沿用用户本机配置；不写入凭据。
- 不依赖自动摘要开关；不静默截断长文；不增加第四列。
- 保留现有修改；不压测；文件控制在 700 行内。

### Task 1: 任务级问答与全文上下文

Files: `desktop/src/pages/main/lib/transcript-chat.ts`、`desktop/src/pages/main/hooks/use-transcript-chat.ts` 及同目录测试。

- [x] 规划 JSON 数据边界、完整正文、近期历史与固定指令预算；长文全部分段提取证据，最多 128 段、5 轮压缩。
- [x] 创建 `useTranscriptChat(queue)`，暴露每任务的 pending、question、draft、progress、error、send、cancel；显式使用 Codex。
- [x] 测试从正文末尾取得证据、UTF-8 预算、原文编辑/删除/停止/切换任务时的迟到响应隔离，以及 `setJobThread` 保存最终回答。

### Task 2: 底部对话区

Files: `desktop/src/pages/main/components/transcript-chat.tsx`、`desktop/src/pages/main/session.tsx`、`desktop/src/pages/main/page.tsx`、`desktop/src/pages/main/components/transcript-audio.tsx` 及对应测试。

- [x] 接入会话级 hook，底部显示输入、快捷问题、Codex 状态与展开/收起按钮。
- [x] 展开时展示本文章的问答与流式回答，输入草稿按任务保留；Enter 发送、Shift+Enter 换行、IME 确认和长按不重复提交。
- [x] 使用隐藏且按需加载的音频控制器保留正文回听，移除底部播放 UI。
- [x] 测试快捷总结、失败重试、任务切换、取消、未配置与转录中提示，以及首页隐藏。

### Task 3: 验证与交付

- [x] 运行新增测试与相关页面/文稿持久化/播放测试。
- [x] 运行 `pnpm exec tauri build --bundles app`；修复本次引入的问题。
- [x] 对构建后的应用签名并执行 `codesign --verify --deep --strict`；说明实时服务验证范围。

## 验证结果

- 9 个相关测试文件、121 项测试通过；TypeScript 和改动文件 ESLint 通过。
- 本地浏览器模拟验证总结、展开/收起及切换文章记录隔离；未调用真实 Codex、未压测。
- Tauri release app 构建通过，ad-hoc 签名与 `codesign --verify --deep --strict` 通过。
- 修正演示层旧测试的 CLI 配置前提；问答 Markdown 不自动加载外部图片。
