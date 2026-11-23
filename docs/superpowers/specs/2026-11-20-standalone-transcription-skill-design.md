# 独立音视频转文字 Skill：方案草案

状态：用户已于 2026-11-20 确认首版范围；独立 Skill 首版已实现并通过本地与模拟接口验证，真实云验证待配置；MCP 留作后续设计。

## 已确认目标

- 借鉴 Sonatario 的核心工作流，独立完成音视频转文字，不调用 Sonatario 应用、不依赖其安装目录或内置二进制。
- 首版使用阿里云百炼文件转录，预留本地识别引擎扩展。
- 无需界面、最近记录、标记、手机配对、内容平台转发等产品功能。
- MCP 连接 Sonatario 属于另一个可选入口，本次先明确边界，不默认纳入首版实现。

## 推荐首版

创建 `sonatario-transcribe`，由 SKILL.md、少量执行脚本和按需读取的校对规则组成。

输入支持本地音视频、单个视频链接或分享文案。调用 Skill 的宿主 Agent 理解请求、提取来源并决定是否需要整理；不再次启动 Codex CLI 或另一个 Agent 进行意图判断。

流程：理解来源与要求 → 检查依赖和配置 → 按需下载 → 提取音轨 → 上传私有 OSS → 提交百炼任务 → 查询结果 → 保存原始文稿 → 按需轻度整理 → 返回输出文件。

首版面向文件转录，不实现实时录音；合集展开、按集数筛选和大批量调度留到后续。普通链接不扩大成整套合集。

### 执行与配置

- 下载使用独立安装或显式指定的 yt-dlp，音轨处理使用 FFmpeg；不引用 Sonatario.app 包内工具。
- 百炼适配器优先使用 `qwen-audio-3.1-asr-flash-filetrans`。参数、区域和接口在实现时根据官方 HTTP API 核对，不能把其他模型参数原样套入。
- 默认对本地文件、网页视频提取的音轨使用私有 OSS 临时对象及签名地址。百炼接收的是可读取的媒体文件 URL，普通 B 站或 YouTube 页面不能直接作为音频 URL 提交。
- Skill 配置独立保存，API Key、OSS 凭据来自环境变量或本机私有配置；Skill 包、示例、任务输出和日志不包含密钥。不自动读取、复制 Sonatario 已保存的凭据。
- 媒体下载代理为显式可选配置，不硬编码本机端口；云端识别和 OSS 网络配置与媒体下载代理分别处理。
- 日志保存本地任务 ID、阶段和脱敏错误。提交后记录云端任务 ID；恢复只查询已有任务，提交结果不明时不自动重复提交收费任务。
- 临时对象只清理本次生成的对象，终态后清理；未完成或状态不明确时保留恢复信息，并设置过期清理保障。

### 结果

- `transcript.json`：识别返回的结构化结果，包括可用的时间戳、说话人标签。
- `transcript.txt`：未经大模型改写的原始转录正文。
- `reading.md`：需要整理时生成的阅读稿，保留观点、例子、数字、语气和顺序；只做轻度错字、标点、断句和语义分段。
- `task.json`：来源、引擎、模型、任务标识、状态及输出位置，不保存密钥或带签名的地址。

校对由加载 Skill 的宿主 Agent 完成，不增加另一套大模型认证。长文分块时带前后文，原始稿始终保留；说话人和时间戳仅在结果提供时使用，不编造。

## 备选方案

1. 纯提示词 Skill：由 Agent 临时组合终端/API 命令，制作快，但上传、任务恢复和脱敏容易每次实现不同。
2. Skill 加独立执行脚本（推荐）：Agent 理解与整理，脚本执行下载、上传、识别和结果落盘，便于复用和维护。
3. Skill 只调用 Sonatario MCP：可复用 App 设置和历史任务，但要求安装并运行 Sonatario，不满足本次独立运行目标。

## 后续 Sonatario MCP

Sonatario 作为 MCP Server 提供能力，Codex / Claude 等作为调用方。建议先使用本机 stdio 适配器连接应用后端，不公开网络端口；适配器自身不等于已有应用接口。

首批候选工具为 `create_transcription`、`get_transcription_status`、`get_transcript`、`cancel_transcription`；均为设计名称，尚未实现。创建操作返回本地任务 ID，长任务由后续查询获取进度和结果，避免一次调用长期阻塞。

MCP 模式的凭据继续由 Sonatario 后端使用，不返回给 Agent；历史文稿访问、文件范围和取消动作应有明确授权边界。取消本地等待不等于云端任务必然停止或退费，接口需表达真实状态。

独立 Skill 和 Sonatario MCP 可以分别使用；后续按实际重复部分抽取共同转录核心，再让应用、脚本和 MCP 适配器复用，不为首版先重构整个应用。

## 验证范围

首版实现后检查 Skill 元数据、脚本参数、音轨处理、结果落盘、恢复和脱敏；使用模拟 HTTP 验证云端协议。真实云转录以用户指定的测试媒体和已有上传/计费授权为边界，不默认发起压测或批量收费请求。

## 依据

- 当前源码：`desktop/src-tauri/src/cloud_asr/commands.rs`、`providers/aliyun.rs`、`storage/mod.rs`；现有编排仍使用 Tauri AppHandle。
- 当前内置规则：`desktop/src/lib/ai/skills/vibe-media-planner/SKILL.md` 只规划不执行；`transcript-proofread/SKILL.md` 可作为轻度整理规则来源，但需移除应用专用返回协议。
- 百炼文件转录：[官方使用指南](https://help.aliyun.com/en/model-studio/non-realtime-speech-recognition-user-guide)。
- MCP 传输与工具：[官方架构说明](https://modelcontextprotocol.io/docs/learn/architecture)。
