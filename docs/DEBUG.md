# Sonatario 故障排查

当前 Beta 面向 Apple 芯片 Mac，要求 macOS 13.3 或更新版本。先记录应用版本、识别引擎和失败阶段，再按下面步骤排查。

## 先缩小问题范围

1. 使用可公开分享的短音视频重试，例如仓库中的 [single.wav](../server/fixtures/single.wav)。区分媒体下载失败与语音识别失败。
2. 本地识别需先在「设置 → 本地模型」下载或选择可用模型；安装包不内置模型权重。Qwen 的目录选择、校验和修复见 [Qwen 使用说明](../QWEN.md)。
3. 云转录、链接下载和 Agent 校对分别需要对应服务可用。记录失败环节和提示，避免把网络或凭据错误当作本地模型问题。
4. 应用能打开时，在「设置 → 通用 → 问题反馈」复制诊断信息。该操作只复制到剪贴板并打开帮助文档，不会自动提交日志。

## 从终端启动 macOS 应用

先正常退出正在运行的 Sonatario，再执行：

```sh
RUST_LOG=vibe=debug,whisper_rs=debug RUST_BACKTRACE=1 /Applications/Sonatario.app/Contents/MacOS/Sonatario
```

若应用安装在其他位置，请替换应用路径。本地构建的可执行文件位于 `target/release/bundle/macos/Sonatario.app/Contents/MacOS/Sonatario`。`vibe` 是保留的 Rust crate 日志过滤名，不是应用名称。

涉及麦克风、系统声音或文件访问时，在 macOS「系统设置 → 隐私与安全性」检查对应授权。不要通过删除系统权限数据库或关闭系统安全功能排查。

## 查找日志

优先使用「设置 → 高级」中的日志复制或日志位置入口。无法打开应用时，可在应用配置目录查找 `log_YYYY-MM-DD.txt`；日志日期按北京时间（UTC+08:00）记录。

| 系统                | 默认配置与日志目录                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------- |
| macOS               | `~/Library/Application Support/com.funkaikai.vibe-qwen/`                                     |
| Windows（自行构建） | `%APPDATA%\com.funkaikai.vibe-qwen\`                                                         |
| Linux（自行构建）   | `$XDG_CONFIG_HOME/com.funkaikai.vibe-qwen/`，未设置时为 `~/.config/com.funkaikai.vibe-qwen/` |

这些目录来自应用标识符 `com.funkaikai.vibe-qwen`，为兼容已有配置而保留。请勿改名或清空目录作为通用修复手段；其中可能包含模型配置和服务凭据。项目保存目录与日志目录不同，可在转录设置中查看。

## 整理运行环境与反馈

macOS 版本和芯片架构可在「关于本机」查看，或执行：

```sh
sw_vers
uname -m
```

反馈时附上复现步骤、预期结果、实际错误和相关日志片段，按 [Sonatario 帮助与反馈](FEEDBACK.md)中的当前渠道提交。分享前移除 API Key、登录凭据、签名链接、个人路径及敏感转写内容；不需要提供完整配置目录或私人音视频。
