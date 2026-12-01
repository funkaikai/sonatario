# Vibe Qwen 产品官网实现计划

**Goal:** 将现有 website 改为真实反映当前功能、可本地预览和后续部署至 Cloudflare 的中文产品官网。

**Architecture:** React + Vite 静态网站，复用现有工程。展示组件独立实现，协调者维护路由、导航、元信息与构建配置。

**Tech Stack:** React 19、TypeScript、Vite 7、现有 Tailwind 和 lucide-react。

## 约束

- 只修改官网及本次设计文档，不修改已有桌面端工作。
- 每个新文件少于 700 行，不添加重型依赖。
- 以功能源码和文档为依据，CTA 体现当前没有公开安装包的状态。
- 不部署、不发布、不自动提交。

## 文件分工与任务

- [x] `components/ProductPreview.tsx` + `product-preview.css`：独立应用窗口示例，导出默认组件，不接受 props；原始转录/阅读稿/处理流程交互、标记预览。内容为示例。
- [x] `components/ProductSections.tsx` + `product-sections.css`：导出默认组件，不接受 props；分区 id 为 `features`、`workflow`、`engines`、`privacy`、`faq`；输入、引擎、整理、导出、隐私与 FAQ。
- [x] `pages/Home.tsx` + `product-home.css`：首屏、演示、价值概览、上述功能分区、站内上手 CTA。
- [x] `Layout/Nav/Footer/App/Docs`：中文外壳、可用移动导航、当前仓库链接、真实上手与隐私页、旧路由兼容。
- [x] `vite.config.ts`、`index.html`、`public/_redirects`、`public/_headers`、`README.md`：Cloudflare 根路径、元信息、静态部署和子目录说明。
- [x] `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm build`，检查改动与构建输出。
- [x] 启动预览，用浏览器检查桌面/移动布局、演示切换、FAQ、路由和控制台，再交付本地结果。


## 验证结果

- `pnpm test`：2 个既有网站测试通过。
- `pnpm build`：TypeScript 和生产构建通过，静态输出含 `_headers` 与 `_redirects`。
- 浏览器：桌面和 390 × 844 视口均无页面横向溢出；演示三标签、重点标记、输入方式、引擎切换、FAQ、移动导航、浅深主题、跨页锚点已核对。
- `/docs` 与 `/privacy` 可直接打开及刷新。未在真实 Cloudflare 环境部署，平台响应头和重写以部署后检查为准。
- 已移除上游首页统计、下载和赞助引用，以及公开目录中的上游安装脚本、旧隐私文件、赞助者和预设域名 sitemap。
- 原 GitHub Pages 构建显式保留 `/vibe/` 前缀和 404 回退。
- 最终审查修复：云识别、草稿转发与隐私入口改为站内指南；补充云服务和扩展连接步骤，不依赖尚未发布到远端的新增文档。对应浏览器锚点已验证，生产构建再次通过。
