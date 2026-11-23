# Resizable Transcript Chat Implementation Plan

**Goal:** 通过顶部手柄上下拖动调整文稿对话区高度。

**Architecture:** 新建 `use-transcript-chat-height.ts` 管理高度、Pointer Events、键盘、窗口边界和本地保存；`transcript-chat.tsx` 接入分隔条与 flex 滚动区域；`page.tsx`、`layout.tsx` 隐藏挂载的阅读区以进入专注对话。沿用现有布局，不增加依赖。

**Tech Stack:** React、TypeScript、Pointer Events、localStorage、Vitest。

## Global Constraints

- 默认窗口高度 40%，最小 240px，保留顶部 56px 和正文 220px；小窗口允许收紧最小高度。
- 达到工作区 70% 时专注对话，回落至 62% 或点击返回原文时恢复分屏；专注状态隐藏原文和流程但保留挂载。
- 不改变 Codex、转录、文稿保存及原有任务隔离逻辑；保留工作区其他改动。
- 不压测；不提交工作区已有变更。

### Task 1: 高度交互与布局

Files: `desktop/src/pages/main/hooks/use-transcript-chat-height.ts`、`desktop/src/pages/main/components/transcript-chat.tsx`。

- [x] 创建高度 hook，保存 `vibe_transcript_chat_height`，钳制显示高度而不覆盖大窗口偏好。
- [x] 捕获主指针，向上拖扩大；结束/失焦/取消/卸载释放拖动状态。收起时拖动展开。
- [x] 实现双击复位、方向键每次 32px（Shift 64px）、Home/End 边界。
- [x] 顶部分隔条设置 separator 语义；展开面板显式高度，消息区 `flex-1 min-h-0`，输入表单固定底部。

### Task 2: 验证与交付

Files: `desktop/src/pages/main/hooks/use-transcript-chat-height.test.tsx`、`desktop/src/pages/main/components/transcript-chat.test.tsx`。

- [x] 受控指针/窗口测试覆盖拖动、边界、存储不可用、复位、键盘和清理。
- [x] 对话组件测试验证展开、收起和记录独立滚动；运行现有相关测试及 TypeScript、ESLint。
- [x] 实际窗口验证上下拖动与复位；构建 app 并通过严格签名验证。

## 完成验证

- 拖动/阈值/窗口边界/清理/键盘/持久化与页面集成：4 个测试文件、43 项通过。
- 既有问答、隐藏音频、SessionView：3 个测试文件、40 项通过。
- TypeScript 与改动文件 ESLint 通过；release app 构建与严格签名验证通过。
- 1280×820 实际浏览器窗口验证上拖吸附、下拖返回及返回原文按钮；只使用模拟文稿，不调用真实 CLI。

## 到顶按钮交互修正

- [x] 专注状态在指针释放后用“收到底部”按钮替换顶部拖动手柄，点击直接收起记录、固定底部输入并恢复原文。
- [x] 保留拖动中的指针捕获，收起不取消回答，不清空草稿与问答，重新展开恢复分屏。
- [x] 相关 3 个测试文件、34 项测试通过；TypeScript 和定向 ESLint 通过。

## 任意高度一键收起（2026-11-18）

- [x] 展开时始终显示“收到底部”按钮，分屏状态保留独立拖动手柄，收起时恢复紧凑输入区。
- [x] 验证最小高度、分屏和专注状态都能一键收起，草稿、历史记录与正在生成的回答保留。
- [x] 相关 3 个测试文件、36 项测试通过；TypeScript 和定向 ESLint 通过。

## 统一控件与稳定阅读位置（2026-11-18）

- [x] 手柄与收起按钮合成一个可点击、可拖动的胶囊控件，区分轻点与拖动，避免拖动释放后误收起。
- [x] 展开及切换文稿时直接展示对话顶部，移除平滑滚到底部及更新时自动滚动。
- [x] 相关 3 个测试文件、38 项测试通过；TypeScript 与定向 ESLint 通过。
- [x] 实际浏览器使用模拟文稿验证融合按钮点击展开/收起、拖动后不误收起；记录滚动到 169px 后收起重开，直接回到 0px。未调用真实 Codex。
- [x] release app 构建完成，严格签名检查通过。
