# 多平台阅读稿转发与独立连接设置

## 目标

沿用已确认的草稿工作流，支持 CSDN、知乎、掘金同时保存阅读稿草稿；公开发布由用户在平台编辑页完成。将 Chrome / Edge 的 Wechatsync 扩展连接配置从文章弹窗移到设置中的独立「内容转发」菜单。

## 方案

继续使用 Vibe 已有的本机 WebSocket 桥接和 Wechatsync 扩展。相比直接维护三个站点的接口，这样可复用浏览器登录态；相比打开三个编辑页粘贴正文，扩展能返回逐平台的草稿结果。

转发窗口统一显示标题、纯文本正文预览和三个平台复选项，可全选。一个 syncArticle 请求携带所有选中的平台。账号状态分别检查；未登录的平台提示登录。每个平台独立保留保存结果，成功的平台不能重复提交；结果未知的平台必须先核对草稿箱，才允许用户重试。部分失败不覆盖已成功的结果，也不自动重试。

「设置 → 内容转发」集中显示本机连接地址、Token 是否已保存、连接状态及三个平台账号状态。地址沿用已有随机路径，Token 留空保留；不将 Token 返回前端、写入文稿或日志。保存后重新打开页面和重启应用均复用配置。应用启动时仅在已保存 Token 时恢复本机桥接，不要求每次打开转发弹窗后才连接。

## 接口

- `share_connection_status` / `share_connection_save` 继续沿用。
- `share_platform_auth(platform)` 返回 `{ authenticated, username? }`。
- `share_save_drafts(platforms, article)` 返回 `{ results: [{ platform, status, draftUrl?, error? }] }`。
- 平台限定为 `csdn | zhihu | juejin`；最多三个且不允许重复，标题最多 100 字、正文最多 1 MiB。
- `status` 为 `saved | failed | uncertain`；错误仅返回 Vibe 自有的安全代码和消息。
- 严格校验三家平台的 HTTPS 草稿编辑地址；成功必须有 `draftOnly: true`。

## 验证范围

使用模拟扩展验证三平台请求、部分成功、未知结果、无自动重试、草稿地址白名单、配置持久化和设置入口。前端验证多选、逐平台状态、重复提交保护与设置跳转。构建并签名 macOS 应用。真实账号落库需用户连接后验证，本次开发不向真实账号发送测试文章。
