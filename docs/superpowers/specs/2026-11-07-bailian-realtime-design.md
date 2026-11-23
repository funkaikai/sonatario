# 百炼实时录音转录

## 已确定范围

仅阿里云百炼；用户已确认麦克风和系统声音可单选或同时采集。新增首页实时转录入口，不替代文件转录。录音设置仍管理会议提醒、快捷键和权限，增加实时模式开关与说明。

## 流程

1. 用户开启实时转录（默认关闭），复用应用已保存的北京百炼 API Key 和 Workspace ID。模型固定 `qwen-audio-3.1-asr-flash-streaming`，独立于文件模型选择。
2. 开始录音时先建立认证 WebSocket 并等待 task-started，之后启动既有本地录音。麦克风／系统音频混合为 16kHz、16bit、单声道 PCM 后发送。
3. 服务端中间结果单独展示，可被修订；sentence_end 定稿才纳入已确认片段。帧队列有界，采集回调不等待网络；溢出时明确终止云转录，不静默丢失音频。
4. 停止时先停采集，发送剩余 PCM 和 finish-task，等待最终结果；保存本地录音与确认正文到同一项目，并提供已有 CLI 校对。失败保留本地录音和确认正文，提示可对录音重新发起文件转录，不自动重传计费。
5. 实时音频直接发送百炼，不依赖 OSS，不把 API Key 返回前端，不记录音频、正文或密钥到日志。

## IPC 契约

- `aliyun_realtime_start({ options: { sessionId: string, language?: string } }) -> void`：固定模型，连接和 task-started 完成后返回。
- `aliyun_realtime_finish({ sessionId: string }) -> { segments: Segment[], error?: string }`：停止后的有限等待，超时返回已确认文字和错误。
- `aliyun_realtime_abort({ sessionId: string }) -> void`：取消准备阶段或页面卸载；不自动重启。
- 主窗口事件 `aliyun_realtime`：`{ sessionId, stage, segments, partial, error? }`，stage 为 connecting/listening/finalizing/completed/error。
- `start_record` 增加可选 `realtimeSessionId`，默认无值保持本地录音行为。Rust capture tap 由实时模块注册，采集回调仅调用 `AudioTap::push<T>(&[T])`。

## 验证

模拟 WebSocket 握手／认证／任务启动、临时结果替换、定稿去重、结束尾句、断流、超时、超量与取消；采样重采样和双声源混音测试；前端录音结束保存和异常保留测试。真实麦克风、系统权限与付费模型联调分开报告，不在开发验证中主动采集用户环境声音。

官方协议：https://help.aliyun.com/en/model-studio/qwen-audio-asr-streaming-websocket-api
客户端：https://help.aliyun.com/en/model-studio/qwen-audio-asr-streaming-client-events
服务端：https://help.aliyun.com/en/model-studio/qwen-audio-asr-streaming-server-events
