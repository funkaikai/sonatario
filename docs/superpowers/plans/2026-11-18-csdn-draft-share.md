# 阅读稿转发到 CSDN 草稿

**目标：** 在阅读稿增加「转发 → CSDN」入口，预览标题与正文，再保存为 CSDN 草稿，由用户打开编辑页手动发布。

**方案：** 与单独安装的开源 Wechatsync 浏览器扩展通过其 JSON WebSocket 协议互通。Vibe 使用现有 Rust WebSocket 库提供只监听 127.0.0.1 的连接，固定独立端口 19527，随机私有路径；扩展生成的 Token 由用户填入 Vibe，保存在本机私有配置。账号登录态继续由浏览器管理。不复制上游平台适配器，不增加全局 CLI 或平台 API Key。

## 实现清单

- [x] 后端：连接配置、扩展认证检查、CSDN 草稿请求与严格结果验证。凭据不回显、不记录正文；连接断开或写入超时视为结果待确认，不自动重试。
- [x] 前端：阅读稿旁的转发菜单、首次连接说明、账号检查、标题编辑和正文预览、保存结果和打开草稿。保留后续平台扩展边界，首版只开放 CSDN。
- [x] 失效、整理中的阅读稿不可转发；正文作为纯文本转义后发送，避免识别内容被当作脚本、图片或 Markdown 指令执行。首版不携带个人颜色与加粗标记。
- [x] 测试：使用本机模拟扩展覆盖认证、草稿参数、断开、超时与链接校验；前端验证无隐式发送、错误保留输入、成功不重复保存以及任务切换隔离。前端 25 项、Rust 13 项通过，UI 已检查未连接状态，前端构建通过。
- [x] 构建前端和 macOS 应用，完成 `codesign --verify --deep --strict` 签名校验；真实 CSDN 兼容性需用户配置扩展及登录后验证。

## 协议依据

- https://github.com/wechatsync/Wechatsync/tree/v2/packages/extension/src/mcp
- https://github.com/wechatsync/Wechatsync/blob/v2/packages/core/src/adapters/platforms/csdn.ts

已核对：`checkAuth` 参数为 `platform: csdn`；`syncArticle` 参数为 `platforms: [csdn]` 和 `article`。结果为 `{ results, syncId }`。当前 CSDN 适配器固定 `status: 2`、`pubStatus: draft`，返回 `https://editor.csdn.net/md?articleId=...`；Vibe 只允许此编辑链接。扩展协议变更需重新验证，不将返回的任意链接直接交给系统打开。
