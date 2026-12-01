> 已于 2026-11-13 被 [CLI Agent 独立识别转录意图](../plans/2026-11-13-agent-only-transcription-intent.md) 替代。本文保留为历史方案，独立百炼意图 API 及相关设置已移除。

# 转录意图入口 Implementation Plan

**Goal:** 首页使用“Speak To Text, Everywhere.”并通过百炼专用决策 API 限定转录意图。

**Architecture:** 原生端复用百炼私有凭据调用 System One；前端输入编排先判断后解析下载。纯文件与录音直接转录，非转录请求不进入 CLI。

**Tech Stack:** 现有 Rust/reqwest/Tauri、React/TypeScript、Vitest；不增加依赖。

## Global Constraints

- 标题精确使用“Speak To Text, Everywhere.”。
- 保留后台并发、逐任务设置快照、取消、下载地址校验及内置校对。
- 不压测，不读取或输出密钥，不自动调用真实云服务。
- 每个实现文件小于 700 行，保留已有非本次改动。

## 合约

- IPC `transcription_intent_decide({options:{requestId:string,text:string,hasFiles:boolean}})` 返回 `{intent:'transcribe'|'missing_source'|'out_of_scope'|'unclear',confidence:number}`。
- IPC `transcription_intent_cancel({requestId:string})`，支持取消在先、注册在后以及迟到结果保护。
- 原生 `cloud_asr::intent` 固定北京 Workspace HTTPS `/compatible-mode/v1/systemone`，不接受用户 URL。
- 前端 `lib/transcription-intent.ts` 暴露 `classifyTranscriptionIntent(text,hasFiles,signal?)`；注册并清理 abort，包装固定安全错误。
- composer 暴露 `deciding:boolean`、`notice:string|null`，保留 `preparing`、`error`、`submit/retry/cancel/clear` 等；删除 `conversation` 和所有首页通用问答调用。
- 决策阈值 0.7；缺来源/无关/不清晰给普通提示，故障给错误提示；始终保留输入。

## Task 1: 原生 API 和离线协议验证

- [x] 新增 `desktop/src-tauri/src/cloud_asr/intent.rs` 和独立测试文件；复用凭据，限制 8 个决策请求、输入 16000 字符、响应 64 KiB、整体 20 秒超时。
- [x] 使用固定 choice 请求与具体 DTO，校验所有分类/概率字段、禁重定向、错误脱敏，处理原生取消。
- [x] root 注册模块/命令并加入关闭清理，执行 `cargo test -p vibe cloud_asr::intent`。

## Task 2: 提交门禁和生命周期

- [x] 新增前端 API 包装及模拟 IPC 测试；原生取消调用和异步超时/迟到保护。
- [x] composer 在同一个任务生命周期内判断并继续解析；每次新文本先判断，重试既有下载不重复判断；本地附件绕过纯文本判断。
- [x] 更新原来的问答测试为路由、失败保留、取消/卸载、附件、并发快照测试。

## Task 3: 首页与设置

- [x] 首页修改标题、副标题、placeholder、按钮，显示平台来源示例和文本去向；业务引导与技术故障分开显示。
- [x] AI 助手显示决策模型、凭据/Workspace 状态与配置跳转；百炼表单解释 Workspace 在意图判断中必填。
- [x] 更新相关 Vitest，验证 Enter/中文输入法和设置入口。

## Task 4: 整合与交付

- [x] root 删除首页和图形流程中的通用问答分支，新增“意图判断”步骤；浏览器模式明确模拟，不伪装真实 API 成功。
- [x] 更新首页/隐私/百炼说明，注明文本会发百炼，纯文件录音不依赖决策 API。
- [x] 运行相关 Vitest、`pnpm exec tsc --noEmit`、定向 ESLint、原生测试和 `git diff --check`。
- [x] `pnpm exec tauri build --bundles app`，`codesign --force --deep --sign -` 和严格验证。交付源码和新版 App，声明真实云服务未验证。

## 验证结果

- 相关前端测试：12 个文件、206 项通过，包含并发队列回归。
- 原生意图模块离线测试：14 项通过，覆盖请求协议、响应校验、取消、超时和响应大小限制。
- TypeScript 类型检查、定向 ESLint、`git diff --check` 通过。
- 浏览器验证：1440×900、900×700 首页无横向溢出，百炼配置跳转可用。预览模式明确提示未连接真实决策服务。
- macOS Release App 构建成功，重新签名后 `codesign --verify --deep --strict` 通过。
- 未调用真实百炼服务，未验证真实模型分类准确率，未实施压测。
