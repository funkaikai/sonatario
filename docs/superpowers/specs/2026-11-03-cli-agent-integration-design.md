# AI 接入迁移到本机 CLI Agent

日期：2026-11-03  
状态：用户于 2026-11-03 确认开始；实现与验证已完成，具体结果见验证记录。

## 1. 目标和范围

把 Vibe 的 AI 接入从直接请求模型 HTTP API 改为启动本机 CLI Agent。首批支持用户已确认的四种 CLI：Claude Code、Codex、Gemini CLI、OpenCode，并保留新增适配器的扩展位置。

用户提供的截图用于参考多 CLI 列表、检测状态和配置入口，不要求实现截图中的其他设置页。

本次迁移覆盖所有现有 AI 调用：

- 转写摘要，包括提示词预设、长文本分块汇总和自动摘要。
- 基于转写或摘要的问答，保留现有问答记录。
- 快捷键听写后的文本整理。
- 首页分享文案和媒体链接解析。
- 设置中的测试调用。

本地语音识别继续由现有 Qwen/Whisper 等 STT 链路负责。

本次为现有文本任务接入 CLI Agent。文件操作、命令执行、浏览器控制等新 Agent 产品功能不在本次范围；适配器需按文本任务限制工具，不能把输入文案或转写中的指令当成系统操作授权。

## 2. 方案选择

### 推荐：原生子进程和独立适配器

由 Tauri Rust 后端检测并启动本机 CLI，按各 CLI 的非交互协议解析结果，再通过现有前端 AI 客户端接口服务业务功能。

- 优点：复用用户已安装和配置的 CLI，不引入 Node 运行时、常驻中间服务或各家 SDK；适配器边界清楚。
- 代价：四家参数、事件和权限机制不同，需要分别验证 CLI 版本兼容性。

### 备选：统一 ACP 会话协议

参考 AionUi 的 ACP 接入，统一会话、消息和权限回调。

- 优点：适合后续完整 Agent 对话、工具展示和多轮会话。
- 代价：部分 CLI 需要桥接程序，增加进程、依赖与协议版本；当前任务主要是一次文本输入与结果输出。

### 备选：各家 Agent SDK

- 优点：部分生命周期和事件处理由 SDK 提供。
- 代价：引入额外运行时或桥接层，且不统一复用四种本机 CLI。此次不采用。

## 3. 设置页交互

AI 页以“你的 CLI Agent”列表为主要入口，每行包含名称、检测状态、是否为默认 Agent，以及配置和测试操作。

- 固定列出 Claude Code、Codex、Gemini CLI、OpenCode。
- 页面打开时检测安装，提供“重新检查”。检测仅运行有超时限制的版本/能力查询，不发送用户内容。
- 区分“未检测到”“已检测到，尚未测试”“测试通过”“测试失败”。命令存在不等于账号已登录或服务可用。
- 新配置和旧 HTTP 配置迁移默认选择 Codex，所有现有 AI 功能共用它；保留已保存的其他有效 CLI 选择和明确的空选择。不根据安装顺序选取，不在失败时自动切换到另一家。
- 配置面板支持自动检测路径，以及通过文件选择器指定 CLI 可执行文件；不提供任意 Shell 命令或自定义参数输入。
- 默认沿用 CLI 自身模型配置；可选模型覆盖值通过固定的 `--model` 参数传递，留空则不覆盖。四种 CLI 分别保存自己的路径和模型覆盖值。
- 安装和登录提供官方操作指引。账号登录由用户在对应 CLI 完成，App 不代管 API Key，也不自动安装或升级 CLI。
- “测试调用”发送固定的简短提示词，只在明确点击后执行。测试状态随 CLI、路径或模型更改而失效；重新检查安装不把未测试的 CLI 标为就绪。
- 摘要、自动摘要和听写整理的开关及提示词编辑继续提供。

移除现有平台 API Key、Base URL、DeepSeek API 预设和 API 账单入口。保留任务所需的上下文预算设置，并说明它是应用分块预算，不代表 CLI 实际上下文大小。

## 4. 模块与调用边界

### 前端

- `desktop/src/lib/ai/config.ts`：CLI 注册信息、选择、各 CLI 配置、任务提示词与配置迁移。
- `desktop/src/lib/ai/client.ts`：维持 `createClient()`、`ask()`、`stream()` 的业务接口，内部改用 Tauri 命令和 Channel。
- `desktop/src/lib/ai/` 中独立的文本预算模块：保留已有占位符替换、UTF-8 预算和分块行为。
- AI 设置组件：列表、配置面板、检测与测试结果。
- `media-input.ts`：删除 OpenAI 接口和 API Key 专用检查，改为校验默认 CLI 配置，并继续严格验证链接结果。
- 浏览器 mock 使用模拟 Tauri Agent 命令和事件，不能继续伪装成模型 HTTP 请求。

### 原生后端

新增 `desktop/src-tauri/src/agents/`，按职责划分：

