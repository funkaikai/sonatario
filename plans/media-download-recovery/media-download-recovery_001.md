# 下载恢复验证

日期：2026-11-03。运行 `uv run plans/media-download-recovery/media-download-recovery_001.py`，可按 `frontend rust checks` 选择范围。默认测试不联网、不读取浏览器或用户 Cookie。

本次验证：前端全套 42 个文件、302 项测试通过；原生媒体相关 36 项通过，1 项联网测试默认忽略；TypeScript 与差异空白检查通过。显式运行真实 B 站拒绝路径测试通过（11.11 秒）：新下载流程只尝试一次并准确返回 HTTP 412。最后补充的 HTTPS 测试确认非 Secure 导入值也被强制限制为 HTTPS 传输。

`pnpm exec tauri build --bundles app` 成功，产物为 `target/release/bundle/macos/Vibe Qwen.app`。构建保留既有前端大分块提示，不影响本次通过。

## 覆盖范围

- 实际错误样例：B 站 HTTP 412 不被 `Unable to download` 误归为网络问题；连接重置、超时、5xx 有界重试；429 必须有明确且不超过 60 秒的 Retry-After。
- 假下载器进程验证实际尝试次数、2/5 秒等待、412 单次失败、等待取消、静默进程终止、输出上限及 UTF-8。
- 本地凭据测试验证 Netscape 格式、B 站域隔离、HttpOnly、有效期、状态序列化、只读原文件、符号链接拒绝、版本隔离及 0600 临时文件清理。
- 设置界面验证导入、替换、取消、清除、错误脱敏、卸载和状态更新。首页失败任务验证 B 站登录态设置入口。

## 真实平台边界

用户样例 `https://www.bilibili.com/video/BV1ffso6xEyP/` 在本机直连为连接重置，代理路径为 HTTP 412；去除跟踪参数仍为 412。尚未读取或导入用户的真实 Cookie，不能宣称已经解决该视频的登录下载。

原生链路复测可显式设置 `VIBE_MEDIA_TEST_URL`、`VIBE_MEDIA_TEST_YTDLP`、`VIBE_MEDIA_TEST_FFMPEG`，运行 `cargo test -p vibe downloads_and_verifies_real_public_media --offline -- --ignored --nocapture`。如预期为拒绝，可设置 `VIBE_MEDIA_TEST_EXPECT_ERROR='HTTP 412'` 验证最终安全错误；不设置则要求实际下载和音轨校验成功。测试进程的登录态独立于桌面应用，不读取用户文件。

真正的授权下载验收须用户在桌面应用内主动导入文件后，手动重试该任务。通过条件是实际音频下载成功且 FFmpeg 验证存在可解码音轨；Cookie 导入状态本身不等于此项通过。
