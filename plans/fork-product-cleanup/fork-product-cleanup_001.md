# Sonatario fork 遗留修复验证

日期：2026-12-02。范围为产品文案、反馈入口、发布配置、项目元数据和 Windows 协议注册。

## 可复用验证

```sh
uv run plans/fork-product-cleanup/fork-product-cleanup_001.py
pnpm --dir website test
pnpm --dir website build
actionlint .github/workflows/release.yml .github/workflows/test-release.yml
cd server
chore --check
```

独立 Python 脚本包含 8 项检查：当前 Beta ZIP 选择；Tauri 多平台与 DMG；排除上游应用、引擎和源码；文件名安全；同平台歧义；资产排序不影响结果；工作流 shell 语法；版本说明文件的有效性和路径限制。

## 本次结果

- Python 验证 8/8 通过；读取公开 Beta Release 的实际资产清单，只选中 `Sonatario-3.2.2-beta.1-arm64.zip`。
- 官网现有 2 项测试、TypeScript 与 Vite 构建通过。
- Actionlint 1.7.12 检查两个工作流通过；Chore 1.10.0 对 server 工作流语法检查通过。
- 临时隔离测试实际执行 Windows 注册函数，模拟注册表确认已有 `vibe://` 处理器不变，Sonatario 与 vibe-qwen 注册正常，1 项通过。
- 临时隔离测试实际执行 ggml 发布任务，模拟 GitHub/git/build，覆盖默认目标、显式覆盖、tag/tree 冲突、空目标和解析为空，5 个场景通过。成功时查询/创建/上传目标一致；失败时不会发布。
- 两个 Cargo workspace 的离线 metadata、改动 Rust 文件格式、文档相对链接与 git diff 检查通过。

真实依赖下载源、禁用的旧配置、现有数据/协议兼容及原作者版权不在本次清理范围。未执行 GitHub 发布、安装包重打包、跨平台安装或真实 Windows 注册；官网仅本地构建，未部署。真实 CI 运行和对应平台 smoke test 仍需在有明确发布/验收需求时执行。
