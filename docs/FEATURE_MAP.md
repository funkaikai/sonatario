# Sonatario 功能全景

梳理日期：2026-11-06，品牌更新：2026-11-19。范围为当前 Sonatario（基于 Vibe 的 fork）的源码、界面入口及配套工程，不包含仓库外的早期 Electron 原型。当前桌面应用实际采用 **Tauri + React + Rust**。

图中“存在功能”表示源码中存在实现或入口，不代表所有平台、引擎和外部服务都已完成实机验收。首页、Qwen 等本次迭代与上游保留能力同时列出；实际验证范围见下方限制说明。

当前功能以本文和 [Mermaid 源文件](features.mmd)为准。此前导出的 [SVG](features.svg)、[PNG](features.png)、[PDF](features.pdf)属于 2026-10-28 快照，AI 接入部分已由本次 CLI 集成替代。

当前应用名称为 Sonatario，构建产物为 `Sonatario.app`。新安装的项目目录默认 `Documents/Sonatario`；若新目录尚不存在但已有 `Documents/Vibe Qwen`，继续原位使用旧目录。两个目录都存在时优先新目录，自定义目录以设置为准，不自动移动旧数据。为兼容旧版，应用标识符、配置与模型位置、`transcript.vibe.json` 项目格式及 `vibe-qwen://` 深链接保留；同时支持 `sonatario://`。图中的旧导出快照仍可能显示历史品牌。

## 功能与源码索引

