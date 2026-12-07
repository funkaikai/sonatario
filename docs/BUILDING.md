# 构建 Sonatario

当前桌面 Beta 的交付范围是 **macOS 13.3+、Apple Silicon**。仓库保留 Windows、Linux 和其他引擎的构建配置，不能据此视为这些目标已经完成 Sonatario 产品验收。

## 开发环境

需要 Xcode Command Line Tools、Rust、Node.js、[pnpm](https://pnpm.io/)、[uv](https://docs.astral.sh/uv/) 和 [chore >= 1.6.0](https://getchore.github.io/chore/)。JavaScript 依赖只使用 pnpm，Python 脚本使用 `uv run`。

在仓库根目录运行 `chore list` 查看任务；子目录任务由根 `chorefile` 引用的 `.chore` 文件提供。

## 启动与构建

首次准备依赖：

```sh
chore setup
pnpm --dir desktop install --frozen-lockfile
```

`chore setup` 准备平台所需的运行组件。构建脚本按目标架构下载固定版本的抖音官方 CLI 归档，核对 SHA-256，提取可执行文件并按原始字节嵌入桌面应用。已有官方归档时，可运行 `uv run scripts/prepare_douyin_cli.py --target <target-triple> --archive <官方发行包>` 离线准备该组件。在 macOS 上还会准备固定版本的媒体下载工具、DeepSeek Harness 和本地 Qwen 引擎。目前 `vibe-server` 的预编译产物仍来自上游固定版本，版本由 `.server-version` 指定。

```sh
chore dev       # 准备 sidecar 后启动桌面开发模式
chore dev-web   # 仅启动使用 Tauri mock 的前端页面
```

构建 macOS 应用：

```sh
pnpm --dir desktop exec tauri build --bundles app
```

产物为 `target/release/bundle/macos/Sonatario.app`。本地签名、Beta 所需 FFmpeg / FFprobe 准备及 `tauri.beta.conf.json` 用法见 [Qwen 构建说明](../QWEN.md)。**`chore upgrade` 已禁用，不会自动安装、替换或重启任何应用。**

安装包使用明确的资源白名单；不得包含 Whisper、Qwen、VAD 或说话人分离等模型权重。模型应由用户在运行时下载或选择，并在应用包外保存。

## 使用本仓库的引擎改动

默认构建使用固定的预编译 `vibe-server`。若要验证 `server/` 的本地修改：

```sh
chore setup
chore server-build
```

`server-build` 将当前源码构建为 `vibe-server-<target-triple>` 并放入 sidecar 目录，供桌面构建使用。仅发布本仓库的 server tag 或修改 `.server-version` 不会自动改变 `chore setup` 的下载仓库；变更引擎分发来源需要单独验证。引擎开发详见 [server 构建说明](../server/docs/BUILDING.md)。

## 验证

按改动范围选择现有检查：

```sh
chore test          # 桌面前端 Vitest
cargo test -p vibe  # 桌面 Rust 测试，crate 名为兼容构建保留
chore check-types  # 桌面和网站 TypeScript
chore check-i18n   # 翻译覆盖
chore lint         # ESLint、cargo fmt、clippy
```

`chore ci` 汇总 lint、类型、翻译与前端测试。`chore format` 会修改工作区文件，使用前先检查本地改动。计划验证脚本位于 `plans/<name>/`，通过 `uv run` 单独运行。

## 网站

```sh
chore website
chore website-build
```

静态产物位于 `website/dist`。GitHub Actions 的 `Deploy Website` 工作流仅在仓库启用 Pages 时部署；构建成功不代表线上网站已更新。其他托管平台需按实际发布方式核验，见 [品牌与发布记录](SONATARIO_RELEASE.md)。

## 发布与签名

在 [funkaikai/sonatario](https://github.com/funkaikai/sonatario) 中确认目标版本、平台、产物和发布范围，再使用本仓库的发布流程。`Release` 工作流读取 `desktop/src-tauri/tauri.conf.json` 的版本，并通过 `release-notes` 输入指定 `docs/releases/` 下已提交的 Markdown 说明。发布正文链接到本次构建提交中的该文件，避免引用上游或漂移到其他版本的说明。

当前已发布的 `sonatario-v3.2.2-beta.1` 提供 `Sonatario-3.2.2-beta.1-arm64.zip`、`SHA256SUMS` 和 FFmpeg 源码归档。验收时以目标 Release 的实际资产为准；不要假定存在旧版 `vibe_*.app.tar.gz` 或 updater 归档。

macOS 和 Windows 签名是工作流的可选输入，所需证书、账号和签名服务均由本项目维护者配置。只有实际签名、公证及产物校验通过后，才能在发布说明中声明已完成；临时签名不等于 Developer ID 公证。参考 [macOS 签名说明](code-signing/MACOS.md)和 [Windows YubiKey 签名说明](code-signing/WINDOWS_YUBIKEY.md)，不要沿用上游账号或签名服务配置。

当前应用的 updater endpoints 为空，`createUpdaterArtifacts` 为 `false`；发布安装包不等于启用自动更新。Beta 范围见 [3.2.2 Beta 1 说明](releases/3.2.2-beta.1.md)。

## 其他目标与统计

Linux 构建依赖可通过 `chore linux-deps` 安装；跨平台 `chore setup <target-triple>` 仅准备对应 sidecar，仍需目标平台工具链与引擎支持，不保证当前 Beta 可直接跨平台打包。

应用保留可选 Aptabase 统计支持。只有显式配置构建环境的 `APTABASE_APP_KEY`、`APTABASE_BASE_URL` 并符合用户统计开关时，才会使用相应服务。开发与本地转录不要求统计服务，数据范围见 [隐私说明](PRIVACY.md)。