- 类型和注册表：固定支持的 Agent ID、状态、请求、事件与错误码。
- 检测：解析可执行路径、版本和所需功能。
- 适配器：固定参数构建、文本任务权限配置、各家 JSON 事件解析。
- 进程执行器：stdin 写入、stdout/stderr 并行读取、大小限制、超时、取消和进程回收。
- Tauri 命令：检测、执行和取消，注册到现有 `main.rs`。

Rust 是执行边界：Agent ID 使用枚举；模型值、输入大小、超时与请求标识均在原生层验证；前端不传完整命令行或任意工作目录。后端只执行已识别的 CLI，手动指定路径必须指向可执行文件并通过对应 CLI 的能力检查。

## 5. 执行与结果协议

1. 请求提交时快照默认 Agent、路径、模型与任务参数。
2. 为请求创建独立、由应用管理的临时工作目录，避免自动加载 Vibe 源码目录的项目指令或文件。
3. 保留 CLI 自身的认证和服务商路由配置；对工具、扩展、MCP、hook 与项目指令施加每次运行的限制。不修改用户的全局 CLI 配置文件。
4. 通过进程参数数组启动固定命令；任务文本通过 stdin 传入，不能拼接进 Shell 命令或作为命令行参数中的大段正文。
5. 并行读取 stdout 和 stderr，解析结构化事件；只把助手正文交给摘要、问答和链接解析。状态、思考、工具和诊断输出不能混入正文。
6. 进程正常退出、协议未报告错误、得到非空最终正文后才保存结果。先前出现部分正文但最终失败时，不把部分内容保存为成功结果。
7. 原生执行器限制输入、单行、累计输出和时间；取消、超时、输出超限或应用退出时回收整个请求的子进程组。
8. 全局最多运行两个 Agent 请求，等待中的请求可以取消；CLI 不复用其他应用正在使用的会话或常驻服务。

`stream()` 表示随 CLI 可用事件增量更新；不能承诺四家都有逐 token 输出。CLI 只返回完整文本块时按块展示，不能通过人为拆字伪装模型流式响应。

### 各家适配基线

| CLI | 非交互入口 | 输出 | 约束重点 |
| --- | --- | --- | --- |
| Claude Code | `claude --safe-mode --print` | `stream-json`，启用 partial messages | 通过 `--tools ""` 等关闭工具；safe mode 保留认证和模型选择，不能替换成认证语义不同的 bare 模式 |
| Codex | `codex exec`，stdin 输入 | `--json` JSONL | 显式限制沙盒、审批和工具/扩展，保留 provider/model/auth；不使用忽略全部用户配置作为通用方案 |
| Gemini CLI | `gemini --prompt` 配合 stdin | `stream-json` | 运行级禁用工具、MCP、扩展和 hook；本机未安装，必须通过协议夹具验证并标注实机覆盖 |
| OpenCode | `opencode --standalone run --format json` | JSON 事件 | v2 使用独享服务，采用 v2 权限和策略结构；旧版需独立能力适配或明确拒绝 |

本机检测结果：Claude Code 2.1.312、Codex CLI 0.165.0、OpenCode v2.2.0；未检测到 Gemini CLI。使用同一适配器发送固定短文本时，Claude 与 Codex 返回 OK，OpenCode 返回 provider.free-limit。完整验证见 `plans/cli-agent-integration/cli-agent-integration_001.md`。

Codex 的只读沙盒本身不等于禁止读取文件或工具执行。各 CLI 的权限限制必须通过具体版本的官方配置和回归验证，不能只靠提示词。无法满足限制的版本显示不兼容并停止执行，不能退回自动授权或直接 HTTP 调用。

Codex 保留用户配置后使用定向功能覆盖；不能把 `mcp_servers={}` 当作清空保证，其配置层递归合并。实施时只解析所需配置标识、显式禁用已配置 MCP，验证工具构建与限制行为，不读取认证文件。该项作为 Codex 适配验收前置条件。源码核实后采用以下具体限制：禁用 Shell、外部工具及扩展，显式只读沙盒且拒绝提权审批。官方仍可能注册 `apply_patch`，其写操作由只读沙盒拒绝，不把该模式描述为移除全部工具；不为更改模型工具表而伪造模型能力。

OpenCode v2 的 `permissions` 使用规则数组，额外使用 `policies` 对 `tool.use` 的拒绝规则，防止用户 Agent 权限覆盖顶层默认限制。通过临时 `OPENCODE_CONFIG_CONTENT` 传递，不能更改用户配置；必须使用 `--standalone`，确保覆盖传给本次独享服务并能完整回收。

## 6. 配置迁移

- 为新的 AI 配置增加版本，沿用现有 `ai` 持久化入口。
- 已有摘要/听写的开关、提示词、预设与分块预算迁移到新结构，保留用户定制。
- 已有问答和摘要属于项目数据，不重新生成。
- 首次迁移默认 Agent 为 Codex，仍需要安装、登录并完成测试；不能把旧 `claude` HTTP 平台字段直接理解为已配置 Claude Code。
- 旧 API 地址、模型和 Key 不进入新 CLI 配置，不用于设置 CLI 环境变量，不复制到第三方 CLI 文件；旧配置仅在迁移读取时识别，不用于任何运行时调用。
- 从旧配置启动自动任务时，未选择 CLI 则提示配置并保留输入，不自行安装、登录、发请求或选择其他厂商。
- 正常配置迁移只改本项目的 AI 配置，不删除用户其他 CLI 配置或凭据。

