# Sonatario 的 Qwen 本地识别

本 fork 的第一步是在 macOS 13.3 及以上的 Apple Silicon 上接入 [Qwen/Qwen3-ASR-1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)。使用原始官方 BF16 权重，完全在本机运行，不需要 API Key。

## 使用

1. 打开 `Sonatario.app`，进入「设置 > 本地模型」。
2. 已有权重时，在「使用已有 Qwen 模型」中点击「选择模型目录」，选择直接包含 `config.json` 和权重分片的目录。检查通过后点击「保存并使用」；完整校验与配置落盘成功后，切换为本地 Qwen，重启后仍保留。目录可位于默认模型文件夹之外，模型文件保留在原位置。
3. 尚未下载时，点击 Qwen3-ASR-1.7B 右侧「下载并使用」。约需 4.7 GB 磁盘空间；下载并校验完成后自动选择。若状态检查失败或超时，点击「重试检查」。
4. 导入音频或视频，开始转写。也可在模型下拉框切回已有 Whisper 模型。
5. 若文件损坏，可重新选择完整目录并保存，或使用 Qwen 行的「校验并修复」。取消下载后重试会复用已经完整校验的文件。

模型选择行的文件夹按钮用于打开模型目录；已有选中模型时打开该模型位置。铅笔按钮用于重命名已选模型，不是导入或配置入口，未选择模型时不显示。

App 名称为 `Sonatario`，为兼容已有安装继续使用标识符 `com.funkaikai.vibe-qwen` 及原有配置、模型位置。新安装的默认项目目录为 `Documents/Sonatario`；若新目录尚不存在但本机已有 `Documents/Vibe Qwen`，继续原位使用旧目录。两个目录都存在时优先新目录，不自动移动或重命名旧数据。自定义保存目录继续沿用，项目文件仍为 `transcript.vibe.json`。同时支持 `sonatario://` 和兼容旧版的 `vibe-qwen://` 协议；不会从上游渠道自动更新。已有官方 Vibe 不受替换。

## 当前范围

- 本地音频、视频以及 Sonatario 下载后的媒体文件转写，默认中文；可选自动语言识别。
- 原生引擎为 [antirez/qwen-asr](https://github.com/antirez/qwen-asr)，固定提交 `924694251d9e0f18e5d86bbd06aa3ab5f870002d`，使用 Accelerate / CPU，暂不使用 Apple GPU。
- 每段输入最多 20 秒，结果中的时间范围表示输入分段边界。字幕可以导出，但不是词级或句级精确对齐；分段边界附近的语音可能影响识别效果。
- 本地 Qwen 暂不支持翻译、说话人分离、Whisper 解码参数、精确时间戳、手机文件转录协议及 HTTP API。手机实时转录通过百炼独立提供，选择本地 Qwen 不影响入口；需部署自己的 HTTPS 手机网页，见[手机接力](handoff/README.md)。Whisper 仍使用原有后端。
- 交付的本地开发包使用 ad-hoc 签名，未进行 Developer ID 签名或公证，不作为公开分发安装包。

## 本地构建

前提：macOS Apple Silicon、Xcode Command Line Tools、Rust、Node.js、pnpm、uv，以及上游使用的 chore >= 1.6.0。

```sh
chore setup
cd desktop
pnpm install --frozen-lockfile
pnpm exec tauri build --bundles app --no-sign
cd ..
app=target/release/bundle/macos/Sonatario.app
for sidecar in ffmpeg qwen-asr vibe-server; do
  codesign --force --sign - --options runtime --entitlements desktop/src-tauri/entitlements.plist "$app/Contents/MacOS/$sidecar"
done
codesign --force --sign - --options runtime --entitlements desktop/src-tauri/entitlements.plist "$app"
codesign --verify --deep --strict "$app"
```

`chore setup` 会准备 FFmpeg、vibe-server、Qwen 原生引擎和固定版本的 yt-dlp。可用 `uv run scripts/prepare_macos_media.py --yt-dlp <binary>` 从本地文件准备 yt-dlp，脚本会校验固定的 SHA-256。App 内的 yt-dlp 保留上游签名。

首个 Beta 使用从对应源码构建的 FFmpeg 和 FFprobe。按对应源码归档中的说明构建后，将两个可执行文件以 `ffmpeg-aarch64-apple-darwin` 和 `ffprobe-aarch64-apple-darwin` 放入 `desktop/src-tauri/binaries/release-media/`，并将归档中的 `FFmpeg-LGPL-2.1.txt` 和 `LAME-COPYING.txt` 放入同一目录。构建时给 Tauri 传入 `--config src-tauri/tauri.beta.conf.json`。签名时对包内的 `ffprobe` 执行与 `ffmpeg` 相同的步骤。

安装包禁止包含任何模型权重，包括 Whisper、Qwen、VAD 和说话人分离模型。用户通过应用下载或选择本地模型，权重保存在应用包之外。

上游 `upgrade` 自动替换官方 App 的任务在本 fork 中已禁用。构建结果位于 `target/release/bundle/macos/Sonatario.app`。

## 权重版本

固定官方版本 `7278e1e70fe206f11671096ffdd38061171dd6e5`。文件清单、大小和 SHA256 位于 `desktop/src-tauri/resources/qwen3-asr-1.7b.json`，不接受其他 checkpoint 冒充此模型。加载前会完整检查所有文件。

网络较慢时可以用开发工具提前下载，再把完整的 `Qwen3-ASR-1.7B` 目录放入 Sonatario 当前使用的模型目录：

```sh
uv run scripts/download_qwen_model.py --output /path/to/models/Qwen3-ASR-1.7B
```

开发下载器也支持显式指定官方 ModelScope 同名模型源，最终仍必须匹配全部固定 SHA256：

```sh
uv run scripts/download_qwen_model.py \
  --output /path/to/models/Qwen3-ASR-1.7B \
  --base-url https://modelscope.cn/models/Qwen/Qwen3-ASR-1.7B/resolve/master \
  --no-proxy
```

## 验证

```sh
cd desktop
pnpm test
pnpm build
cd ..
cargo test -p vibe
uv run plans/qwen3-asr/qwen3-asr_001.py
```

工具测试说明位于 `plans/qwen3-asr/qwen3-asr_001.md`，真实权重推理结果位于 `plans/qwen3-asr/qwen3-asr_002.md`，桌面集成验收记录位于 `plans/qwen3-asr/qwen3-asr_003.md`。

已在 Apple Silicon Mac 上完成官方权重校验、中文 WAV / MP4 的真实推理及 App 内转写。这些短中文合成语音样例用于验证接入，不代表真实录音、方言或嘈杂环境的识别率，也不能据此断言优于 Whisper。
