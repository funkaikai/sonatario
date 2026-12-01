# B 站下载代理复核

日期：2026-11-04。本轮未导入或读取用户 Cookie，未重复刷站或自动切换代理出口。

## 实际链路

首页由 CLI 解析链接后，`download_media` 调用应用数据目录中的 `yt-dlp_macos`，不是 Homebrew 的同名命令。应用下载器版本为 `2026.10.26`，Homebrew 版本为 `2026.07.04`。`--ignore-config` 忽略下载器配置文件，不禁用代理环境变量或 macOS 系统代理；未显式 `--proxy` 时沿用 yt-dlp 的代理选择。

当前运行的是仓库构建的新版 App。其进程未设置 `http_proxy`、`https_proxy`、`all_proxy`、相应大写变量及 `NODE_USE_ENV_PROXY`。macOS 系统 HTTP/HTTPS/SOCKS 配置均指向 `127.0.0.1:7890`，ClashX 正在监听 7890。将代理相关环境变量全部清空后，用应用实际下载器执行不访问媒体站点的 verbose 启动检查，得到 HTTP/HTTPS 代理均为 `http://127.0.0.1:7890`。因此没有证据支持“GUI 应用没有终端 export 就一定不走代理”。

注意 Python 会把任何以 `_proxy` 结尾的环境变量纳入代理字典；仅残留 `NODE_USE_ENV_PROXY=1` 等无关项也可能阻止 macOS 系统代理回退。本轮用于比较的测试已清空所有这类变量，正在运行的 App 也未设置该变量。

## 同链接比较

地址为用户提供的 `https://www.bilibili.com/video/BV1ffso6xEyP/`，去除追踪参数。使用应用实际下载器，`--ignore-config --no-cache-dir --no-playlist --no-warnings --skip-download --socket-timeout 10 --retries 0 --fragment-retries 0 --extractor-retries 0`，各路径一次，45 秒总超时，无 Cookie。

| 路径 | 结果 | 耗时 |
| --- | --- | --- |
| 显式 `--proxy ''` | Connection reset by peer，未取得格式 | 11.03 秒 |
| 显式 `--proxy http://127.0.0.1:7890` | HTTP 412 Precondition Failed，未取得格式 | 9.70 秒 |

本轮没有复现 429，当天应用日志也没有保留该错误，不能确定用户先前的 429 来自哪个阶段。429 可能来自媒体服务/CDN，也可能发生在代理建立 CONNECT 隧道时；只有完整异常类型才能区分。

## 修复与下一步

新增代理异常优先分类，区分代理 CONNECT 的 429、407、403 与媒体服务 HTTP 状态，避免提示错误归因或误将代理认证当作 B 站登录过期。代理握手失败不立即自动重试；不输出原始 stderr 或代理凭据。

`cargo test -p vibe cmd::media --offline`：38 项通过，1 项真实下载测试默认忽略；新增测试覆盖三种代理 429 输出、代理认证、错误脱敏及 B 站 412 提示中的实际登录态。差异检查通过。

应用包已重新构建，按项目现有 entitlements 本地签名并通过 `codesign --verify --deep --strict`。当前运行进程需下次正常重启后才加载新的错误分类；无需为验证现有登录下载立即重启，以免清除已导入登录态。

用户主动导入 B 站授权 Cookie 后，才可验证同一视频的登录下载。412 不能直接等同于必须登录，Cookie 导入也不保证平台放行；通过条件仍是实际媒体下载并经 FFmpeg 验证可解码音轨。当前未达到这一条件，不能宣称 B 站下载问题已解决。

## 用户重试后的证据

用户随后报告同一个 412。11 月 4 日 10:58:37（北京时间）的实际下载日志记录：`platform=bilibili, attempt=1, code=platform_blocked, http_status=412, authenticated=false`。本次并没有向下载器提供导入的 Cookie 文件，不能视为带登录态下载失败。只检查了状态字段，未读取凭据内容。

用户已确认设置页显示“未导入”，与本次日志一致。下一次有意义的验证是在本次应用会话中完成本人授权 Cookie 的导入，再手动重试同一链接；当前不继续重复匿名下载。

已将 B 站 412 的用户提示区分为“本次未携带登录态”和“本次已携带导入的登录态，仍未通过访问检查”；以该任务持有的 Cookie 快照为准，不把“已导入”解释成服务器已验证。其余平台及代理错误提示不变。

代理依据：[yt-dlp 代理选择](https://github.com/yt-dlp/yt-dlp/blob/2026.10.26/yt_dlp/YoutubeDL.py#L4203-L4215)、[网络参数](https://github.com/yt-dlp/yt-dlp#network-options)、[请求错误类型](https://github.com/yt-dlp/yt-dlp/blob/2026.10.26/yt_dlp/networking/_requests.py#L344-L361)。

## 携带登录态后的通用错误

11 月 4 日 11:06:38 和 11:09:27（北京时间）的日志均为 `authenticated=true, code=download_failed`，无 HTTP 状态。两次匿名请求为 HTTP 412，但不能用匿名结果代替登录下载结果；现有日志未保留原始输出，无法事后确定这两次通用失败的具体原因。

用户确认两次均为原视频 `BV1ffso6xEyP`，在已登录浏览器里能够播放。浏览器会话可访问不代表下载器导入的 Cookie 已获平台认可；当前证据不能归因为视频删除或用户没有播放权限。

用合成 Cookie 验证实际下载器及官方 CookieJar：`expires=0`、`#HttpOnly_`、Secure、父域和 API 单域文件均能读取，不存在已证实的临时文件格式缺陷；未读取用户 Cookie。官方 B 站提取器会在 HTTP 正常响应中抛出业务错误 `Unable to download video info: 352/401: …`，以及无 HTTP 状态的限流和初始化页面解析错误，旧分类器全部落入通用提示。

修复为分别识别这些输出，业务码与 HTTP 状态分开；业务 `-401` 不标记登录态过期，拒绝和限流不立即自动重试。下载失败日志增加固定失败阶段与进程退出码；仍不记录原始输出、Cookie 或地址。未知错误明确表示尚未识别，不推断平台不兼容。此变更改进诊断，不能据此宣称此前通用错误已被证明是业务风控，仍需用户下一次实际重试。

依据：[B 站业务码处理](https://github.com/yt-dlp/yt-dlp/blob/2026.10.26/yt_dlp/extractor/bilibili.py#L233-L253)、[限流与页面解析](https://github.com/yt-dlp/yt-dlp/blob/2026.10.26/yt_dlp/extractor/bilibili.py#L735-L752)、[CookieJar 会话兼容](https://github.com/yt-dlp/yt-dlp/blob/2026.10.26/yt_dlp/cookies.py#L1354-L1403)。

本轮下载相关回归：44 项通过、1 项需真实媒体的测试忽略；另外验证多通道输出中的阶段记录不从后处理回退为下载。格式和差异检查通过。GitHub 最新稳定版仍为 `2026.10.26`，该版 B 站提取器与当前主分支字节一致；未发现可直接替换以修复此问题的新版稳定提取器，未盲目升级或更换下载器。

使用本地 HTTP 合成音频、应用实际 yt-dlp 和包内 FFmpeg，清除终端代理配置及 Homebrew PATH 后，成功生成非空且可解码的 M4A。核验时发现原 `--print post_process:VIBE_PREPARING` 被 yt-dlp 当作字段名简写，不能输出预期阶段标记；改为带显式模板的 `post_process:VIBE_PREPARING %(ext)s`，使后处理阶段可正确识别。这不会改变 B 站访问权限或请求参数。
