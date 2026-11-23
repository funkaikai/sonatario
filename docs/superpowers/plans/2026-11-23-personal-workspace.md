# Personal Workspace Implementation Plan

> **For agentic workers:** Execute the tasks below in parallel on disjoint modules after the shared contract is fixed. The coordinator owns shell integration and final verification.

**Goal:** 打通记录、收件箱、独立笔记和关联待办。

**Architecture:** 本地个人空间文件独立于媒体项目；React Provider 提供可靠写入与页面导航，现有笔记库接纳独立笔记，现有录音流程作为语音输入来源。

**Tech Stack:** React 19、TypeScript、Tauri fs/path、现有 Markdown 和 UI 组件、Vitest。

## Global Constraints

- 不引入依赖，不上传普通文字，不改写转录来源。
- 单文件不超过 700 行，不拆分接近限制的既有大文件。
- 写失败保留输入和旧数据；读取失败禁止覆盖；本地文件不是安装包资源。
- 本次不做提醒、复杂项目管理或跨笔记 AI。

### Task 1: 本地数据和状态契约

**Files:** `desktop/src/lib/personal-workspace.ts`, `desktop/src/lib/personal-workspace-store.ts`, `desktop/src/providers/personal-workspace.tsx` 及对应测试。

**Interfaces:** 类型以设计文档为准；Provider 的 createNote 输入为 `{text,title?,tags?,origin?,transcriptPath?,state?}`，返回 `Promise<PersonalNote>`；updateNote 输入为 `(id,{text,title,tags},expectedUpdatedAt)`，返回 `Promise<PersonalNote>`；其他写操作返回 `Promise<void>`。`createTask(text,source?)`，`toggleTask(id)`；`section: 'inbox'|'note'|'actions'|null`。

- [ ] 编写解析、并发写入、损坏文件、失败保留和更新冲突测试。
- [ ] 实现版本化校验、串行原子持久化、Provider 与可选导航入口。
- [ ] 运行数据/Provider 测试与 TypeScript 检查。

### Task 2: 收件箱和独立笔记

**Files:** 新增 `desktop/src/pages/main/components/personal-*.tsx`（行动页除外）、对应测试；新增本地编辑草稿状态模块。

**Interfaces:** 消费 Task 1 的 `usePersonalWorkspace()`；入口组件 `PersonalInbox`、`PersonalNoteEditor`。`PersonalInbox` 接收 `onRecord:()=>void`；编辑器从 Provider 的 selectedNoteId 获取笔记。导出草稿 dirty/subscribe API 给关闭保护集成。

- [ ] 实现无标题快速记录、保存失败保留输入、收件箱列表和整理。
- [ ] 实现独立笔记编辑/预览/标签与关联待办，草稿跨切换保留。
- [ ] 测试记录保存、整理、编辑失败和页面切换。

### Task 3: 行动与来源关联

**Files:** `desktop/src/pages/main/components/personal-actions.tsx`, `note-task-action.tsx` 与对应测试。

**Interfaces:** `PersonalActions({onOpenTranscript:(path:string)=>Promise<void>})`；`NoteTaskAction({source:TaskSource})`。消费 Provider，不修改媒体正文或录音流程。

- [ ] 实现新增、未完成/已完成筛选、完成/重新打开。
- [ ] 实现独立笔记和媒体笔记关联待办，明确保存结果与失败提示。
- [ ] 测试任务状态、关联导航、重复点击保护和失败保留。

### Task 4: 主页面、笔记库和语音接入

**Files:** `page.tsx`, `recents-sidebar.tsx`, `process-workspace.tsx`, `notebook-library.tsx`, `note-view.tsx`, `session.tsx`，新增语音收件箱桥接组件与测试。

- [ ] 用 Provider 包装 Shell；在主区切换收件箱、独立笔记、行动，控制聊天与流程可见性。
- [ ] 导航保留转录输入/最近记录；笔记库统一检索独立笔记与媒体笔记。
- [ ] 收件箱语音入口进入现有录音面板；完成后将来源引用保存到收件箱，失败不丢失原项目。
- [ ] 接入草稿关闭保护、来源打开错误提示，验证已有项目不受影响。

### Task 5: 验证和交付

- [ ] 运行新增针对测试、全量 `pnpm test`、`pnpm exec tsc --noEmit`、ESLint。
- [ ] 执行生产构建和本地 UI 验证，不调用收费 API。
- [ ] 生成分支测试包并校验签名，保留基线包；提交本轮实现并报告两个提交及包路径。
