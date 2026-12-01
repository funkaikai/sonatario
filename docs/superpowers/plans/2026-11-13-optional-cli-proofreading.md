# Optional CLI proofreading implementation plan

**Goal:** 未配置 CLI Agent 的用户转录完成后直接阅读原始转录。

**Architecture:** 使用现有 Agent 选择和明确可执行路径判断已配置状态；自动校对生命周期在不满足条件时记录跳过，并保持原文视图。设置操作明确绑定路径，不新增配置结构。

**Tech Stack:** React、TypeScript、Tauri、Vitest。

## Tasks

- [x] `lib/ai/config.ts` 新增 `hasConfiguredAgent`，保持默认 Codex 和旧结构；添加配置判断回归。
- [x] `use-proofreading.ts` 自动/手动入口不启动未配置校对，跳过任务不在配置后自动补发；验证批量和取消行为。
- [x] `agent-connections.tsx` 添加不使用选项，显式选择/测试成功绑定路径，保留凭据和已有任务设置；更新设置测试。
- [x] 阅读稿动作无配置无内容时隐藏，已有稿可查看；流程图只显示实际可执行的校对步骤；更新 UI 测试。
- [x] 同步说明，定向测试、类型/代码检查，构建 App 并严格验签。白名单包完成后再次只在内存比对本机凭据，确保未打包。

## 验证结果

- 16 个相关 Vitest 文件，201 项测试通过，覆盖本地/云端队列、校对生命周期、设置、视图和流程图。
- TypeScript、定向 ESLint 和 `git diff --check` 通过；构建只有已有的包体积提示。
- 浏览器模拟：默认 Codex 但空路径的文件任务完成后显示原文，Agent 调用为 0，无阅读稿按钮及校对节点；设置中关闭与显式绑定 Codex 路径通过。
- `pnpm exec tauri build --bundles app` 成功，重新签名并通过 `codesign --verify --deep --strict`。
- 仅在内存中以本机实际凭据比对 26 个前端/应用文件及 241 个内嵌资源，匹配为 0；未输出凭据。
- 未调用真实收费模型，也未压测。
