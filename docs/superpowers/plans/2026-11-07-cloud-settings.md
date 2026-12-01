# Cloud Settings Implementation Plan

**Goal:** 按用户截图重排云转录服务配置，将音频对象存储移到独立设置菜单。

**Architecture:** 提取原云设置读取与保存逻辑为共享 hook。服务列表、服务配置子页、独立存储页分别复用该 hook，设置主页面负责导航。原有 IPC 和凭据格式不变。

**Tech Stack:** React、TypeScript、Tailwind、现有 Tauri IPC 与 Vitest。

## Global Constraints

- 仅调整云服务设置界面和相关文档。
- 保留保存后清空密钥输入、空值保留已保存凭据、明确清除的行为。
- 品牌图标本地打包，不引入依赖和运行时图片请求。
- 配置保存不等于服务连接验证，不触发真实转录。

## Tasks

- [x] 提取 `sections/use-cloud-asr-settings.ts`：返回 `settings, busy, error, refresh, saveProvider, saveStorage`，沿用当前防重入与卸载保护。
- [x] 将 `sections/cloud-asr.tsx` 改为四家服务列表，公开 `onOpenProvider(provider)`；新增 `cloud-asr-provider-page.tsx` 复用现有表单，并提供 `onOpenStorage()` 导航回调。
- [x] 新增 `sections/cloud-storage.tsx`，复用 `CloudAsrStorageForm` 与 hook，展示存储说明和重试入口。
- [x] 在设置主页面添加 `cloud-storage` 菜单和四个服务配置子页，将导航回调传入 `TranscriptionSection`。
- [x] 新增 `components/cloud-provider-marks.tsx` 与图标来源说明，整合服务列表及配置页。
- [x] 更新现有云设置测试和文档中的存储入口，检查相关前端测试、`pnpm exec tsc --noEmit` 与差异格式。
- [x] 在本地 mock 设置页检查四家图标、按钮、返回、存储独立导航及设置弹窗布局。

## Validation

- 4 个相关测试文件、26 项测试通过，覆盖配置读取、保存、密钥保留／清除、导航回调和恢复任务。
- `pnpm exec tsc --noEmit`、`pnpm build` 和 `git diff --check` 通过。
- 浏览器 mock 预览已确认服务列表、配置子页、返回按钮和独立存储入口；未提交真实云转录任务。
- 已生成 `target/release/bundle/macos/Vibe Qwen.app`；重新生成本地 ad-hoc 签名后，`codesign --verify --deep --strict` 通过。