| 功能分支             | 主要内容                                                                                                                                     | 源码入口                                                                                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 首页与输入           | 中文输入框、分享文案、多链接、本地文件及文件夹、拖放、附件暂存、模型选择、快捷提交                                                           | [首页](../desktop/src/pages/main/page.tsx)、[输入组件](../desktop/src/pages/main/components/idle-hero.tsx)、[提交编排](../desktop/src/pages/main/hooks/use-media-composer.ts)                                                                                        |
| 链接解析与下载       | 本地链接校验或可选 CLI 解析、平台分类、结果校验、yt-dlp 下载、FFmpeg 校验、取消及清理                                                                   | [前端解析](../desktop/src/lib/media-input.ts)、[原生解析](../desktop/src-tauri/src/cmd/media_input.rs)、[下载器](../desktop/src-tauri/src/cmd/media_download.rs)                                                                                                     |
| 人工字幕优先 | B 站及 YouTube 新链接默认检查人工原语言字幕；通过完整性检查后跳过语音识别，自动、翻译、未知或残缺字幕回退 ASR；保留音频、来源标记和“重新转录”入口 | [字幕读取与检查](../desktop/src-tauri/src/cmd/media_subtitles.rs)、[字幕策略](../desktop/src/pages/settings/sections/subtitles.tsx)、[来源展示](../desktop/src/pages/main/components/transcript-info.tsx) |
| 图文笔记 | 从已转录视频提取变化的稳定画面，按时间对应原始讲解；支持补取网络视频、取消重试、本机保存、图片放大、搜索及 HTML／Markdown 带图导出 | [使用说明](ILLUSTRATED_NOTES.md)、[抽帧与附件](../desktop/src-tauri/src/cmd/illustrated_note.rs)、[图文阅读](../desktop/src/pages/main/components/illustrated-note-view.tsx) |
| 合集导入与归组 | B 站 UP 主合集／系列先读取清单，勾选后逐条下载并入队；最近记录自动按合集标题归组、按原顺序展示，支持折叠、搜索、分批合并及本地保存。已保存的转录可手动移入已有分组或移出分组，保留原始媒体来源。每次最多选择 20 条，清单最多预览 200 条 | [合集解析](../desktop/src-tauri/src/cmd/media_collection.rs)、[选择弹窗](../desktop/src/pages/main/components/media-collection-dialog.tsx)、[分组](../desktop/src/pages/main/lib/recent-collections.ts)、[移动分组](../desktop/src/pages/main/components/move-transcript-dialog.tsx) |
| 本地语音模型         | Qwen3-ASR-1.7B、Whisper、Parakeet、Nemotron；下载、校验修复、导入、切换、自定义显示名称和任务期间锁定                                        | [Qwen 引擎](../desktop/src-tauri/src/qwen)、[Qwen 管理](../desktop/src/pages/settings/sections/qwen-model.tsx)、[模型管理](../desktop/src/pages/settings/sections/models.tsx)、[模型锁](../desktop/src/lib/model-lock.ts)                                            |
| 转写与任务队列       | 独立任务视图、实时片段、单项及整批进度、任务状态、单项/全部取消确认、保留失败输入重试、GPU 失败回退及自动保存                                                   | [任务队列](../desktop/src/pages/main/hooks/use-transcribe-queue.ts)、[会话](../desktop/src/pages/main/session.tsx)、[转写分流](../desktop/src-tauri/src/cmd/transcribe.rs)                                                                                           |
| 处理流程图 | 首页右侧 React Flow 只读流程栏，按实际任务展示解析、下载、转录、校对及可选摘要；跟随选中项目，支持失败/取消、当前阶段定位和窄窗口展开 | [状态派生](../desktop/src/pages/main/lib/process-flow.ts)、[流程画布](../desktop/src/pages/main/components/process-flow-panel.tsx)、[布局](../desktop/src/pages/main/components/process-workspace.tsx) |
| 结果阅读、编辑与播放 | 段落编辑、搜索、时间戳、说话人、阅读方向、播放跟随、跳转、倍速、保存媒体及 Finder 定位                                                       | [结果](../desktop/src/pages/main/components/transcript-view.tsx)、[工具栏](../desktop/src/pages/main/components/transcript-toolbar.tsx)、[播放器](../desktop/src/pages/main/components/player-bar.tsx)                                                               |
| 转录校对与阅读稿 | 配置默认 CLI 后新转录自动轻度校对、断句和分段；未配置时跳过整理直接展示原文，原文独立保留，历史手动生成，阅读稿可搜索、复制和文档导出 | [内置规则](../desktop/src/lib/ai/skills/transcript-proofread/SKILL.md)、[校对](../desktop/src/lib/ai/reading-draft.ts)、[生命周期](../desktop/src/pages/main/hooks/use-proofreading.ts) |
| 项目历史与导出       | 最近记录、搜索、重命名、删除、媒体副本、旧记录兼容；九种格式、主题预览、批量及自动导出                                                       | [项目存储](../desktop/src/lib/transcripts-store.ts)、[历史侧栏](../desktop/src/pages/main/components/recents-sidebar.tsx)、[导出对话框](../desktop/src/pages/main/components/transcript-export-dialog.tsx)、[自动导出](../desktop/src/lib/auto-export.ts)            |
| AI 摘要与问答        | Claude Code、Codex、Gemini CLI、OpenCode；安装检测、默认选择、测试调用、摘要预设、分块汇总、增量或按块答案、转写问答和持久化                                              | [CLI 设置](../desktop/src/pages/settings/sections/ai.tsx)、[客户端](../desktop/src/lib/ai/client.ts)、[原生适配器](../desktop/src-tauri/src/agents)、[摘要与问答](../desktop/src/pages/main/hooks/use-summaries.ts)                          |
| 录音、听写与会议     | 保留麦克风和系统声音录制、快捷键听写、复制或模拟键入、可选 AI 整理、会议检测提醒及权限检查                                                   | [录音设置](../desktop/src/pages/settings/sections/recording.tsx)、[听写](../desktop/src/providers/hotkey.tsx)、[原生录音](../desktop/src-tauri/src/cmd/audio.rs)、[会议提醒](../desktop/src/windows/meeting-prompt-window.tsx)                                       |
| 手机接力             | 自有 HTTPS 网页配置、扫码配对及设备撤销；手机边录边显示百炼实时文字，桌面保存录音与定稿；旧版文件协议兼容 | [桌面设置](../desktop/src/pages/settings/sections/phone.tsx)、[桌面协议](../desktop/src-tauri/src/handoff)、[手机网页](../handoff/pwa) |
| API、CLI 与系统集成  | 高级设置中的“开发者接口”：HTTP 音频接口、Swagger、流式转录、独立 CLI、Codex/Claude Code Skill；托盘、单实例、深链接、文件打开和窗口状态 | [API 设置](../desktop/src/pages/settings/sections/api.tsx)、[服务端](../server/crates/vibe-server/src/server)、[CLI](../server/crates/vibe-server/src/cli.rs)、[桌面启动](../desktop/src-tauri/src/main.rs) |
| 网络代理 | 本机保存媒体下载用 HTTP / SOCKS5 代理 IP 和端口；启用后各平台媒体下载与短链解析使用代理，未配置或关闭时显式直连 | [代理设置](../desktop/src/pages/settings/sections/network-proxy.tsx)、[原生配置](../desktop/src-tauri/src/cmd/media_proxy.rs)、[下载](../desktop/src-tauri/src/cmd/media_download.rs) |
| 设置与维护           | 十一个设置分类、语言与主题、项目目录、隐私、自动导出、识别调优、下载器更新、日志、配置迁移和重置；当前项目主页、使用说明、功能总览及问题反馈 | [设置中心](../desktop/src/pages/settings/page.tsx)、[帮助入口](../desktop/src/pages/settings/sections/general.tsx)、[产品导航](../desktop/src/lib/config.ts)、[偏好配置](../desktop/src/providers/preference.tsx)、[初始化与清理](../desktop/src-tauri/src/setup.rs) |
| 配套工程与边界       | 桌面端、Rust 引擎服务、手机 PWA 和网络桥、官网源码、构建脚本、测试及本地交付限制                                                             | [当前构建说明](../QWEN.md)、[server](../server)、[handoff](../handoff)、[website](../website)、[scripts](../scripts)                                                                                                                                                 |

