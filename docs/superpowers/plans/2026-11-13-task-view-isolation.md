# 并行任务视图隔离与取消确认 Implementation Plan

**Goal:** 切换任务不串入其他输入状态，转录取消需要用户明确确认。

**Architecture:** 页面和流程图复用只读视图判定，恢复输入入口保留原草稿；统一的确认 Hook 和 Dialog 绑定打开时的任务 ID，队列对固定 ID 集合一次标记取消后再调度，原有取消原语负责实际停止和保存。

**Tech Stack:** React、TypeScript、现有 Radix Dialog、Vitest、Playwright Mock。

## Global Constraints

- 保留后台转录与下载，不依赖外部服务做测试，不做压测。
- 只修复视图归属和取消交互，不修改云协议和项目格式，每文件不超过 700 行。
- 不提交或重置无关工作区改动。

### Task 1: 视图隔离

- [x] `page.tsx` 和 `lib/process-flow.ts` 使用同一视图选择：选中任务时展示任务，否则展示输入；录音沿用已有覆盖行为。
- [x] `session.tsx` 文件暂存明确打开输入页，增加不清空的 resumeInput；侧栏提供恢复草稿/失败记录入口。
- [x] 回归覆盖旧失败、后台解析/下载/附件、任务切换、恢复输入及局部失败后的任务结果。

### Task 2: 取消确认

- [x] 单任务和全部取消通过 Hook 弹窗，不提前发送取消。
- [x] 记录目标 ID 快照，确认时只取消仍活动的原目标；关闭与 Escape 不取消。
- [x] 接入工具栏和侧栏；覆盖继续/确认/选择变化/完成变化/新增任务/全部。

### Task 3: 验证交付

- [x] 运行相关 Vitest、类型和 lint，本地浏览器验证多任务失败切换与确认取消。13 文件 220 测试通过，完整 tsc、相关 ESLint 通过；浏览器验证失败输入返回、文稿切换、继续/Escape 保持转录、确认仅取消一次。
- [x] macOS 构建和本地签名严格验证，说明真实云未测试。`pnpm exec tauri build --bundles app` 完成；应用位于 `target/release/bundle/macos/Vibe Qwen.app`，ad-hoc 签名及 `codesign --verify --deep --strict` 通过。未调用真实云服务或进行压测。
