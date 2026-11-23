# 手机实时转录实施计划

**Goal:** 扫码配对后由电脑代理百炼，手机边录音边显示文字。

**Architecture:** 在现有 handoff 增加实时 op，复用 cloud_asr 实时驱动；手机 AudioWorklet 提供 PCM，WASM 双向上传及接收结果。电脑配置和密钥独立保留。

**Tech Stack:** Rust / Tokio / iroh / wasm-bindgen、React、Web Audio AudioWorklet、现有百炼 WSS。

- [x] 百炼实时驱动增加外部 PCM 会话，复用单会话互斥及取消；提供 watch 快照和可关闭输入。
- [x] handoff 实时协议、鉴权后调度、有界 PCM 流、本机 WAV、定稿返回与来源信息。
- [x] WASM 同步上传与接收、手机 AudioWorklet 和实时 UI，保留旧文件协议兼容。
- [x] 桌面手机入口、HTTPS 网页地址配置、百炼提示及项目保存来源信息。
- [x] 合成音频与本地协议测试、桌面及手机类型检查／构建、WASM 构建验证、打包及签名。

验证边界：不读取其他软件凭据，不启动真实麦克风，不调用收费百炼请求，不发布网页；部署地址由用户后续确定。

验证结果：117 项相关测试通过，手机 PWA、WASM 和桌面 App 构建及签名验证通过。
详细命令与真机验收边界见 [验证记录](../../../plans/phone-realtime/phone-realtime_001.md)。
