# CLI Agent 集成验证

日期：2026-11-03。

## 可复现命令

在仓库根目录运行：

```sh
uv run plans/cli-agent-integration/cli-agent-integration_001.py --offline
```

默认执行相关前端测试、Rust Agent 测试、TypeScript 检查与 diff 检查。也可只选 `frontend`、`rust` 或 `checks`。脚本不运行真实模型、不安装 CLI、不读取认证文件；进程测试使用临时假 CLI。

完整前端回归与构建：

```sh
cd desktop
pnpm test
pnpm build
pnpm exec tauri build --bundles app
```

## 验证范围

- 四家 CLI 的检测、版本和能力区分，安装不等于测试调用成功。
- 新配置和旧 HTTP/旧 `summarize.llm` 配置迁移，保留任务提示词，默认选择 Codex，保留有效已选 CLI 或明确空选择，不复制 Key。
- 固定参数和 stdin、正文事件、最终成功/失败、空结果、输出限额、超时、取消与进程回收。
- 设置页默认选择、独立路径和模型配置、过期检测或测试结果丢弃。
- 摘要与问答只保存最终成功结果，卸载或移除任务时取消；删除历史问答后不复活旧记录。
- 长行和问答历史按 UTF-8 预算裁剪；分段汇总最多 5 轮，非收敛明确失败；提示词占位符只展开一次，正文和说话人中的占位符按普通文字保留。
- 听写提示词试用在配置、样例或提示词改变及卸载时取消并丢弃迟到结果。
- 首页链接严格解析、伪造 URL 拒绝、失败保留输入、本地附件独立处理。

## 实机边界

本机检测到 Claude Code 2.1.312、Codex CLI 0.165.0、OpenCode v2.2.0，未检测到 Gemini CLI。真实模型调用与假 CLI 测试分开记录；协议夹具不等于真实登录、额度、模型或网络已通过验证。

CLI 在本机启动，可能把输入发送到其配置的远端模型服务。Codex 采用只读沙盒并拒绝提权、禁用外部工具；官方可能仍注册受沙盒约束的内置工具，不宣称完全移除工具。

## 实际结果

- `pnpm test`：38 个测试文件、253 项测试通过。
- `pnpm exec tsc --noEmit`：通过。
- `cargo test -p vibe agents --offline`：14 项通过，2 项实机主动验证入口默认忽略。
- standalone `uv` 验证脚本：前端、Rust、TypeScript 和 diff 检查通过；脚本包含新增提示词试用测试。
- `pnpm build`、`pnpm exec tauri build --bundles app`：通过，产物 `target/release/bundle/macos/Vibe Qwen.app`。
- 浏览器演示：确认四家列表、Codex 配置表单与模拟测试成功状态；浏览器 Mock 不代表原生检测或真实模型调用。开发过程中 Paraglide 重新生成及热更新会使预览重载，刷新后复验。
- `git diff --check` 和新增原生模块格式检查：通过。

真实服务仅发送 `Reply with the single word OK.`，没有发送转写内容或个人文件，没有切换服务商、模型或修改认证配置：

| CLI | 本机版本 | 同一受限适配器的结果 |
| --- | --- | --- |
| Claude Code | 2.1.312 | 成功返回 OK，约 1.11 秒 |
| Codex | 0.165.0 | 成功返回 OK，约 32.09 秒 |
| OpenCode | 2.2.0 | 服务返回 `provider.free-limit`；界面归类为调用失败，提示检查额度等配置，不保存失败结果 |
| Gemini CLI | 未安装 | 只完成协议与管理配置边界测试，未完成实机调用 |

Codex 当前适配 0.165.x，OpenCode 适配 2.x；其他版本需重新核对能力。Gemini 如果检测到已有系统管理设置或策略，会明确标为不兼容，避免临时覆盖削弱现有管理限制。

仓库迁移位置后，原有 Tauri build 缓存曾引用旧目录，导致首次 Rust/打包失败；仅清理对应 debug/release 插件构建缓存后重建通过，未更改依赖。前端仍有原有的大 chunk 提示，不影响构建。此为本机开发包，未安装到 Applications、发布或公证。

## 2026-11-03：首页普通提问修正

无 HTTP/HTTPS 链接的文字改为直接 CLI 对话，首问保留原文，追问只传同一 Agent 最近的成功上下文；不再进入媒体链接 JSON 解析。纯提问不要求 STT 模型。带链接的输入仍严格解析后转写；混合附件不把文件路径或内容作为对话输入。

对话只在当前会话保留，支持取消和失败重试。最终结果为准，失败或取消不保存部分回复。新增 hook、组件、composer 分流及结果页展示回归测试。此轮未扩大原生 CLI 权限，也未重新调用真实远端模型。

本次修正验证：`pnpm test` 40 个文件、285 项通过；集成脚本 12 个前端文件、154 项及 Rust 14 项通过，TypeScript、diff 检查通过。首页浏览器预览确认“你是谁？”可作为无语音模型的普通提问发送；完整回复链路通过 Channel Mock/对话 hook/组件测试，未把浏览器模拟当作真实模型验收。macOS App 已重新打包，包含本次修正。

## 2026-11-04：专用 Codex 安装与默认值

用户要求当前 Vibe 使用独立 Codex 程序、登录和配置。`uv run scripts/install_vibe_codex.py` 将固定 `0.165.0` 平台包按预期 SHA512 校验后安装到应用数据目录，生成专用启动器；不依赖全局 Codex、npm 或 Node 来运行。配置和文件凭据保存在专用 `CODEX_HOME`，不复制全局账号、模型或 MCP 配置，不修改系统管理策略。当前应用已绑定专用启动器，并设 Codex 为默认。

独立配置实测：`--version` 为 `codex-cli 0.165.0`；`exec --help` 包含当前适配所需参数；`mcp list --json` 为 `[]`；`login status` 为 `Not logged in`，不存在专用 `auth.json`，没有发起真实模型请求。专用 home 权限 0700、初始配置权限 0600。旧进程出现 `Too many open files`，导致设置和 CLI 检测失败；退出旧进程后原子写入绑定，启动新构建，实机界面确认 Codex 为默认、专用绝对路径及 `codex-cli 0.165.0` 均生效，磁盘配置复核通过。此次没有定位旧进程的句柄耗尽根因。

`uv run plans/cli-agent-integration/private-codex_001.py` 离线验证专用 CODEX_HOME、外部账号/路由变量清除、空格参数透传、代理保留、错误完整性和归档链接/越界路径拒绝；通过。前端 49 文件、372 项通过，含新默认值、用户空选择保留及专用登录命令；TypeScript 和差异检查通过。macOS App 构建及本地签名验证通过，未替换 Applications 中的安装包。真实调用需用户重新登录后验证，不能把已安装或已检测到视为已授权。

## 2026-11-03：Enter 发送

首页输入框支持 Enter 直接提交、Shift+Enter 换行，保留输入法组合输入与 keyCode 229 保护；自动重复 keydown 不重复发送。按钮悬浮说明和使用文档同步更新。相关首页组件测试 13 项、TypeScript、格式和 diff 检查通过。
