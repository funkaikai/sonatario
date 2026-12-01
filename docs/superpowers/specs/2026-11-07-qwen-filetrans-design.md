# 百炼 Qwen-Audio 3.1 文件转录

用户要求支持 `qwen-audio-3.1-asr-flash-filetrans`。在已有百炼配置中增加模型选项，复用同一地域的 API Key、私有 OSS 签名音频链接、异步提交与轮询、恢复和结果保存。保持现有默认 `paraformer-v2`；本次继续支持北京地域。

按[官方 HTTP API](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-filetrans-http-api)使用 POST `/api/v1/services/audio/asr/transcription`、Bearer 与 `X-DashScope-Async: enable`。请求为 `model`、`input.file_urls` 和必填 `parameters`（沿用 `channel_id: [0]`）。查询和结果结构与现有适配器一致。仅放行准确模型 ID，不启用热词、方言、上下文或说话人分离等新参数。

界面使用简短名称 `Qwen-Audio 3.1 ASR`，旁边说明其为文件转录并显示完整 API 模型 ID，避免长标识撑开表单。切换模型不要求重新填写已有凭据，不自动更改用户已保存的选择。完成后模型快照与阅读稿沿用现有链路。

验证：原生配置保存与请求／结果协议、前端选择及保留凭据、队列传递和保存模型快照、历史结果显示、恢复记录。测试使用合成凭据和本机 mock；不读取真实凭据或提交收费任务。
