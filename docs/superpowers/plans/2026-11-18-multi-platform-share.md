# 多平台阅读稿转发 Implementation Plan

**Goal:** 同时保存 CSDN、知乎、掘金草稿，并将持久连接配置移到独立设置页。

**Architecture:** 复用本机桥接；后端限定平台和目标链接，前端缓存逐平台写入结果。设置页管理凭据，文章弹窗只处理文章及目标平台。

**Tech Stack:** React、TypeScript、Tauri、Rust、现有 Wechatsync 协议。

## Global Constraints

- 草稿模式、手动公开发布。
- 不新增运行时依赖，不读取或输出已有用户凭据。
- 保留现有连接文件和随机路径，Token 留空保留。
- 本机回环地址，不开放局域网。
- 不自动重试任何文章写入；成功和未知结果按平台保护。

### Task 1: 后端平台协议和启动恢复

- [x] 在 content_share 中增加平台枚举、批量请求、逐平台结果和三平台 URL 白名单。
- [x] 增加 share_platform_auth / share_save_drafts 命令，保持 CSDN 旧命令兼容。
- [x] 应用启动时恢复已保存的连接；检查和保存配置不覆盖旧 Token。
- [x] 使用 Rust 单测和模拟扩展验证多平台与部分失败，更新文档。

### Task 2: 转发状态和多选窗口

- [x] content-share.ts 定义共享平台目录、批量 IPC 和逐平台结果缓存。
- [x] 转发按钮打开统一窗口，可选择三个平台；已有结果保留，按平台重试。
- [x] 从文章窗口移除 Token 和地址输入，通过按钮跳转内容转发设置。
- [x] 更新 mock 和前端测试，覆盖三平台同次提交、部分失败、未知写入和设置跳转。

### Task 3: 独立设置菜单

- [x] 新增内容转发设置组件，复用 share_connection_status/save 和逐平台账号检查。
- [x] 设置侧栏增加菜单，显示连接地址、脱敏 Token 状态、连接操作和各平台状态。
- [x] 验证 Token 保存后清空输入、留空保留、错误不泄露原始响应。

### Task 4: 集成验证和打包

- [x] 运行相关 Vitest、Rust 测试、类型检查与前端构建。
- [x] 使用浏览器 mock 验证独立设置与转发窗口，检查布局。
- [x] 构建 macOS app 并验证签名，记录真实平台验证范围。

## Validation Result

- 39 项 Vitest 测试通过，覆盖逐平台结果、重试、设置复用和连接失效。
- 19 项 Rust 测试通过，使用本机模拟扩展，未发送真实文章。
- TypeScript 检查、前端构建及 macOS app 构建通过。
- 浏览器 mock 中检查了独立设置菜单、三平台多选转发窗口和布局。
- macOS app 已重新进行 ad-hoc 签名，`codesign --verify --deep --strict` 通过。
- 真实平台账号、草稿落库和平台编辑页尚未验证。
