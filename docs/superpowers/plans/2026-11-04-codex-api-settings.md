# Codex API 认证与设置刷新修复

用户明确要求改用 API Key，保留 Base URL 入口，并修复 AI 助手页持续刷新；延续已经授权的 Vibe 专用程序和独立配置方案。

- [x] 原生端仅管理固定应用目录的 Codex 配置和凭据，密钥不存入 app_config、不读回界面、不记录到日志。
- [x] Codex 使用 API 认证，Base URL 支持 HTTPS 和本机 HTTP，采用 Responses 协议，保存后绑定专用入口；不发起账号登录。
- [x] 表单提供密码输入、已配置状态、保存和失败反馈；保留既有模型输入与手动测试。
- [x] 修复配置字段顺序引起的迁移回写循环，补原生序列化回声回归。
- [x] 运行相关前端及 Rust 测试、TypeScript、差异检查、离线 CLI 认证验证，重新构建和签名，实机核验稳定状态。

验证不使用真实 API Key 或真实模型请求；用户自行填写服务地址与密钥。

## 实测结果

- `pnpm test`：52 个文件、385 项通过；`cargo test -p vibe codex_auth --offline`：9 项通过。
- TypeScript、专用启动器离线验证、差异检查、Tauri App 构建与本地签名验证通过。
- 旧配置比较回归 4 项红绿验证：旧逻辑因 Rust 对象键排序产生 19～20 次回写；修复后合法配置零回写、配置变更一次写入、真迁移一次。
- 真实 Codex 0.165.0 使用临时 home 和合成密钥访问本机 mock，确认 POST `/v1/responses` 且 Bearer 凭据来自专用 auth。mock 返回 401，未发起真实模型请求。
- 重启新 App 后，实机 AI 助手页检测完成且不再重复更新，Codex 显示默认与专用绝对路径；API 表单和默认 Base URL 正常显示，等待用户填写密钥。现有专用配置已限制为 `forced_login_method = "api"`。
- 未替换 `/Applications` 安装包，未变更全局 CLI、账号和服务配置。
