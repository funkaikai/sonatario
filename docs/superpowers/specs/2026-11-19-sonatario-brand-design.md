# Sonatario 品牌统一

用户已选定 `design/sonatario/lavender-study/sonatario-lavender-wordmark.svg` 与 `sonatario-lavender-app-icon-light.png`，并要求自主完成应用、官网及 Cloudflare 部署替换。

- 应用标题、菜单、通知、设置、AI 提示、全部语言、手机界面和官网当前产品名称统一为 Sonatario。
- 字标使用指定路径图形与颜色，展示用副本仅裁去画布空白；浅色应用图标用于系统应用、托盘、手机安装图标、网站 favicon 和分享预览。
- 已有 bundle identifier、文稿格式、配置键、手机配对协议、真实仓库和模型下载地址继续兼容。上游 Vibe 名称仅用于真实归属说明。新项目默认目录使用 `Documents/Sonatario`，已有 `Documents/Vibe Qwen` 继续原位读取，不移动用户数据。
- 生成可启动的 macOS Sonatario.app，验证名称、图标与前端。保留旧安装，不静默覆盖。
- 更新既有 Cloudflare 官网和相关手机网页中的品牌资源；验证线上首页、文档、隐私、资源及刷新路由。旧官网地址继续服务，避免破坏已分享链接。

验收以源码审计、前端和原生构建、目录兼容测试、实际应用界面和线上浏览器结果为准。