九种导出格式为 TXT、Markdown、SRT、VTT、HTML、JSON、CSV、DOCX 和 PDF；文本类格式也支持直接复制内容。首页“录音转录”、快捷键、设置及会议提醒提供录音入口，支持选择麦克风和系统声音。

## 当前限制与验收范围

- **云端文件转录**：百炼、豆包、腾讯、讯飞整文件提交，完成后出全文，保留可选 Agent CLI 校对；在“云端识别引擎”配置个人云账号，在“音频对象存储”配置私有 OSS/TOS。四家配置页均可选择短音频手动“测试转录”，使用保存的配置验证实际文件链路，结果临时展示，不写项目、不执行 CLI。测试按厂商规则计费。具备取消、有限查询重试和已有任务恢复，不自动重提。协议、签名、模拟与队列测试已覆盖，真实服务仍需用户配置凭据后联调。见[使用说明](CLOUD_TRANSCRIPTION.md)、[原生实现](../desktop/src-tauri/src/cloud_asr)、[设置入口](../desktop/src/pages/settings/sections/cloud-asr.tsx)。
- **百炼实时转录**：复用百炼凭据、独立固定实时模型、无需 OSS；麦克风和系统声音可单选或混合。临时文字与定稿分开，结束时排空尾帧并保存音频和确认文字，继续 CLI 校对，不重复文件提交。网络失败保留本地录音。自动验证采用本地协议服务器与模拟音频，真实设备和收费服务需另行验收。见[原生会话](../desktop/src-tauri/src/cloud_asr/live.rs)、[实时状态](../desktop/src/pages/main/hooks/use-realtime-asr.ts)。
- **手机实时转录**：手机采集麦克风，通过电脑调用百炼实时模型；选择本地 Qwen 不影响此入口。自有 HTTPS 网页部署地址仍待确定，已完成本地模拟、WASM 和网页构建，尚未真机及收费服务联调。见[手机接力说明](../handoff/README.md)。
- **Qwen**：当前提供 macOS Apple Silicon 本地 CPU 推理，使用 Accelerate；按约 20 秒分块输出，时间戳为粗范围。尚无精细对齐、翻译和说话人分离；本地引擎未接入手机文件协议、HTTP API 和独立 CLI。手机实时识别独立走百炼。Whisper 等引擎的选项按自身能力启用，不能视为 Qwen 同时支持。全局听写走统一模型分流，代码路径可达，本轮未实测。
- **转录意图与 CLI Agent**：未配置 CLI 时在本机提取并校验媒体链接，所选文件直接转录，无来源时显示固定引导；已配置时首页文本交给所选 CLI Agent Harness 判断转录意图，仅接受固定分类并显示产品引导；无需单独的百炼决策 API，纯文件和录音直接转录。通用首页问答已取消，其余文本任务继续使用 CLI；配置 CLI 后的链接须取得有效解析结果，版本不兼容或调用失败时保留输入，不静默切换。基础链接与本地文件转录均不依赖 CLI。认证、服务商和默认模型由各 CLI 管理；CLI 可能使用远端模型。链接解析传递输入文案，摘要和问答传递相应转写内容，自动摘要和听写整理默认关闭。检测安装不等于请求成功，实际覆盖见[CLI 验证记录](../plans/cli-agent-integration/cli-agent-integration_001.md)。
- **视频平台**：YouTube 和音视频直链完成实际下载及音轨校验，直链另完成 Qwen 转写与项目保存；微博只验证到媒体信息。B 站已加入分类重试和可选会话 Cookie 导入，登录下载仍需实测；小红书未发现可用格式、抖音要求 Cookie，不能宣称已全面支持。具体证据见[平台验收记录](../plans/homepage-media-input/platform-validation.md)和[下载恢复验证](../plans/media-download-recovery/media-download-recovery_001.md)。
- **产品帮助与数据说明**：App 的项目主页、模型帮助、功能总览、隐私和反馈入口使用当前仓库文档。设置及错误弹窗中的反馈将诊断复制到剪贴板，再打开[问题反馈说明](FEEDBACK.md)，不会通过反馈 URL 发送日志；原生崩溃入口只打开反馈说明，诊断保留在本地日志。当前尚未开通自己的官网、社群或 Issues。详情见[隐私说明](PRIVACY.md)。
- **上游保留能力**：桌面默认中文，但仍保留多语言设置；手机旧版兼容页面仍含英文。手机接力须在设置中配置自有网页地址，或显式设置 `VIBE_PWA_ORIGIN`；当前未部署自有手机网页，默认不生成二维码、不启动接力，已有配对数据保留。它并非项目云同步。当前 fork 自动更新地址为空。分析统计是否实际发送还取决于用户开关和构建时 Aptabase 配置。
- **本地交付**：当前为本地开发签名，尚未公证；重签名后 macOS 可能重新请求 Documents 权限。最近验收停留在系统授权弹窗，原有三条项目记录仍保留，不能把权限未完成误写为数据丢失。见[本地交付验收记录](../plans/homepage-media-input/homepage-media-input_002.md)。

实现和使用说明：[首页输入](../HOMEPAGE.md)、[Qwen 模型](../QWEN.md)。

## 更新导图

修改 `docs/features.mmd` 后，在仓库根目录执行以下命令重新生成。Mermaid CLI 仅作为临时文档工具运行，不加入应用依赖；需要可用的 Chromium，已有 Chrome 时可通过 `PUPPETEER_EXECUTABLE_PATH` 指定路径。

```sh
pnpm dlx @mermaid-js/mermaid-cli@11.12.0 -i docs/features.mmd -o docs/features.svg -b white
pnpm dlx @mermaid-js/mermaid-cli@11.12.0 -i docs/features.mmd -o docs/features.png -w 2800 -H 1400 -b white
pnpm dlx @mermaid-js/mermaid-cli@11.12.0 -i docs/features.mmd -o docs/features.pdf -f -b white
```
