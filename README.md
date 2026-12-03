<img src="desktop/public/sonatario-icon.png" alt="Sonatario 图标" width="72" height="72" />

# Sonatario

**免费本地语音转文字，内置 DeepSeek Harness 校对与整理原文。**

Sonatario 是一款 macOS 音视频转录应用：用本地 STT（语音转文字）模型生成原文，再借助内置 Agent 将原文整理成便于阅读的文稿。

[开始使用](#开始使用) · [Beta 说明](docs/releases/3.2.2-beta.1.md) · [功能全景](docs/FEATURE_MAP.md) · [帮助与反馈](docs/FEEDBACK.md)

## 两项核心能力

### 本地 STT，免费转录

支持 **Qwen3-ASR、Whisper 等本地模型**，直接在 Mac 上完成语音识别。**无需语音识别 API Key，不按转录时长或次数收费**；下载或选择模型后，本地文件可离线转录，识别过程不上传音频。

### 内置 DeepSeek Harness，Agent 校对整理

**安装包已自带 DeepSeek Harness（DSH），无需另装 Agent CLI。** 配置自己的 DeepSeek API Key 后，新转录会自动交给 Agent：修正明确错字、补充标点、调整断句和分段，在保留原意的基础上生成阅读稿。**原始转录独立保留**，可随时播放核对。

本地 STT 免费；Agent 整理需使用自己的模型服务，可能产生 API 调用费用。校对基于转录文字，不会回听音频；未配置 Agent 时，仍可正常转录与导出原文。

## 更多能力

| 特性                    | 可以这样用                                                                                                   |
| :---------------------- | :----------------------------------------------------------------------------------------------------------- |
| **📥 收件箱**           | 随手写下一句话，或录下一段声音。先保存，再整理成笔记。                                                       |
| **📚 笔记库与行动**     | 集中管理个人记录和音视频笔记，编辑 Markdown、添加标签、搜索正文；从笔记创建待办，完成后勾选，随时返回来源。  |
| **🖼️ 图文笔记**         | 为课程、演示和录屏提取关键画面，与对应时间的讲解一起阅读，导出带图 HTML 或 Markdown。                        |
| **📝 人工字幕优先**     | B 站、YouTube 优先采用通过检查的人工原语言字幕，跳过语音识别；没有合适字幕时自动转录。                       |
| **🎯 一句话选分集**     | 输入“转录这个合集的前八集，第三集不要”，AI 助手按 B 站真实目录筛选分集，再批量转录。                         |
| **🔖 收藏导入**         | 连接本人账号、读取收藏清单，勾选可转录的视频入队，文稿按收藏夹归组。支持 B 站、YouTube；抖音当前仅读取清单。 |
| **💬 与文稿对话**       | 围绕当前文稿提问、总结重点，把有价值的回答收录进笔记；阅读稿支持彩色标记与加粗。                             |
| **🧭 看得见的处理进度** | 在流程栏查看解析、下载、转录和校对状态，跟踪批量任务，取消任务或重试失败项。                                 |

支持本地音视频、文件夹、分享链接、麦克风或系统声音输入。自然语言选集和问答需配置 AI 助手；也可按需接入百炼、豆包、腾讯云、讯飞等云端识别服务。

转录文稿支持 TXT、Markdown、SRT、VTT、HTML、JSON、CSV、DOCX、PDF 导出，以及批量和自动导出。字幕导出使用原始转录；图文导出支持 HTML 和 Markdown + 图片。

## 开始使用

1. **准备本地模型**：在「设置 → 本地模型」下载 Qwen3-ASR、Whisper 等模型，或选择已有模型，即可开始免费本地转录。
2. **启用 Agent 整理（可选）**：在「设置 → AI 助手」填写 DeepSeek API Key，点击「保存并启用 DSH」。也可配置 Claude Code、Codex、Gemini CLI 或 OpenCode。
3. **开始转录**：拖入文件、粘贴视频链接，或点击「录音转录」。完成后查看原文；已启用 Agent 时自动生成阅读稿，再核对、编辑或导出。需要视频画面时，可在提交前勾选「生成图文笔记」。

只想记个想法，可以直接打开「收件箱」，无需先创建转录任务。

## 当前 Beta

- **系统**：3.2.2 Beta 1 面向 Apple 芯片 Mac，要求 macOS 13.3+；临时签名，尚未 Apple 公证，不提供自动更新。[目前个人精力有限,只能支持 macOS 版本]
- **模型与数据**：安装包不含模型权重，需另行下载或选择。本地识别在模型准备好后可离线运行；云转录会上传音轨，AI 助手可能将文稿发送到远端服务。
- **视频来源**：下载和收藏读取受账号权限、网络与平台限制影响。抖音链接转录暂停，可导入已保存的本地视频。合集选集目前覆盖 B 站分 P、UP 主合集和系列，每批最多 20 条。
- **时间对应**：字幕检查不等于与音频逐字核对；图文按时间对应截图与讲解。Qwen 当前使用 CPU，时间戳较粗，暂不支持精细对齐和说话人分离。

## 按需查阅

| 想了解什么         | 文档                                                                                                                     |
| :----------------- | :----------------------------------------------------------------------------------------------------------------------- |
| 链接输入与 AI 配置 | [首页使用说明](HOMEPAGE.md) · [自然语言选集](docs/MEDIA_PLANNING_SKILL.md)                                               |
| 图片、收藏与阅读   | [图文笔记](docs/ILLUSTRATED_NOTES.md) · [个人收藏](docs/PERSONAL_FAVORITES.md) · [阅读标记](docs/reading-annotations.md) |
| 识别引擎           | [Qwen 模型](QWEN.md) · [云转录](docs/CLOUD_TRANSCRIPTION.md)                                                             |
| 数据与兼容性       | [隐私说明](docs/PRIVACY.md) · [旧项目兼容](QWEN.md) · [平台验收记录](plans/homepage-media-input/platform-validation.md)  |

<details>
<summary>本地开发</summary>

桌面端使用 **Tauri + React + Rust**。macOS 构建需 Apple Silicon、Xcode Command Line Tools、Rust、Node.js、pnpm、uv 和 `chore >= 1.6.0`。

```sh
chore setup
cd desktop
pnpm install --frozen-lockfile
pnpm exec tauri build --bundles app
```

产物：`target/release/bundle/macos/Sonatario.app`。引擎准备与本地签名见 [Qwen 构建说明](QWEN.md)。在根目录运行 `chore list` 查看开发任务。

</details>

## 开源与致谢

基于 Vibe 开源项目迭代，感谢原作者 thewh1teagle 及贡献者，以及 Qwen、qwen-asr、Whisper、Tauri、React、FFmpeg 等项目。

代码采用 [MIT 许可证](LICENSE)，保留原项目版权声明。第三方组件与模型遵循各自许可证。
