# Sonatario 品牌构建与发布

macOS 桌面、官网与手机网页统一使用 `design/sonatario/wordmark-study/` 的 B 版：首字母大写的黑色字标、暖白底黑色 S 图标；深色界面使用同款反白字标。
`scripts/apply_sonatario_brand.py` 生成对应资产，并调用 Tauri 生成各平台原生图标。

```sh
uv run scripts/apply_sonatario_brand.py
pnpm --dir desktop exec tauri build --bundles app
pnpm --dir website build
```

仅更新 macOS 品牌资源时，运行 `uv run --no-project python scripts/apply_sonatario_brand.py --desktop-only`，无需安装图像处理依赖。

手机网页首次构建或修改 Rust 代码时还需要重建 WASM；步骤见 `handoff/README.md`。仅替换品牌资源可复用已构建 WASM。部署上传 `website/dist`、
`handoff/pwa/dist` 各自的内容，不能把两个产物混在同一站点根目录。

## 兼容性

- 当前可见品牌、应用包、进程、通知、窗口、菜单、字标、各平台图标及网页元信息使用 Sonatario。
- bundle id `com.funkaikai.vibe-qwen`、配置键、`.vibe.json` 格式和配对协议保持兼容。
- 新安装默认目录为 `Documents/Sonatario`；存在旧 `Documents/Vibe Qwen` 时继续沿用，不移动文稿。
- 支持 `sonatario://` 和既有深链接。上游 Vibe 署名及真实仓库、模型下载 URL 保持原值。
- ad-hoc 签名变化可能触发 macOS 重新请求文稿、麦克风或屏幕录音权限。由系统正常授权，
  不迁移或绕过 TCC。历史目录读取失败时显示提示，回到窗口或点击“重新读取”后重试。

## 2026-11-19 初次命名与域名迁移记录

以下为初次品牌与域名发布记录；当前 B 版上传包见文末「网页 B 版替换验收」。

| 检查 | 结果 |
| --- | --- |
| 桌面前端 | 100 个测试文件、1196 项通过 |
| 原生 Rust | 299 项通过、6 项忽略；使用 `cargo test -p vibe -- --test-threads=4` |
| 官网 | 构建成功、2 项测试通过 |
| 手机网页 | 构建成功、32 项测试通过 |
| 手机 WASM | wasm-bindgen 0.2.122；优化后模块可解析，含 `handoffclient_start_realtime` 导出 |
| 品牌图标 | 三个前端中的原图均与指定 PNG SHA256 一致；生成 48 个原生 PNG |

WASM SHA256：`e413dc8ce110d42e3aa6c1fdea158f6b6a28493bf2632d4af9d12a01a85deb40`。

官网已通过 Chrome Direct Upload 发布到新 `sonatario` 项目，当前生产地址
<https://sonatario.pages.dev>。新域名的首页、文档、隐私页已核验，分享图片元信息同步更新。
上传包为 `target/release/bundle/web/sonatario-domain-20261119.zip`，SHA256 为
`74305f315d0d1bcc6eff31ed2e2c238c0b74a9bd4d1bdfecb61eb46c10dadbd8`。
原 `vibe-qwen` 项目及 <https://vibe-qwen.pages.dev> 保留；旧部署 ID 为
`324b8681-732b-4384-939f-f22d87ae57d3`，已核验浅色/深色主题与新字标。

macOS 应用输出为 `target/release/bundle/macos/Sonatario.app`。
可传递归档为 `target/release/bundle/macos/Sonatario.app.zip`（保留应用包元数据）。
本机构建采用 ad-hoc 签名；尚无 Developer ID 公证、公开安装包或自动更新渠道。
本轮不调用真实收费云端识别或麦克风录音。

手机端上传包为 `target/release/bundle/web/sonatario-phone-20261119.zip`，内含重新编译的 WASM 与新版图标，
SHA256 为 `6cf0e545167356c7348620493ffb2e5e9e7df366041e7d2eafc486057a4b77bd`。
已通过 Chrome Direct Upload 发布到既有 `vibe-phone-web-pages` 项目，部署 ID
`2fba7273-5a7f-4539-a501-d14404ab9388`。生产地址 <https://vibe-phone-web-pages.pages.dev>
与已有自定义域名 <https://vibe.funnykaikaidsh.top> 均已显示 Sonatario。
当前手机地址改为 <https://sonatario.funnykaikaidsh.top>，CNAME 指向同一 Pages 项目。
Cloudflare 已显示活动和 SSL 已启用，Chrome 可正常打开新域名配对首页。
本机桌面应用的手机网页地址已更新并恢复手机连接开关；已有设备记录未撤销。
浏览器配对数据按域名隔离，首次使用新域名需重新扫码；旧地址仍可沿用原配对。
已核验标题、应用图标、安装清单及刷新后的缓存更新；配对键与数据未清除。
最终应用包已构建并校验签名；`/Applications/Sonatario.app` 已更新到包含目录读取提示的最终构建，
安装目录与构建产物的可执行文件 SHA256 一致。已实际启动并核验窗口、菜单和字标；
macOS 文稿权限恢复后，原有最近记录正常显示，原文稿的阅读稿可正常打开。

