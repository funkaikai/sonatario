# 转发正文编辑 Implementation Plan

**Goal:** 转发前可编辑正文，已提交副本通过明确的新版本操作再次编辑。

**Architecture:** 在现有 share-attempts 会话缓存中保留编辑副本和版本。每个版本有独立批次，既有保存和未知结果保护继续生效。弹窗使用项目现有 Textarea。

**Tech Stack:** React、TypeScript、现有 Tauri IPC、Vitest。

## Global Constraints

- 只保存平台草稿；不修改原阅读稿、不调用平台更新接口。
- 同次补发内容固定，保存中和未核对状态不能开启新版本。
- 正文非空且不超过 1 MiB，标题 1–100 字。
- 仅缓存于当前应用会话，不引入依赖、不发送真实测试文章。

## Tasks

- [x] 新增编辑副本缓存和独立版本批次；新版本检查 pending / uncertain。
- [x] 将正文预览替换为可编辑 Textarea，调整提示、校验和新版本入口。
- [x] 验证编辑提交、重开保留、已保存版本、未知状态及空正文。
- [x] 更新转发文档，运行相关测试、类型检查和构建，打包并检查签名。

## 验证结果

44 项相关 Vitest 测试、TypeScript 检查、前端及 macOS 应用构建通过。浏览器 mock 验证了正文编辑和重新打开保留；ad-hoc 签名后严格深度校验通过。未向真实平台发送测试文章。
