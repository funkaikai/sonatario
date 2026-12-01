# Reading Mark Undo and Text Color

**Goal:** 修正颜色应作用于文字的行为，并提供明确撤销、重做和清除标记。

**Architecture:** 继续使用 web-highlighter 包装和恢复选区；Vibe 提供有界会话快照与本地保存适配。沿用既有 annotations 格式，新增 red 枚举，兼容旧 yellow。文稿维度隔离历史，不接管输入框的撤销。

- [x] 检查当前颜色、清除、工具条与项目保存逻辑；确定文字颜色、同色取消、可见撤销/重做入口。
- [x] 实现历史快照、快捷键、颜色与清除入口；继续使用开源库进行 DOM 恢复。
- [x] 验证颜色/加粗/清除撤销，重做分支、新稿隔离、搜索更新、输入框快捷键与旧标记兼容。
- [x] 完成 TypeScript、相关 ESLint、界面验证、构建及本机签名验证。

仅保存标记最终结果；撤销历史不上云、不写入项目。没有新依赖，不改模型、转录或导出。

验证记录：8 个相关测试文件、110 项测试通过；TypeScript 和本次相关文件 ESLint 通过。浏览器模拟文稿验证红字 `rgb(198, 40, 40)`、透明背景、按钮及快捷键撤销/重做、再次点击同色取消颜色；截图 `/tmp/vibe-reading-text-color-undo.jpg`。

`pnpm exec tauri build --bundles app` 成功；本机 ad-hoc 签名后 `codesign --verify --deep --strict` 通过。构建产物 `target/release/bundle/macos/Vibe Qwen.app`；未启动或替换用户正在运行的应用。构建日志 `/tmp/vibe-reading-mark-undo-build.log`，Vite 仅保留已有的大块体积提示。
