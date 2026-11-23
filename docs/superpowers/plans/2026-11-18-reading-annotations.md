# Reading Annotations Implementation Plan

**Goal:** 使用开源 web-highlighter 为阅读稿提供选区颜色与加粗，并本地持久保存。

**Architecture:** 标注校验与项目保存沿用现有 readingDraft 和串行编辑通道；独立文本组件管理高亮库与浮动工具条，ReadingDraftView 接入。存储和 UI 分开实现，统一契约后集成，不修改现有 Agent、转录、纯文本复制或导出逻辑。

**Tech Stack:** React、TypeScript、web-highlighter 0.8.0（MIT）、Vitest、Tauri 本机文件。

## Constraints

- 仅阅读稿；红/绿/蓝/粉文字颜色、加粗、清除此处标记；不使用远端标注服务。后续纠正与撤销支持见 `2026-11-18-reading-mark-undo.md`。
- 新增 readingDraft.annotations 可选字段，旧稿兼容；新稿不误用旧标记。
- 保留当前脏工作区；不做压测，不提交无关代码。

## Tasks

- [x] 调研官方源码与发布包、确认许可并安装精确版本。
- [x] 定义 ReadingAnnotation 与严格解析；接入读取及项目串行保存，并测试无效输入和保存竞争。
- [x] 集成高亮库、浮动工具条、颜色/加粗/清除、搜索及 React 生命周期隔离。
- [x] 用真实库测试跨段标注、恢复、重叠、清除及文稿切换。
- [x] 运行相关测试、TypeScript、ESLint；实际页面验证并构建、签名。

## Validation evidence

- 7 个相关测试文件共 87 项通过，含真实 web-highlighter 的跨段、重叠与选区工具条测试。
- TypeScript 与本次新增/修改的适配文件 ESLint 通过。已有 reading-draft.ts 的第 49 行存在 no-useless-escape 错误，与本次类型字段无关，保留未改。
- 本机浏览器模拟页面实际验证了选区工具条、颜色、加粗、清除、切换文稿后恢复；浏览器模拟不触发真实模型请求。画面存于 /tmp/vibe-reading-annotations-preview.jpg。
- 许可文本随前端产物附带。
- pnpm exec tauri build --bundles app 成功；生成 target/release/bundle/macos/Vibe Qwen.app，保留项目原有 entitlements 完成本机 ad-hoc 签名，codesign --verify --deep --strict 通过。
