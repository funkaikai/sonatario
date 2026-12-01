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

- [x] 编写解析、并发写入、损坏文件、失败保留和更新冲突测试。
- [x] 实现版本化校验、串行原子持久化、Provider 与可选导航入口。
- [x] 运行数据/Provider 测试与 TypeScript 检查。

### Task 2: 收件箱和独立笔记

**Files:** 新增 `desktop/src/pages/main/components/personal-*.tsx`（行动页除外）、对应测试；新增本地编辑草稿状态模块。

**Interfaces:** 消费 Task 1 的 `usePersonalWorkspace()`；入口组件 `PersonalInbox`、`PersonalNoteEditor`。`PersonalInbox` 接收 `onRecord:()=>void`；编辑器从 Provider 的 selectedNoteId 获取笔记。导出草稿 dirty/subscribe API 给关闭保护集成。

- [x] 实现无标题快速记录、保存失败保留输入、收件箱列表和整理。
- [x] 实现独立笔记编辑/预览/标签与关联待办，草稿跨切换保留。
- [x] 测试记录保存、整理、编辑失败和页面切换。

### Task 3: 行动与来源关联

**Files:** `desktop/src/pages/main/components/personal-actions.tsx`, `note-task-action.tsx` 与对应测试。

**Interfaces:** `PersonalActions({onOpenTranscript:(path:string)=>Promise<void>})`；`NoteTaskAction({source:TaskSource})`。消费 Provider，不修改媒体正文或录音流程。

- [x] 实现新增、未完成/已完成筛选、完成/重新打开。
- [x] 实现独立笔记和媒体笔记关联待办，明确保存结果与失败提示。
- [x] 测试任务状态、关联导航、重复点击保护和失败保留。

### Task 4: 主页面、笔记库和语音接入

**Files:** `page.tsx`, `recents-sidebar.tsx`, `process-workspace.tsx`, `notebook-library.tsx`, `note-view.tsx`, `session.tsx`，新增语音收件箱桥接组件与测试。

- [x] 用 Provider 包装 Shell；在主区切换收件箱、独立笔记、行动，控制聊天与流程可见性。
- [x] 导航保留转录输入/最近记录；笔记库统一检索独立笔记与媒体笔记。
- [x] 收件箱语音入口进入现有录音面板；完成后将来源引用保存到收件箱，失败不丢失原项目。
- [x] 接入草稿关闭保护、来源打开错误提示，验证已有项目不受影响。

### Task 5: 验证和交付

- [x] 运行新增针对测试、全量 `pnpm test`、`pnpm exec tsc --noEmit`、ESLint。
- [x] 执行生产构建和本地 UI 验证，不调用收费 API。
- [x] 生成分支测试包并校验签名，保留基线包；提交本轮实现并报告两个提交及包路径。

## 验证记录（2026-11-23）

- 前端全量：131 个文件，1475 项测试通过。
- TypeScript：`pnpm exec tsc --noEmit` 通过。
- ESLint：0 错误；保留 `src/lib/logs.ts:58` 的既有未使用变量警告。
- 本地浏览器 mock 验证：文字记录保存、整理为独立笔记、关联待办、完成和重新打开、来源导航、跨页面编辑草稿保留；没有调用收费云服务。
- 新增持久化验证使用内存文件系统模拟：覆盖重载、并发写入、磁盘失败、损坏文件保护、更新冲突、符号链接拒绝和 Windows 替换恢复；尚未实测原生应用中的云录音及操作系统异常断电。
- 基线 Rust 验证为 381 通过、8 忽略；本轮无 Rust 源码变更。
- 原生权限补充：明确授予 `fs:allow-lstat`，增加静态 capability 回归测试，单项通过；TypeScript 与该文件 ESLint 复查通过。
- macOS Apple Silicon 生产包：`target/releases/Sonatario-3.2.2-personal-fc8f386a.app` / `.zip`，对应功能和权限代码提交 `fc8f386a`。
- 本地 ad hoc 签名及 `codesign --verify --deep --strict` 通过；未做 Apple Developer ID 签名或公证。
- 新分支 ZIP SHA-256：`923aeb7048bc924053b0221f90ef63fde7113cee3081b83cca919c24de682b34`。
- 基线包：`target/releases/Sonatario-3.2.2-20375dd4.zip`，保留供比较与回退。没有替换本机安装或推送远端。
