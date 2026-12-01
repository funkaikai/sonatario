# 百炼实时转录实施计划

**Goal:** 通过既有录音设备和百炼 API Key 支持边录边转，保留本地音频及定稿。

**Architecture:** 原生 live_asr 模块管理 WebSocket、有限缓存和结果；capture 模块从现有录音回调分流并混合 PCM；前端独立 hook 接收事件，结束时把定稿与原录音保存到同一项目。

**Tech Stack:** Rust、现有 tokio-websockets、cpal、React、Tauri、Vitest。

- [x] 原生协议与会话命令：固定官方地址、凭据复用、认证、task-started/finish、定稿和临时文字、取消及超时。
- [x] 采集分流：有界队列、16k 单声道转换、双声源混合、回调非阻塞，保持原本 WAV 保存。
- [x] 前端实时 hook 和纯 UI：事件归属、状态、录音入口、临时文字与确认文字、录音设置说明。
- [x] 集成原生命令和文件录音完成事件，避免实时完成后再次触发文件转录；沿用 CLI 校对。
- [x] 原生／前端单元及模拟协议测试、TypeScript、实际界面检查、构建打包及签名。

验证：前端 8 文件 56 项、原生协议／混音 24 项、音频恢复 1 项通过，TypeScript 和差异空白检查通过。浏览器演示已核对双音源选择、录音状态、实时正文、停止后项目保存和 CLI 阅读稿。macOS app 构建成功，进行本地 ad-hoc 签名以封装资源。ESLint 在当前 node_modules 中不可用（Command not found），未安装新依赖。真实麦克风／系统声音及百炼付费请求未调用，留给应用内验收。

## 实时连接启动崩溃修复

用户报告开启实时转录后进程收到 SIGABRT。依赖图同时启用了 rustls 的 ring 和 aws-lc-rs，WebSocket 默认 TLS 构造器无法自动选择加密实现并 panic；发布版 `panic = "abort"` 因而直接退出。原协议测试仅使用 `ws://`，没有覆盖生产 `wss://` 路径。

实时模块改为显式构造并传入 TLS connector，为该连接指定 ring、默认安全协议和 WebPKI 根证书，不修改其他客户端的全局实现。TLS 初始化错误沿用可恢复的会话错误。

新增本地 WSS 回归：旧实现稳定复现 CryptoProvider panic；修复后确认客户端发送 TLS 握手，服务端握手中断只返回 `cloud_network`。`cargo test -p vibe --bin vibe cloud_asr --offline` 的 67 项测试通过，其中实时协议／采集 25 项。测试未采集真实声音、读取真实密钥或调用收费服务；真实设备和百炼识别仍需应用内验收。

修复后 `pnpm exec tauri build --bundles app`（含 TypeScript 与前端生产构建）成功；本地 ad-hoc 签名及 `codesign --verify --deep --strict` 通过。产物为 `target/release/bundle/macos/Vibe Qwen.app`，主程序 UUID 为 `E33FB93E-5BEA-34AE-9764-35827A675EA1`，可与修复前崩溃报告中的 `D30A3B09-89B7-33D9-852D-A4980265C5AC` 区分。
