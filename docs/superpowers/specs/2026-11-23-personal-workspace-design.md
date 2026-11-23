# Sonatario 个人空间首版

用户确认在独立分支实现“记录＋笔记＋基础待办”。产品主线是随手留下内容，继续思考，再把值得做的事情落实下去。基线提交为 `20375dd4`，对应 macOS 包独立保留在 target/releases。

## 体验与范围

- 左侧入口增加“收件箱”和“行动”，保留“笔记库”、音视频输入及最近记录；主区域切换页面，不增加第四列。
- 收件箱支持无标题快速记录，正文必填，标题取首行摘要。保存后显示真实本地保存状态；失败保留输入。记录默认进入收件箱，可以编辑、整理为笔记。
- 独立笔记不要求存在音频或 CLI，支持标题、Markdown 正文、标签、预览和保存。笔记库统一展示独立笔记与现有媒体笔记，可区分来源并搜索；现有媒体项目保持原文件及打开方式。
- 语音想法复用现有录音、转录、音频保存能力。收件箱提供“语音记录”入口，明确转录仍使用当前引擎；新完成的语音记录作为来源引用进入收件箱，保留原始音频。识别失败保留原项目并允许恢复。不会自动上传普通文字。
- 行动支持独立新增待办、勾选完成、重新打开、未完成/已完成筛选。可以从独立笔记或当前媒体笔记明确创建关联待办，并从待办回到来源；不会自动将 AI 推断写成承诺。
- 编辑中的内容在页面切换时保留，未保存关闭应用时提示。第一版不做截止日期、通知、复杂项目管理、跨笔记 AI 或自动回顾。

## 数据与接口

新增本地个人空间文件，与转录 JSON 分开，不将独立笔记伪装成空音频项目。`WorkspaceData {version:1, notes: PersonalNote[], tasks: ActionTask[]}`。

`PersonalNote {id,title,document:NoteDocument,state:'inbox'|'organized',origin:'text'|'recording',transcriptPath?:string}`。`ActionTask {id,text,status:'open'|'done',source?:TaskSource,createdAt,updatedAt,completedAt?}`；`TaskSource` 为 `{kind:'note',id}` 或 `{kind:'transcript',path,title}`。

固定文件位于 appDataDir/个人空间子目录，读写沿用 Tauri fs。读取解析失败不得返回可覆盖的空数据；保存串行、原子替换，写失败保留旧文件，编辑通过 expectedUpdatedAt 检测冲突。限制笔记正文 2 MiB、标题 200 字、标签 20 个；任务正文 2000 字，引用必须验证。文件过大明确报错，不自动截断或清空。

Provider 公开 `data,loading,error,reload,section,show,close,selectedNoteId,openNote,createNote,updateNote,organizeNote,createTask,toggleTask`。所有写操作 Promise，在落盘成功后更新 UI。导航离开个人空间回到媒体项目时隐藏收件箱/独立笔记和行动，底部媒体聊天及右侧流程只显示在媒体页面。

## 验证

验证重启恢复、快速连续写入、失败重试、损坏文件保护、输入边界、独立笔记整理、任务关联与完成重开、页面切换保留编辑，以及旧转录笔记兼容。运行针对测试、全量前端测试、TypeScript、ESLint、生产构建和 macOS 打包；不调用收费识别 API，不做压测。
