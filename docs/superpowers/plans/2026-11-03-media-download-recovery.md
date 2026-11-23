# Media Download Recovery Implementation Plan

**Goal:** 分类处理下载失败，以有限重试恢复暂时性网络错误，并提供仅限 B 站的可选会话登录态。

**Architecture:** 原生端负责凭据与下载重试；前端只读取状态并触发原生文件选择。复用 Tauri、tempfile、Tokio 和现有设置组件，不增加依赖。

## Global Constraints

- 保留已有 CLI Agent 与 STT 行为，不记录或传输 Cookie 给 Agent。
- 412/403 不立即自动重试；暂时性错误最多额外两次，等待 2/5 秒，任务保持 30 分钟总上限。
- 凭据只在内存保留到退出，下载用 0600 临时文件，自动清理。
- 新模块保持 700 行以内；现有 media_download.rs 的错误策略移入独立模块，下载生命周期保留原处。

### Task 1: B 站凭据原生模块

Files: create `desktop/src-tauri/src/cmd/media_auth.rs`.

Interfaces: commands `bilibili_auth_status()`, `import_bilibili_cookies(app: AppHandle)`, `clear_bilibili_auth()`, all return `{state: 'missing'|'ready'|'expired', expiresAt?: number}`; import returns `null` on file-picker cancellation. Internal `download_cookies(url: &str, directory: &Path) -> Result<Option<DownloadCookies>>`, exposing `.path()` and `.mark_expired()` for version-safe invalidation. File lifetime owns cleanup.

- [x] Add bounded Netscape parser tests for unrelated sites, domain boundary, HttpOnly, expiry, invalid format and required SESSDATA.
- [x] Implement native picker, in-memory store and restricted temporary download file; test status, cleanup and permissions.

### Task 2: Download classification and retry

Files: create `desktop/src-tauri/src/cmd/media_failure.rs`; modify `media_download.rs`.

Interfaces: `DownloadFailure::classify(output: &str)` exposes stable `.code`, `.message`, `.http_status`, `.retry_delay(retries_used: usize) -> Option<Duration>`, `.auth_expired`. Keep frontend download invocation compatible.

- [x] Test classification precedence, no retry for 412/403, bounded network/5xx retries and optional bounded Retry-After.
- [x] Integrate task-wide deadline, cancellation during backoff, per-attempt bounded output, auth file and sanitized tracing; use fake executables to verify actual retry counts and cancellation.

### Task 3: Settings and frontend commands

Files: create `desktop/src/lib/media-auth.ts`, `desktop/src/pages/settings/sections/media-auth.tsx` with tests; modify transcription settings and browser mocks.

- [x] Display import state, native file selection, replace and clear actions, and exact session-only scope.
- [x] Test import success, cancellation, sanitized error, clear and unmount; mock commands never contain real credentials.
- [x] Add a direct B 站登录态 settings action alongside failed B 站 download if existing navigation supports it.

### Task 4: Integration and validation

Files: `cmd/mod.rs`, `main.rs`, `docs/PRIVACY.md`, README/HOMEPAGE, `plans/media-download-recovery/media-download-recovery_001.py` and `.md`.

- [x] Register commands/modules, update privacy and product documentation.
- [x] Run focused native/frontend tests, TypeScript checks, diff whitespace checks and desktop bundle build.
- [x] Retest user URL without credentials, record actual error classification, and explicitly record authenticated download as pending user-provided session.

验证结果见 `plans/media-download-recovery/media-download-recovery_001.md`；桌面包已构建至 `target/release/bundle/macos/Vibe Qwen.app`。真实 Cookie 下载未执行，需要用户主动授权导入后验证。
