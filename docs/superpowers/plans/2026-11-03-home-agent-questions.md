# Home Agent Questions Implementation Plan

> **For agentic workers:** 用户本轮已明确修正要求，按独立模块实现，由协调者整合和验证。

**Goal:** 首页没有链接的普通提问交给所选 CLI Agent，并展示回复。

**Architecture:** 新增独立的内存对话 hook，复用现有 AiClient 的 Channel、取消和受限执行。媒体 composer 负责按文本/链接分流，页面复用现有 Markdown 风格展示问答。

**Tech Stack:** React、TypeScript、Tauri Channel、Vitest，无新依赖。

## Global Constraints

- 不改项目持久化或原生 CLI 权限。
- 附件路径不进入聊天 prompt。
- 输入和最近历史按 UTF-8 预算限制；只有最终成功回复进入历史。
- 所有新增文件低于 700 行，保留此前未提交的 CLI 集成改动。

## Task 1：对话调用

Files: `desktop/src/pages/main/hooks/use-agent-conversation.ts` 及测试。

- [x] 实现 `useAgentConversation(connection)`，暴露 `{turns,pending,submit,retry,cancel,clear}`。
- [x] `AgentTurn` 包含 `id/agent/question/answer/status/error?`，status 为 `running/done/error/cancelled`。
- [x] 首问保持原文，追问仅保留同 Agent 最近成功问答；失败/取消不保留草稿为成功。
- [x] 验证直接调用、快照、重复提交、失败重试、取消与卸载、上下文预算。

## Task 2：首页展示

Files: `components/agent-conversation.tsx`、`idle-hero.tsx` 及页面测试。

- [x] 展示提问、Markdown 回答、运行状态、失败重试和取消。
- [x] 输入可提问，发送按钮按聊天/媒体显示，普通问题不依赖 STT。
- [x] 复用 MediaInputProgress 容纳对话，使附件转写后回复仍可见。

## Task 3：分流和整合

Files: `use-media-composer.ts`、`session.tsx`、`lib/media-input.ts`、Mock、说明与验证脚本。

- [x] 无 HTTP/HTTPS 标记的文字调用 conversation；附件独立处理，链接仍严格解析。
- [x] busy/cancel/clear 统一覆盖聊天；取消后不继续提交附件。
- [x] 更新旧分享测试为真实带链接输入，增加无 STT/混合提交回归。
- [x] 运行相关测试、全量前端、TypeScript 和桌面构建，更新验收记录。