验收截图保存在 `design/sonatario/sonatario-live-home.jpg`、`sonatario-phone-live.jpg`
和 `sonatario-native-final.jpg`。
新域名验收截图为 `design/sonatario/sonatario-domain-home.jpg`、
`sonatario-domain-phone.jpg` 和 `sonatario-domain-cloudflare.jpg`。


## macOS B 版替换验收

2026-11-19 按用户最新选择，macOS 应用改用 `wordmark-study` 的 B 版原始素材：
暖白底黑色 S 图标、首字母大写的 Sonatario 字标，深色界面使用同款反白字标。
侧栏、应用 favicon、托盘默认图标、会议提示及听写浮窗均使用本版素材。
`--desktop-only` 可独立重建桌面资源；ICNS 校验按各尺寸图像比较，允许容器记录顺序变化。

已通过 TypeScript / Vite 与 Tauri 应用构建、原始 SVG 路径及 PNG 一致性校验、
各尺寸原生图标校验和 `codesign --verify --deep --strict`。
已更新 `/Applications/Sonatario.app` 并重新启动，实际核验侧栏字标及原有最近记录正常显示。
交付归档为 `target/release/bundle/macos/Sonatario.app.zip`。
更新前的应用备份为 `target/release/bundle/backups/Sonatario-before-b-20261119-161701.app.zip`。

## 网页 B 版替换验收

2026-11-19 官网导航、页脚、演示窗口、favicon、分享图、手机网页及安装清单图标全部改为原始 B 版素材。
三个前端的原始应用 PNG 与 `sonatario-b-app-icon.png` 字节一致，黑白字标保留对应原始 SVG 路径，只裁去空白。
原生各平台图标已全量生成；会议提示与听写浮窗共享的 `design/logo.svg` 也同步替换。

已通过官网和手机网页的 TypeScript / Vite 构建，官网现有 2 项测试及手机现有 32 项测试通过。
Cloudflare 操作全部通过 Chrome Direct Upload 完成，以下项目均显示发布成功：

| 项目 | 生产地址 | B 版发布记录 |
| --- | --- | --- |
| sonatario | <https://sonatario.pages.dev> | `f0d952e0-eb12-45f1-9e16-da24f5b3e055` |
| vibe-qwen | <https://vibe-qwen.pages.dev> | `583de9bb-3419-49b7-a58f-03efd47ffc17` |
| vibe-phone-web-pages | <https://sonatario.funnykaikaidsh.top> | 已发布 v6 缓存修正版；既有自定义域名及 Pages 域名共用本部署 |

官网当前上传包为 `target/release/bundle/web/sonatario-black-b-website-20261119.zip`，
SHA256 为 `ef6b80d4ee08e37e5bfe3b35bffaffe040ca994bf142220a6eaf7f52227e4b32`。
手机当前上传包为 `target/release/bundle/web/sonatario-black-b-phone-v6-20261119.zip`，
SHA256 为 `da7060914c59ae14e4d44aeeb89e31dc54ce7897f7866a93ea453ffa52752aeb`。

手机端 Service Worker 缓存升级为 `sonatario-phone-v6`，品牌资源 URL 增加 `brand=black-b` 版本标记，
避免已打开页面及浏览器图片缓存继续显示旧紫色 S。已在原有手机自定义域名刷新，核验黑色 S 与新版 JS 加载成功。
配对凭据和 IndexedDB 未清除。

Chrome 实际验收官网导航、页脚、演示窗口、深色反白字标、旧官网和手机首页；
截图为 `design/sonatario/sonatario-black-b-live.jpg`、`sonatario-black-b-dark-live.jpg`、`sonatario-black-b-footer-live.jpg`。
本会话再次执行 `codesign --verify --deep --strict /Applications/Sonatario.app` 通过，
本机应用与交付应用可执行文件 SHA256 均为 `4b6bad896075beea93d1017fb270b91f5e2783bf665cdd0d33869c40d01319e1`。
