# 百炼文件转录说话人分离临时测试

用户要求临时启用说话人分离。当前百炼 Qwen Filetrans 与 Paraformer HTTP 文件接口的官方参数为 `parameters.diarization_enabled`；设置为 `true`，沿用 `channel_id: [0]`，不固定说话人数。只改变新提交的百炼文件任务，不新增界面开关或持久化字段，不改实时转录和其他厂商。

沿用既有 `speaker_id` 解析、项目保存与发言者展示判断。更新实际请求构造测试覆盖三种已支持模型和两种域名，验证参数与异步协议。运行本地 Rust 测试和格式检查，重新构建 macOS 应用并验证本地签名；不读取真实凭据，不执行收费云请求或压测。

官方依据：[Qwen Filetrans HTTP API](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-filetrans-http-api)、[Paraformer HTTP API](https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api)。文档建议开启分离时使用不超过 2 小时的单声道音频；不新增时长拦截或自动切片。
