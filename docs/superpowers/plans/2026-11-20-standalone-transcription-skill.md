# 独立转录 Skill 实施计划

**Goal:** 不依赖 Sonatario 安装，通过独立 yt-dlp、FFmpeg、百炼及私有 OSS 完成音视频转文字。

**Architecture:** Skill 指导宿主 Agent 理解请求与整理原文；Python 标准库脚本执行任务并保存恢复状态。媒体、云端访问及任务编排分离，目录整体可安装到 Codex。

**Tech Stack:** Python 3.11+（uv）、yt-dlp、FFmpeg、ffprobe、百炼 HTTP API、OSS V4 签名。

## Global Constraints

不读取应用密钥、不调用应用二进制、不重启 CLI Agent；配置与输出留在本机。首版仅文件和单个视频链接，不实现实时录音、合集和 MCP。

## Task 1: 媒体输入与转换

- [x] 创建 `skills/sonatario-transcribe/scripts/media.py`：`check_tools(config)`、`prepare(source, directory, config)`；URL 仅公网 HTTP(S)，代理显式配置；ffprobe 检查音轨和时长，FFmpeg 转单声道 16kHz MP3。
- [x] 验证 shell 注入输入作为参数传递、禁用 yt-dlp 全局配置/默认代理、无音轨错误和实际短音频转换。

## Task 2: 百炼与 OSS

- [x] 创建 `skills/sonatario-transcribe/scripts/cloud.py`：`Bailian(config)` 暴露 `upload(path,key)`、`submit(url,model,diarization)`、`query(task_id)`、`fetch(url)`、`delete(key)`；`upload` 返回仅在内存中使用的签名 URL。
- [x] 标准库实现 OSS V4，固定官方端点，API Key 仅发给百炼，不跟随重定向；网络错误不回显签名 URL 或凭据；mock 验证请求与结果解析。

## Task 3: 编排、Skill 与交付

- [x] 创建 `scripts/transcribe.py`：`init-config`、`doctor`、`run`、`status`、`resume`、`cleanup`。任务目录独占，提交前记状态，未知提交结果不自动重试；本地结果先落盘再清理临时对象。
- [x] 创建 `SKILL.md`、`agents/openai.yaml`、`references/configuration.md` 和 `references/proofreading.md`，明确外传/费用、输出及长文轻度整理规则。
- [x] mock 云端端到端验证、独立工具真实短音频验证、Skill 校验、隐私输出扫描；无真实收费调用与压测。
- [x] 将本次 Skill 安装到 `~/.codex/skills/sonatario-transcribe`，核对安装副本并打包独立分发文件。

## 验证记录

2026-11-20：`uv run --no-project python -B plans/standalone-transcription-skill/standalone-transcription-skill_001.py`，26 项通过，真实 FFmpeg 转换执行；测试拒绝网络连接并屏蔽个人凭据环境。

Skill Creator 的 `quick_validate.py` 通过；校验器使用临时 uv PyYAML 环境，执行脚本自身全部为 Python 标准库，不需要 PyYAML。OSS 签名复核项目已有官方 SDK 向量，另验证显式云代理不被 `no_proxy` 环境覆盖。远端真实 Key、模型开通、Bucket 权限与真实识别质量尚未验证。

交付：已安装 `~/.codex/skills/sonatario-transcribe`，9 个文件与仓库源文件逐字节一致；分发包 `target/skills/sonatario-transcribe.zip`（仅上述文件，排除缓存、配置和任务数据）。独立空配置已创建于 `~/.config/sonatario-transcribe/config.json`，权限 0600；未读取桌面应用凭据。安装副本 `--help` 与 Skill 校验通过，空配置 doctor 正确提示缺少百炼/OSS 配置。
