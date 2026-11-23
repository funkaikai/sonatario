# CLI Agent Integration Implementation Plan

> **For agentic workers:** 按独立模块执行本计划，由协调者审核和集成；用户已授权开始实施。

**Goal:** 所有 Vibe AI 文本任务改用 Claude Code、Codex、Gemini CLI、OpenCode 本机命令。

**Architecture:** 保留前端 AiClient 接口，Tauri Channel 传递正文事件。Rust 后端固定适配命令、检测能力并管理有界子进程、取消与超时；CLI 配置和认证沿用原有安装。

**Tech Stack:** React、TypeScript、Tauri 2、Rust、Tokio、Vitest；复用现有依赖。

## Global Constraints

- 单文件不超过 700 行；共享配置仅由协调者修改。
- 默认 Agent 不自动选择；失败不自动切换厂商或回退 HTTP。
- 输入走 stdin；进程参数用数组；工具权限必须在运行层限制。
- 不读取认证文件，不自动安装或登录，不修改用户 CLI 配置。
- 已有提示词、开关、上下文预算和项目结果迁移保留。

## 接口契约

```ts
type AgentId = 'claude' | 'codex' | 'gemini' | 'opencode'
type AgentConfig = { executable: string; model: string }
type AiConnection = {
  agent: AgentId | null
  contextTokens: number
  agents: Record<AgentId, AgentConfig>
}
type AgentStatus = {
  id: AgentId; available: boolean; compatible: boolean
  executable: string | null; version: string | null; error: string | null
}
type AgentEvent = { type: 'text'; text: string }
```

Tauri 命令：

```ts
invoke<AgentStatus[]>('detect_agents', { configs: connection.agents })
invoke<string>('execute_agent', {
  request: { requestId, agent, executable, model, prompt, timeoutMs },
  onEvent: new Channel<AgentEvent>()
})
invoke<void>('cancel_agent', { requestId })
```

空路径和空模型表示自动检测与 CLI 默认模型。execute_agent 返回最终正文；Channel 事件为正文增量/块，最终状态以命令结果为准。错误结构 `{code,message}`，message 为不含原始 stderr/正文/凭据的用户可读信息。

## Task 1: 原生执行器

**Files:** 新增 `desktop/src-tauri/src/agents/{mod,types,detect,adapters,protocol,runner,tests}.rs`；注册由协调者修改 `main.rs`。

- [x] 定义契约类型和 `detect_agents`、`execute_agent`、`cancel_agent`，后端枚举验证 Agent ID。
- [x] 检测 PATH 和常见安装目录、显式路径、版本与必要参数；限制检测输出和时间。
- [x] 四家固定命令、临时目录、stdin、权限覆盖、按协议取正文；不兼容参数应明确失败。
- [x] 执行器并发上限 2，取消覆盖等待/执行，超时和异常均回收进程组；读取和输出有限制。
- [x] 用假 CLI/协议夹具测试失败终止、取消、超时、输出超限、参数隔离和正文去重。

## Task 2: 配置与客户端迁移

**Files:** `desktop/src/lib/ai/*`、`providers/preference.tsx`、`lib/media-input.ts` 及对应测试。

- [x] 新配置 `version: 2`，保留任务和预算；旧 HTTP Key/地址不进入新配置，Agent 初始为空。
- [x] `AiClient.ask/stream` 改用契约命令，提供 `detectAgents(configs)`，取消使用 AbortSignal 与 requestId；支持 `stream` 可选 signal。
- [x] 保留文本预算工具与提示词行为；移除 HTTP 客户端及 DeepSeek API 预设。
- [x] 首页解析校验默认 Agent，所有错误保留输入；用 mock invoke 验证无 HTTP 回退。
- [x] 更新迁移/客户端/链接测试并运行最小 Vitest 范围。

## Task 3: 设置与浏览器 Mock

**Files:** `pages/settings/sections/ai.tsx`、新配置组件/测试、`mock-tauri/handlers/*`。

- [x] 四行 CLI 列表和重新检查，版本/能力检测状态与真实测试状态分离。
- [x] 默认选择、独立路径和模型、文件选择器、安装/登录指引、测试调用；异步测试用快照防过期。
- [x] 保留摘要/听写开关、提示词入口、上下文预算；删除 API Key/Base URL/账单入口。
- [x] Mock Tauri 检测/执行/取消和 Channel 事件，清除伪 HTTP AI 处理。
- [x] 测试未安装、检测非就绪、配置更改失效、默认选择与调用错误。

## Task 4: 集成、文档与验证

**Files:** `main.rs`、调用方、`README.md`、`HOMEPAGE.md`、`docs/{FEATURE_MAP,PRIVACY}.md`、`plans/cli-agent-integration/*`。

- [x] 注册原生状态、命令与退出取消；检查全部调用方和旧 HTTP 文案。
- [x] 更新隐私与使用说明，区别 CLI 本地运行和远端服务；新增 standalone uv 验证脚本和验收记录。
- [x] 运行 `pnpm test`、`pnpm exec tsc --noEmit`、`cargo test -p vibe agents`，按失败扩大到必要检查；构建桌面应用。
- [x] 已安装 CLI 做版本/能力检测；真实服务调用仅用固定非敏感文本并记录实际结果，未安装 Gemini 明确标注。
- [x] 审查 diff、格式和文件行数，记录验证边界，交付可审阅代码。
