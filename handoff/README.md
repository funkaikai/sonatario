# Sonatario 手机接力

手机扫码配对电脑后，通过 [iroh](https://iroh.computer) 加密连接发送麦克风音频，
电脑调用阿里云百炼实时识别，再把文字返回手机。连接可能经过 iroh 中继；
百炼 API Key 仅保留在电脑，实时流程无需 OSS。电脑必须保持运行并联网。

| Directory | What it is                                                                 |
| --------- | -------------------------------------------------------------------------- |
| `pwa/`    | 手机网页，React + Vite，可部署到自己的 HTTPS 静态站点或子目录。 |
| `wasm/`   | The iroh client the PWA runs, compiled to wasm. `chore phone-wasm` emits the bindings into `pwa/public/wasm/`. |
| `probe/`  | A CLI that impersonates the phone, for testing the desktop side without one. |

The desktop half lives in `desktop/src-tauri`.

手机网页名称统一为 Sonatario；协议标识、配对凭据键名与浏览器数据库继续保留旧值，
确保既有安装和已配对设备可以继续使用。缓存版本更新为 `sonatario-phone-v4` 以刷新名称和图标，
不会清除配对凭据或数据库。已有部署域名与 `/vibe/phone/` 子目录也保持兼容。

## Working on it

```sh
chore phone         # build the wasm, then run the PWA on http://localhost:8088
chore phone-tunnel  # explicitly start a temporary HTTPS tunnel for a real phone
chore phone-probe '<pairing-url>' server/fixtures/single.wav
chore phone-caps '<pairing-url>'
```

The pairing URL comes from Sonatario → Settings → Phone.

## 实时转录与部署

1. 在电脑的「设置 → 转录 → 阿里云百炼」保存北京地域 API Key。实时模型固定为
   `qwen-audio-3.1-asr-flash-streaming`，独立于文件模型和本地 Qwen 选择。
2. 构建并部署 `pwa/dist/` 的全部文件（含 `wasm/` 和 `pcm-worklet.js`）。
   默认使用相对资源路径；子目录地址请配置为对应目录。需要正常的 HTTPS、
   JavaScript / WASM MIME 类型和浏览器 WebSocket 网络访问。无需把云凭据放到网页。
3. 在「设置 → 手机」填写部署后的 HTTPS 网页地址，再开启手机录音、显示二维码。
   也可通过 `VIBE_PWA_ORIGIN` 环境变量或构建默认值设置地址；运行环境优先。
   没有地址时不会使用上游网站生成可误导的二维码。
4. 手机用 Safari / Chrome 扫码，允许麦克风后点击开始。单次最多 60 分钟，
   停止后等待最后一句返回，可复制定稿；录音与实际模型来源会按桌面保存项目设置保留。

电脑与手机共享一条百炼实时会话名额。电脑正在实时录音时，手机会收到忙碌提示。
切换后台会尝试停止并收尾；锁屏或浏览器被系统挂起可能使连接中断。
手机不持久保存录音，失败后保留当前页面收到的定稿，电脑保留已收到的音频及定稿。
失败不会自动重连、重放音频或提交文件任务。旧版桌面仍使用原有文件录音流程。

常规手工构建需要 Rust 的 `wasm32-unknown-unknown` target 和与 Cargo.toml
一致的 `wasm-bindgen-cli`（当前 `0.2.122`）：

```sh
cargo build --manifest-path handoff/wasm/Cargo.toml --target wasm32-unknown-unknown --release
wasm-bindgen handoff/wasm/target/wasm32-unknown-unknown/release/handoff_wasm.wasm \
  --target web --out-dir handoff/pwa/public/wasm --out-name handoff_wasm
pnpm --dir handoff/pwa install --frozen-lockfile
pnpm --dir handoff/pwa build
pnpm --dir handoff/pwa preview --host 127.0.0.1
```

`http://localhost:8088` 仅用于电脑浏览器本地验证，手机的 localhost 指手机自身。
普通局域网 HTTP 地址不满足浏览器麦克风的安全上下文要求。
2026-11-19 的 Sonatario 品牌版本已部署到 <https://vibe-phone-web-pages.pages.dev>，
当前手机地址为 <https://sonatario.funnykaikaidsh.top>。新自定义域已在 Cloudflare 显示活动、SSL 已启用，
且 Chrome 可正常打开配对首页。本机 Sonatario 的手机网页地址已同步保存，手机连接开关恢复开启。
旧 <https://vibe.funnykaikaidsh.top> 保留，已有设备记录未撤销。浏览器配对数据按域名隔离，
手机首次使用新域名需要重新扫码；仍使用旧地址的手机可继续沿用原配对。
已验证线上名称、图标与安装清单；本轮未执行真机麦克风或付费百炼联调。

## 验证

```sh
cargo test -p vibe --bin vibe handoff --offline
cargo test -p vibe --bin vibe cloud_asr::live --offline
pnpm --dir handoff/pwa test
pnpm --dir handoff/pwa build
pnpm --dir desktop test src/pages/settings/sections/phone.test.tsx src/components/handoff-transcript-saver.test.tsx
```

自动测试使用合成 PCM、本地 WebSocket 和模拟浏览器采集，覆盖定稿/临时文字、
停止尾音、取消释放、背压、超时和来源保存；不使用真实麦克风或收费 API。

## Paired devices

Scanning a QR exchanges its one-use invitation for a separate credential on the
phone. Sonatario saves the device name, pairing date, ID, and a hash of that credential
in `handoff.pairing` in `app_config.json`. The browser keeps the credential in its
local storage. Device names describe the browser/platform, not the hardware's
private device name; separate browser profiles are separate devices.

The Phone settings page lists saved devices even when phone recordings are off.
Revoking a device blocks its future requests and interrupts its active handoff.
Refreshing the QR only replaces the invitation; other paired devices keep access.
A successful pairing consumes the invitation and returns settings to the device
list. Pairing survives app and phone browser restarts.

The updated PWA also supports older desktops: it uses the shared token only when
the desktop explicitly rejects the new pair operation and then authenticates a
capabilities request. It upgrades to a device credential when the desktop updates.
The PWA and wasm bundle must ship with the desktop protocol change. Older clients
that only send the QR token must update before pairing. The previous shared token
is migrated as an invitation; after one phone uses it, other old phones need to
scan a fresh QR.

Wire addition: `op: "pair"` sends `{token, deviceToken, deviceName}` and receives
`{type: "paired", deviceId}`. Both tokens are 32 hex characters. The phone saves
its random `deviceToken` **before** sending, then uses it as `token` for capabilities
and transcription. Repeating the pair request with the same authorized credential
returns the same device, making a lost response recoverable. A consumed invitation
cannot enroll another credential. A revoked credential cannot retry enrollment
without a new invitation.

For the native probe, add `--pair` when supplying an invitation. It enrolls a
visible “Handoff probe” device, which can be revoked from Phone settings. Optionally
pass `--device-token` with a random 32-hex credential to reuse it later through
`--peer <endpoint-id>:<device-token>` without `--pair`.
