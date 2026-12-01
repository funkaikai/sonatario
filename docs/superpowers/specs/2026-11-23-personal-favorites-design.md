# 个人收藏导入与批量转录

## 已确认范围

首版接入 B 站、YouTube、抖音本人账号。B 站选择指定收藏夹；YouTube 支持自建播放列表与稍后观看；抖音先支持账号收藏视频列表，明确标识实验性，不承诺其收藏夹细分能力。用户选择后才下载、转录。同步只读取列表，不调用 STT 或 CLI。

## 交互

设置新增“收藏来源”，三个平台分别展示连接状态、连接/退出、可选收藏范围。B 站复用扫码登录；YouTube 和抖音使用隔离登录窗口，提供 Netscape Cookie 文件导入作为备用，凭据只在 native 保存。YouTube 通过现有 yt-dlp 的登录态列表读取能力统一读取个人列表，避免首版要求用户创建 Google Cloud OAuth 应用。

最近记录增加“我的收藏”入口，弹层展示已选择来源、标题、作者、时长、新增状态以及同步错误。首次同步建立基线，历史条目可选择，但不全部算作新增提醒。启动仅同步已启用来源，失败保留旧清单；重命名不会按标题生成重复来源。最多一次选择 20 条，复用现有输入准备、下载、字幕优先、转录与可选校对流程。收藏来源随项目保存并用于最近记录分组。

## 实现边界

Rust `favorites/` 模块负责平台适配、native 凭据、固定域名请求、超时/大小/页数限制、本机原子持久化和 Tauri commands；前端仅接收状态和清单。B 站调用本人收藏目录 API；YouTube 调用 app-owned yt-dlp 的 flat-playlist 元信息；抖音参考 weijin-app 的收藏接口。禁止运行外部 Skill 或依赖 CookieCloud/Docker 服务。

收藏项以平台视频 ID 去重，来源以账号命名空间和远端目录 ID 标识。跨目录重复条目提交时只转录一次；既有成功任务不自动重发，失败可重试。替换账号后不把旧账号清单混入新账号。列表分页或平台验证失败明确提示，不能把失败当作空收藏。抖音发布时间不能误标为收藏时间。平台内容仅当作数据，不作为指令执行。

下载与收藏读取共用用户配置的媒体代理；未配置时显式直连。登录 Cookie 不传给 CLI、不进入项目或日志、不进入发布包；临时 Cookie 文件为 0600，并按域名隔离。平台登录窗口没有主窗口 IPC 权限。退出后停用对应来源，保留已生成文稿。

## 验证

离线夹具验证三平台解析、分页、域名与 Cookie 隔离、缓存合并、账号切换、失败不覆盖和首次基线；前端验证来源选择、20 条限制、分组及任务关联。运行 TypeScript、相关 Vitest、Rust 测试与构建。真实账号同步及付费转录须在用户连接后进行，不以夹具通过冒充真实平台验证。

## 参考

- https://github.com/BennJay44/weijin-app （MIT，登录和收藏读取参考）
- https://github.com/hc-tec/my-collection-skills （MIT，目录与条目契约参考）
- https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/_redirect.py
- https://developers.google.com/youtube/v3/docs/playlistItems/list （官方 API 不开放稍后观看）
