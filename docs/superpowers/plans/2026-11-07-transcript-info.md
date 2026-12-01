# Transcript Information Implementation Plan

**Goal:** 在转录结果页展示可追溯的模型、原文链接和精简基础信息。

**Architecture:** 单独的 TranscriptInfo 组件共用于原始转录／阅读稿／摘要视图，读取 Job 自身的快照。queue 与项目保存沿用已经存在的 createdAt 字段；安全来源 URL 复用现有校验。

**Tech Stack:** React、TypeScript、Radix Popover、既有 Tauri opener／clipboard、Vitest。

## Constraints

- 使用记录自身数据，缺少记录不推测；不读取私有凭据或真实项目内容作测试。
- 本次不改 STT、下载或校对请求行为。
- 原文链接保留原始已验证网页地址，禁止展示 OSS／CDN 临时签名地址。

## Tasks

- [x] Job 增加可选 createdAt，enqueue 固定创建时间，hydrate 透传已有值，首次持久化保留同一时间；同步将云任务 language 设为 auto。
- [x] 新增 TranscriptInfo，紧凑展示模型和来源，详情展示已有记录与派生统计；来源打开／复制只响应用户操作。
- [x] SessionView 共用信息栏接入；补充模型优先级、老记录、危险 URL、字符／发言人统计、复制打开与切换记录回归。
- [x] 执行相关前端测试、TypeScript、构建、差异格式检查；mock 页面验证普通及窄布局。
- [x] 更新 macOS 应用包并验证签名。

## 验证记录

- 5 个相关测试文件共 43 项通过；补充跨项目切换回归后，两个组件文件 15 项通过，合计覆盖 44 项相关用例。
- `pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check` 通过。
- 浏览器 mock 通过本地样例验证阅读稿、重新打开历史记录、信息弹层及 900px 宽窗口；原文链接打开／复制和云模型显示由组件测试验证。mock 下载器尚未实现既有 `download_media` 命令，链接下载预览未完成，本次没有修改下载链路。
- Tauri macOS app 构建并重新签名，`codesign --verify --deep --strict` 通过。未替换正在运行的应用。
