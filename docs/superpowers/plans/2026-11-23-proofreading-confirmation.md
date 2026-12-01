# 阅读稿整理操作确认实施计划

**Goal:** 所有手动整理与取消整理入口先弹窗确认，再调用现有校对生命周期方法。

**Architecture:** 新增局部确认 Hook，复用 Dialog；按钮只打开请求，确认后基于最新文稿状态调用 generate/cancel，不改自动整理生命周期。

**Tech Stack:** React、TypeScript、Radix Dialog、Vitest。

## Tasks

- [x] 扩展 `desktop/src/pages/main/components/reading-draft-view.test.tsx`：验证确认门槛、放弃和关闭、任务切换及状态变化，先运行得到预期失败。
- [x] 新增 `desktop/src/pages/main/hooks/use-proofreading-confirmation.tsx`：集中请求快照、状态复核、防重提交及弹窗文案。
- [x] 修改 `desktop/src/pages/main/components/reading-draft-view.tsx`：顶部动作及空白稿生成/重试使用确认入口。
- [x] 运行阅读稿、工具栏、校对生命周期与转录取消的相关测试，执行 `pnpm exec tsc --noEmit`、定向 ESLint、前端构建以及改动检查。

## 实施边界

- 不修改持久化结构、Agent 调用协议、自动校对调度或转录取消行为。
- 本次仅做本地测试与应用构建，不触发真实模型请求。

## 验证结果

- 5 个相关测试文件共 97 项通过，其中阅读稿组件 24 项。
- TypeScript、定向 ESLint 和改动空白检查通过；构建保留已有包体积提示。
- `pnpm exec tauri build --bundles app` 完成；产物为 `target/release/bundle/macos/Sonatario.app`。
- 按现有 entitlements 完成 ad-hoc 签名，`codesign --verify --deep --strict` 通过。
- 未调用真实模型，未重启用户正在运行的应用。组件测试出现已有 Spinner 嵌套于段落的 HTML 警告，不属于本次改动。
