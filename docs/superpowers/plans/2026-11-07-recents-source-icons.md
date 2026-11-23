# 最近记录来源图标实施计划

**Goal:** 最近记录以网站或媒体类型图标替代文本来源前缀。

**Architecture:** `media-origin.ts` 负责来源判定，`media-source-mark.tsx` 负责图标和可见历史记录的异步来源读取，`recents-sidebar.tsx` 负责图标与标题布局。

**Tech Stack:** React、TypeScript、现有 simple-icons / lucide-react、Vitest、Tauri。

- [x] 复用已有自动命名前缀，增加只用于展示的标题函数，保持存储格式兼容。
- [x] 用严格域名边界识别五个平台及其短链接，区分本地音频、视频、录音和未知类型。
- [x] 只对挂载的历史行调用已有 `readTranscript`；卸载或路径切换后忽略过期结果。
- [x] 保存任务与进行中任务统一使用来源图标及去前缀标题。
- [x] 运行来源回退及异步组件测试，检查实际页面布局。
- [x] 执行 `pnpm build`、Tauri 应用构建及 codesign 验证。

验证结果：4 个测试文件共 51 项通过，前端构建与 Tauri 应用构建通过，差异空白检查通过。浏览器 mock 页面确认 B 站、YouTube、本地视频、本地音频及录音图标，历史记录可正常打开。

项目当前未安装 ESLint / Prettier 可执行文件，未添加或升级依赖；样式按既有规范手动检查。
