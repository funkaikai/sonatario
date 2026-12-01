# Reading Draft Implementation Plan

**Goal:** 转录结束后由当前 CLI 执行随软件打包的轻度校对规则，保存并展示连贯阅读稿。

**Architecture:** 纯 TypeScript 处理内置规则及分块协议；独立 hook 管理任务；项目队列串行保存；结果页单独展示和导出。复用 React/Tauri/CLI，无新依赖。

## Global Constraints

- 不依赖外部 Skill 安装/发现/服务，不开放工具权限。
- 保留完整观点、实例、数字、说话人及顺序；原始时间轴独立。
- 只在全部块成功后提交，原文变化/取消/删除阻止旧结果落盘。
- 修改文件保持 700 行内，已达上限文件按责任移动完整模块。

### Tasks

- [x] 内置 `desktop/src/lib/ai/skills/transcript-proofread/SKILL.md`；`reading-draft.ts` 定义 ReadingDraft、source、chunk、prompt、parse/validate、join及执行函数。
- [x] `use-proofreading.ts` 提供 pending/drafts/progress/errors、generate/cancel，完成转录自动单次调用、历史手动及失效保护。
- [x] TranscriptRecord/Job 增加可选 readingDraft；队列增加 setJobReadingDraft，保存写入串行化及首次保存补写，片段编辑失效阅读稿。
- [x] 接入 Session、阅读稿页与 toolbar；无时间轴复制导出，原始字幕保留；内置规则说明及隐私文档更新。
- [x] 定向与前端回归/类型检查、Skill 校验、真实 CLI 合成文本验证、桌面包构建，记录结果。
