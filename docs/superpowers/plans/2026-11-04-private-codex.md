# Vibe 专用 Codex Implementation Plan

> **For agentic workers:** 按当前用户已授权的范围实施；主线程负责安装和绑定，默认值模块由独立工作线程处理。

**Goal:** 为当前 Vibe Qwen 安装固定版本的 Codex，独立保存登录和配置，并将 AI 默认设为 Codex。

**Architecture:** 复用已有绝对可执行路径配置。专用启动器调用应用数据目录中的原生 Codex，设置专用 `CODEX_HOME`，清除继承的账号与服务商覆盖环境变量；不修改全局 CLI、全局配置、终端 PATH 或系统管理策略。安装脚本验证固定版本官方平台包的 SHA512，只提取需要的普通文件。

**Tech Stack:** standalone uv/Python 标准库、POSIX shell、既有 React 配置。

## Global Constraints

- 本机为 macOS Apple Silicon，固定已验证版本 `0.165.0`；不提供其他架构的未验证安装。
- 登录和配置完全独立，不复制用户全局认证文件；使用专用目录的文件凭据存储，目录权限 0700。
- 仅将 Codex 设为默认，不自动启用摘要或听写整理；已有其他用户选择和明确的空选择保留。
- 不增加 App 内安装器、自动更新器或账号系统；不更改其他 CLI 适配器权限。

## Task 1: 专用程序与配置

- [x] 新增 `scripts/install_vibe_codex.py`：固定官方平台包地址和完整性校验，限制下载大小，仅提取原生 Codex 和 LICENSE；原子发布固定版本目录和专用启动器。
- [x] 启动器使用 `<app-data>/agents/codex/home`，首次创建 `config.toml` 仅设置 `cli_auth_credentials_store = "file"`，不覆盖既有专用配置。
- [x] 安装后使用合成环境测试启动器确实固定 CODEX_HOME、清除外部认证/路由变量、透传带空格参数，保持系统 HOME 和代理配置。
- [x] 执行专用 `--version`、`exec --help`、`mcp list --json` 和 `login status`；不执行真实模型请求，确认尚未登录。

## Task 2: 默认值与当前应用绑定

- [x] `desktop/src/lib/ai/config.ts` 默认 Codex；更新迁移和相关 fixture 测试，保留明确选择及任务开关。
- [x] 通过原子配置写入仅更改 `ai.connection.agent`、Codex executable 及清空全局模型覆盖；校验其他配置完全相同。旧进程文件句柄耗尽后重启，在新界面核验默认值、专用路径和版本。
- [x] 文档说明安装、专用登录命令、版本与配置隔离的边界；记录实测结果。
- [x] 运行相关 pnpm 测试、TypeScript、脚本离线安全验证、`git diff --check`，构建并本地签名 macOS App。
- [x] 交付可执行的专用登录命令；登录由用户完成，不能把程序安装成功等同于模型调用成功。