## 7. 错误与任务行为

提供稳定错误类别：未选择、未安装、路径无效、版本不兼容、需要登录、权限受限、启动失败、调用失败、超时、取消、输出超限、协议错误、空结果。

- 登录、额度、模型等错误仅在 CLI 有明确证据时分类；其余保留为调用失败。
- 不直接展示或记录完整 stderr，避免输出认证信息、分享链接和转写正文；只提供必要的脱敏诊断。
- 首页链接解析继续要求有效 Agent 结果，校验 JSON、候选 URL 白名单、平台与原始顺序；失败不直接下载。
- 混合提交中，CLI 解析失败不阻止本地附件转写。
- 听写整理失败沿用原文回退，摘要和问答失败保留原记录并支持重试。
- 问答历史继续由 Vibe 管理；每次请求显式提供所需文本，不恢复 CLI 的其他会话。

## 8. 验证和交付

### 自动验证

- 配置：新安装、现行 HTTP 配置、旧版 `summarize.llm`、定制提示词及无效配置迁移。
- 进程与协议：使用可控假 CLI，验证 stdin、参数和模型值隔离、JSON 事件解析、退出失败、无输出、超时、取消、超限、stdout/stderr 并发和子进程回收。
- 四家协议分别使用官方事件格式夹具；OpenCode v2 不得沿用旧版权限结构或共享服务假设。
- 前端：列表状态、默认选择、路径配置、配置更改后的测试失效、任务开关与错误。
- 业务：摘要/问答/听写调用统一客户端，链接解析成功和失败路径、本地附件独立处理、取消后不产生下载或摘要结果。
- 运行相关 Vitest、TypeScript 检查、Rust 测试和构建；提供项目约定的 `plans/cli-agent-integration/cli-agent-integration_001.py` 与说明。

### 本机验证

先只做版本和能力检测；用户主动测试或明确授权联调时，用固定的非敏感短文本验证已安装 CLI。真实任务可能使用账号额度和网络，记录实际执行的 CLI、版本和结果。

未安装的 CLI 不自动安装。协议测试不能代替真实认证与服务连通性；Gemini 未实机验证时在交付中明确说明。

更新 README、首页使用说明、功能清单和隐私说明：应用通过本机 CLI 传递相应文本；CLI 可能访问其配置的远端模型服务，本机 CLI 不等于本地离线模型。CLI 的日志、历史和凭据存储由其自身机制管理，不能承诺全部不落盘。

## 9. 调研来源与采用范围

以下来源于 2026-11-03 直接读取官方 GitHub 源码或文档；仅借鉴架构与协议，不照搬自动授权设置。

- [Paperclip Claude adapter](https://github.com/paperclipai/paperclip/blob/2b14ec03a48f17606db53fd7fc0edc53bc930409/packages/adapters/claude-local/src/server/execute.ts)、[Codex 参数](https://github.com/paperclipai/paperclip/blob/2b14ec03a48f17606db53fd7fc0edc53bc930409/packages/adapters/codex-local/src/server/codex-args.ts)和[共享进程管理](https://github.com/paperclipai/paperclip/blob/2b14ec03a48f17606db53fd7fc0edc53bc930409/packages/adapter-utils/src/server-utils.ts)：独立本地 CLI adapter、进程生命周期、事件归一化；不照搬其业务任务系统和自动授权默认值。
- [AionUi 检测类型](https://github.com/iOfficeAI/AionUi/blob/main/packages/desktop/src/common/types/agent/detectedAgent.ts)：区分执行引擎检测与助手配置。
- [AionUi ACP 功能边界](https://github.com/iOfficeAI/AionUi/blob/main/docs/prds/conversations/acp/README.md)：会话、消息、权限和可靠性分层；作为后续完整 Agent 会话扩展参考。
- [Claude Code CLI 参数](https://code.claude.com/docs/en/cli-reference)：非交互输出、工具集合、MCP、会话和定制限制。
- [Codex 非交互模式](https://developers.openai.com/codex/noninteractive/)与[配置 schema](https://github.com/openai/codex/blob/main/codex-rs/core/config.schema.json)：exec、JSON 事件和运行配置。
- [Gemini 无界面模式](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md)、[实际参数定义](https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/config.ts)与[权限策略](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md)：stdin、事件和工具限制；文档参数表与源码可能存在更新差异，能力检查以目标版本为准。
- [OpenCode v2.2.0 非交互入口](https://github.com/anomalyco/opencode/blob/v2.2.0/packages/cli/src/run/run.ts)、[v2.2.0 配置 schema](https://github.com/anomalyco/opencode/blob/v2.2.0/packages/schema/src/config.ts)和[v2 权限说明](https://opencode.ai/v2/docs/permissions/)：stdin、JSON 事件、独享服务与新版权限。

实现已按原生执行器、前端配置/客户端、设置界面和集成验证分模块完成。
