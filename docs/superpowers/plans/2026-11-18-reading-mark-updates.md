# Reading Mark Updates Implementation Plan

**Goal:** 标记时只更新相关文字，避免保存回传造成全文重建，并合并连续保存。

**Architecture:** 沿用 web-highlighter 与现有标记格式。颜色/加粗仅重绘相关包装节点；新增选区直接使用库产生的节点；清除与撤销只恢复受影响段落及跨段关联标记。React 保留同一文稿的标注器，识别本地保存回传，防止迟到结果覆盖更新的标记。项目保存仍按文稿串行，合并排队快照，不引入延时保存定时器。

**Tech Stack:** React 19、TypeScript、web-highlighter 0.8.0、Vitest。

## Constraints

- 不更换标注库、不改变持久化格式、复制或导出。
- 保留跨段、重叠、搜索、撤销、清除、旧稿校验和本地保存错误提示。
- 不进行耗时测试、压测或建立性能指标；用户自行验证实际速度。
- 保存与文稿切换、重命名、原始转录编辑和首次落盘保持兼容。

## Tasks

- [x] `reading-annotation-engine.ts`：新增和样式修改局部处理；恢复按差异更新，跨段变更仅扩展到关联段落，缓存段落与校验器。
- [x] `reading-annotated-text.tsx`：生命周期只随正文改变；搜索单独更新；保存确认不重建 DOM，并忽略仍有本地变更时的旧回传。
- [x] `use-project-edits.ts`：文稿级合并排队标记保存，即时更新界面、串行写入最新路径，不刷新未变化的最近记录目录。
- [x] 使用真实标注库测试重叠、跨段、重复恢复，以及未涉及段落/标记节点保持不变；检查迟到回传与并发保存正确性。
- [x] 运行相关测试、TypeScript、ESLint、前端及应用构建和签名检查；更新使用文档。只检查正确性，不测耗时。

验证记录：8 个相关测试文件、118 项测试通过；全项目 TypeScript 和涉及文件 ESLint 通过。断言使用节点身份、选区内容、最终持久化结果及写入次数验证优化路径，没有耗时阈值、性能采样或压测。

`pnpm exec tauri build --bundles app` 成功，本机 ad-hoc 签名后 `codesign --verify --deep --strict` 通过。产物 `target/release/bundle/macos/Vibe Qwen.app`；未替换或启动用户运行中的应用。构建日志 `/tmp/vibe-reading-mark-updates-build.log`。Vite 保留已有 chunk size 提示。
