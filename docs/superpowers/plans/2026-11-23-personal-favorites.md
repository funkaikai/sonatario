# Personal Favorites Implementation Plan

**Goal:** 本人 B 站、YouTube、抖音收藏清单可在 Sonatario 选择后批量转录。

**Architecture:** 新建独立 native favorites 模块和类型明确的 IPC。前端复用现有媒体输入与转录队列，扩展收藏来源 metadata，不改变旧合集语义。

**Tech Stack:** 现有 Rust/Tauri、reqwest、yt-dlp、React、Vitest；不新增依赖。

## Global Constraints

- 凭据保存在本机 native 私有目录，前端仅状态；不调用外部 Skill。
- 同步不转录；最多一次选择 20 条，失败保留缓存。
- B 站、YouTube、抖音分别隔离账号、来源和登录。
- 文件最多 700 行；共享注册文件仅协调者修改。

## Task 1: Native credentials and platform adapters

- [x] 创建 `desktop/src-tauri/src/favorites/{types,storage,auth,platforms,bilibili,youtube,douyin}.rs`。
- [x] 以固定域名、限定 Cookie、大小/超时/分页上限实现本人目录和条目读取。
- [x] 夹具检查字段、拒绝异常 URL 和跨平台 Cookie；临时文件 0600，错误不含原始响应。

## Task 2: Durable catalog and commands

- [x] 创建 `favorites/{mod,catalog,commands}.rs`，按账号与目录合并快照，首次同步基线、失败保留、条目状态持久化。
- [x] 主程序注册 commands；媒体下载和字幕读取接入三平台登录态。
- [x] Rust 验证缓存合并、账号替换、重复项、退出与重新连接。

## Task 3: Settings and favorites inbox

- [x] 创建 `desktop/src/lib/favorites.ts`、设置“收藏来源”页面和主页面收藏弹层。
- [x] 最近记录入口显示新增数量，启用来源在启动时同步，异常可单独重试。
- [x] 验证选择限制、未连接提示、失败数据保留与不自动转录。

## Task 4: Transcription and grouping integration

- [x] `use-media-composer.ts` 增加接收已选收藏的提交入口，冻结模型与参数。
- [x] `media-collection.ts` 扩展收藏 membership，保留旧格式读取；队列关联完成状态。
- [x] 相关 Vitest、TypeScript、ESLint、Rust 测试与 app 构建；真实账号验证列明未覆盖项。


## Validation

- Native: `cargo test -p vibe --no-default-features -- --test-threads=1`：380 passed, 8 ignored。默认并行时 4 个既有进程时序测试失败，串行全通过；未修改无关测试逻辑。
- Favorites native: 29 passed。覆盖认证、持久化、目录与条目规范化、同步合并及账号隔离。
- Frontend: 95 个相关回归测试通过；新增收藏相关 15 个测试在最终 UI 调整后再次通过。TypeScript 与改动文件 ESLint 检查通过。
- 已生成本地 macOS app，最终打包和签名结果补记在下方。
- 未执行真实账号登录/私人收藏同步，也未调用云端 STT 或 CLI。平台账号验收按 `docs/PERSONAL_FAVORITES.md`。

## Final implementation notes

- 收藏分组使用独立来源标识，保留旧 B 站合集字段兼容；账号摘要截取 24 位用于分组命名空间，确保最长 YouTube 列表 ID 也符合现有 160 字符分组限制。
- 收藏面板每次渲染 100 条，点击继续显示；同步完整缓存每来源最多 1000 条。
- Cookie 摘要仅用于账号隔离；原始登录态保留 native 私有存储中，不进入应用资源。

- 最终 `CARGO_NET_OFFLINE=true pnpm exec tauri build --bundles app --config src-tauri/tauri.macos.conf.json` 成功，生成 `target/release/bundle/macos/Sonatario.app`。保留已有 Vite chunk size 提示。
- App 与三个内嵌可执行文件完成本机 ad-hoc 签名，`codesign --verify --deep --strict` 通过。未覆盖或启动用户已安装的应用。
- 额外合成下载测试通过，验证应用登录态只通过临时文件路径传入 yt-dlp，命令参数不包含 Cookie 内容。
