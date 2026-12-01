# 显式本机代理下载实测

本轮用户指定强制使用 HTTP 代理 `http://127.0.0.1:7890`，并提供 B 站 `BV16Mtt6UE1K` 和 YouTube `Vs_MXCT5yQM` 两个测试链接。原始 B 站链接和两条规范链接已保存在 `bilibili-proxy-test-2026-11-05.json`。

## 当前应用的证据

修改前 `media_download.rs` 没有显式 `--proxy`，依赖 yt-dlp 自行选择系统或环境代理。不能据此断定之前完全没走代理。

11 月 5 日 22:35:01（北京时间）的 B 站失败日志为 `authenticated=true, phase=downloading, code=download_failed, exit_code=1`。22:42:28 的另一平台失败同样在 `downloading` 阶段，无 Cookie。原日志未记录具体网络错误。

`127.0.0.1:7890` 当前由 ClashX 监听。实测使用应用数据目录中的 `yt-dlp_macos`（版本 `2026.10.26`），使用应用一致的 `bestaudio/best -x --audio-format m4a` 和包内 FFmpeg。通过命令参数显式指定代理，并清除环境中所有 `*_proxy` 项；没有直连回退或取消 TLS 证书验证。

Cookie 来自用户此前明确提供的本人授权文件，仅在临时目录生成 B 站域名快照，权限 0600；测试结束删除，不修改用户原件。YouTube 不携带 B 站 Cookie。进程原始输出只在测试进程内分析，不落盘，不输出 Cookie 或签名媒体 URL。

## 结果

| 视频 | 请求方式 | 结果 | 耗时 |
| --- | --- | --- | --- |
| B 站 BV16Mtt6UE1K | 显式代理，默认 HTTP 客户端，携带 Cookie | 媒体下载阶段 `SSL: UNEXPECTED_EOF_WHILE_READING`，无 HTTP 412/429 | 24.50 秒 |
| YouTube Vs_MXCT5yQM | 显式代理，默认 HTTP 客户端，无 Cookie | 完整音轨 93,423,214 字节，FFmpeg 全量解码通过 | 109.25 秒 |
| B 站 BV16Mtt6UE1K | 同代理与 Cookie，yt-dlp 官方 urllib 兼容选项 | 媒体下载阶段 `Connection reset` | 31.55 秒 |
| B 站 BV16Mtt6UE1K | 同代理与 Cookie，yt-dlp 官方 curl 外部下载器 | 到达媒体下载阶段，退出码 1，未生成音轨 | 19.61 秒 |

最后一次返回的 CDN 主机为 `upos-sz-mirrorcosov.bilivideo.com`。只记录主机名，不保留媒体路径或签名参数。curl 对照未采集到可确认的固定错误分类，因此不将其当作某一 TLS 错误的证明。

结论：强制指定本机代理足以完成本次 YouTube 下载；B 站仍失败，已排除“没有显式指定代理参数”作为本次测试的解释。EOF/连接重置说明连接提前断开，单凭客户端输出不能确定断开方是本机代理、上游线路还是媒体 CDN，也不能把代理规则模式下的最终出口视作已经验证。

## 实现和验证

- B 站与 YouTube 的 yt-dlp 子进程显式传入 `--proxy http://127.0.0.1:7890`，移除子进程的 `no_proxy` / `NO_PROXY`。本机代理不可用时失败，不自动改走直连。
- 保留其余平台的既有代理选择。日志增加固定 `proxy_mode`，YouTube 独立显示为 `platform=youtube`。
- 对真实出现的 SSL EOF 返回 `network_tls_eof` 与准确中文提示，不因该错误清除 Cookie，不自动重复此请求。
- `cargo test -p vibe cmd::media --offline`：46 项通过，1 项需要显式提供真实媒体的测试默认忽略。
- Rust 格式检查、`git diff --check` 通过；本轮未引入依赖。
- `pnpm exec tauri build --bundles app` 成功，前端 TypeScript 和 Vite 构建通过；应用包按现有 entitlements 本地签名后，通过 `codesign --verify --deep --strict`。构建产物为 `target/release/bundle/macos/Vibe Qwen.app`。
- 保留当前运行进程以免中断用户任务或清除会话 Cookie。显式代理和新错误提示需完全退出后重新打开构建产物才会生效；B 站登录态设计为仅保留在本次会话中，重启后需重新导入。

可重放命令（Cookie 路径由使用者明确提供）：

```sh
uv run plans/media-download-recovery/bilibili_proxy_probe.py --cookies /path/to/authorized-cookies.txt
uv run plans/media-download-recovery/bilibili_proxy_probe.py --url 'https://www.youtube.com/watch?v=Vs_MXCT5yQM'
```

临时音轨在验证后自动删除。urllib/curl 对照选项只用于诊断，没有改为应用的默认下载器。
