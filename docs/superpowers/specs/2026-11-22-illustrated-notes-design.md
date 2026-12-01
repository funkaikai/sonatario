# 图文笔记

用户要求参考 course2md 3.0.0-alpha.10，直接实现视频截图与讲解文字结合，无需技术选型确认。

## 使用体验

- 完成的转录结果新增“图文笔记”视图；本地视频直接提取画面，已有网络视频任务按原文链接补取视频，复用媒体代理与 B 站授权。纯音频无视频来源时清楚说明不支持，不重复识别语音。
- 用户打开视图后点击“生成图文笔记”，本机检测稳定画面变化并生成截图。展示读取视频、分析画面、提取截图和保存进度，可取消、重试、重新生成。失败保留原始转录及已生成笔记。
- 每张截图下显示其时间范围内的原始讲解，按现有 Segment 时间轴中点归属；每段只出现一次，保持文字顺序，不臆造阅读稿的逐句时间轴。显示对应关系基于时间、并非视觉语义认证。可搜索、放大图片。
- 截图及时间轴保存在项目旁的独立附件目录，保存项目后重开可阅读，不改变原始文稿与阅读稿。未保存的任务保留会话缓存；后续保存时附着到项目。
- 独立“导出图文”支持内嵌图片的 HTML 与 Markdown 加图片目录，导出不包含本机绝对路径；不上传截图到模型或第三方。

## 固定契约

- `IllustratedNote = { version:1, directory:string, duration:number, frames: { time:number, image:string }[], limited:boolean }`。time/duration 使用项目既有百分之一秒；image 只能是 `frame-0001.jpg` 形态的简单文件名。directory 是原生端返回的受限目录，不写入磁盘 manifest。
- 原生命令：`create_illustrated_note({mediaPath,sourceUrl?,requestId})`、`save_illustrated_note({directory,recordPath,requestId?})`、`load_illustrated_note({recordPath})`、`read_illustrated_image({directory,image})`。创建返回本机缓存笔记，保存返回项目内笔记；读取图片返回有大小限制的完整 `data:image/jpeg;base64,...`。创建和保存使用相同 requestId，取消复用 `cancel_media_download`。
- 进度事件 `illustrated-note-progress`：`{requestId,stage:'downloading'|'scanning'|'extracting'|'saving',progress:number|null,frames:number}`。
- `useIllustratedNotes(queue)` 返回 notes/pending/progress/errors（均以 job.id 索引）、generate(job)、cancel(id)，负责自动加载已选项目、保存附件、取消、取消后的迟到结果隔离及清理运行中进程。
- UI 通过 Session 的 `illustrations` 访问 hook；TranscriptTab 新增 `illustrated`，现有转录、阅读稿、摘要逻辑兼容。
- `buildIllustratedSections(note,segments)` 返回 `{frame,end,segments}[]`；`exportIllustratedNote(note,segments,title,format:'html'|'md')` 使用文件保存对话框。

## 边界

无新框架或重型依赖；沿用 FFmpeg/yt-dlp；子进程参数数组、断网协议限制、输入及公网地址检查、大小/时间/帧数上限。仅受限图片附件可读写；项目文件位于已配置项目根目录，防止路径穿越和符号链接越界；旧结果失败不覆盖。每文件小于 700 行，保留其他未提交改动。

## 验证

合成多页视频确认稳定换页、去重、图片尺寸、时间单位；取消终止子进程；纯音频、损坏媒体、图片路径穿越、项目重开和失败保留。前端验证无识别调用、字幕及 ASR 文稿均可配图、每段讲解只出现一次、搜索/放大/导出。相关检查、macOS 打包与界面核对。
