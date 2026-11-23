# 独立配置

执行脚本需 Python 3.11+、uv、FFmpeg 和 ffprobe；视频页面还需独立安装的 yt-dlp。默认从 PATH 查找，也可在配置的 `media` 中填写可执行文件绝对路径。macOS 可使用 `brew install uv ffmpeg yt-dlp`，安装前遵循用户的环境管理偏好。

```bash
uv run --no-project python <skill-root>/scripts/transcribe.py init-config
```

默认配置：`~/.config/sonatario-transcribe/config.json`，创建时权限为 0600，不覆盖已有文件。运行时可用全局参数 `--config /absolute/path/config.json` 指定另一份配置，放在子命令之前。

## 必填与可选值

配置模板不包含任何凭据。填写：

| 字段 | 用途 |
| --- | --- |
| `bailian.region` | 首版固定 `cn-beijing`，使用该区域的百炼 Key |
| `bailian.workspace_id` | 推荐填写对应业务空间 ID；留空使用兼容的 DashScope 北京域名 |
| `bailian.model` | 首版 `qwen-audio-3.1-asr-flash-filetrans` |
| `bailian.api_key` | 百炼 API Key，可改由环境变量提供 |
| `bailian.diarization` | 默认 false；需要区分说话人时设为 true，仅用于两小时内音频 |
| `oss.bucket` | 自有私有 Bucket 的名称，不能是 URL |
| `oss.region` | Bucket 对应地域，例如 `cn-beijing`；自动推导官方 Endpoint |
| `oss.prefix` | 本 Skill 专用前缀，默认 `sonatario-transcribe/`，保留结尾 `/` |
| `oss.access_key_id` / `oss.access_key_secret` | 专用 RAM 身份的 OSS 凭据，可改由环境变量提供 |
| `oss.security_token` | 使用 STS 临时凭据时填写，普通 AccessKey 留空 |
| `media.proxy` | 仅媒体下载的显式代理，如 `http://127.0.0.1:7890` 或 `socks5://127.0.0.1:7891`；空字符串直接连接 |
| `media.cookies_file` | 可选的已授权 Netscape Cookie 文件绝对路径；不自动读取浏览器 |
| `cloud_proxy` | OSS、百炼及结果下载使用的独立 HTTP(S) 代理；默认直连 |

可在当前执行环境注入以下变量，覆盖对应密钥字段。不要将实际值放进命令消息、仓库或 Skill 包：

- `DASHSCOPE_API_KEY`
- `ALIBABA_CLOUD_ACCESS_KEY_ID`
- `ALIBABA_CLOUD_ACCESS_KEY_SECRET`
- `ALIBABA_CLOUD_SECURITY_TOKEN`（仅 STS）

环境变量仅在宿主进程可见时生效；从 Finder 打开的应用不一定继承终端变量。也可使用本机私有 JSON，但应保持 0600 权限。脚本不读取 Sonatario 的应用支持目录或全局 Codex 登录配置。

## OSS 权限与临时对象

使用专用 RAM 身份，仅授权目标 Bucket 的专用前缀下 `oss:PutObject`、`oss:GetObject`、`oss:DeleteObject`，另需允许写入时设置私有对象 ACL 的 `oss:PutObjectAcl`。Bucket 保持私有。对象 GET URL 的签名有效期为 24 小时，STS 凭据到期可能使其更早失效。不要将签名地址当成永久下载链接。

在 OSS 控制台给专用前缀设置 **2 天自动过期删除** 的生命周期规则，作为进程退出、网络断开或清理失败的保障。脚本不会代替用户创建生命周期或更改 Bucket 权限，也不为整个 Bucket 执行批量删除。

每个对象使用随机任务 ID，脚本只清理同一任务记录中可校验的对象；先保存原文，再删远端对象。若终态清理失败：

```bash
uv run --no-project python <skill-root>/scripts/transcribe.py cleanup --job /absolute/path/job
```

仍在处理或提交结果不明时，不允许此命令删除音频。恢复依赖相同的业务空间和 OSS 位置配置；密钥可以轮换。百炼任务与结果链接本身有保留期限，宜及时恢复和保存结果。

## 网络与限制

媒体下载和云请求均不自动继承 `http_proxy` / `https_proxy` / `all_proxy`；系统 VPN/TUN 仍可能影响实际路由。配置媒体代理不代表云转录也走相同代理。代理只能配置受信任的本机或网络服务。

入口链接会拒绝本机和内网地址；yt-dlp 后续的平台跳转、CDN 提取仍由该独立工具处理，这项检查不是网络沙箱。不应把脚本作为公开的任意 URL 下载服务。

首版音轨转换为单声道 16 kHz、64 kbps MP3，支持最长 12 小时；启用说话人分离时最长两小时。脚本媒体文件上限 1 GiB，不展开合集。网页链接先经过 yt-dlp 提取，不能把视频页面直接交给云端识别。

`doctor` 不会发送网络请求；它能发现依赖或配置缺失，无法证明 Key 有效、模型已开通、Bucket 权限正确或代理可用。真实验证需要一次用户授权的转录，会产生相应的百炼和存储费用。

接口依据（实现时核对于 2026-11-20）：[百炼文件转录 HTTP API](https://help.aliyun.com/en/model-studio/qwen-audio-asr-filetrans-http-api)、[OSS V4 官方实现](https://github.com/aliyun/aliyun-oss-python-sdk/blob/master/oss2/auth.py)。
