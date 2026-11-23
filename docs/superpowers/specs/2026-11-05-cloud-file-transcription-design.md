# 四家云端文件转录接入设计

状态：用户于 2026-11-05 回复“继续”，批准设计并进入实现。

## 已确认的需求

- 接入阿里云百炼、火山引擎豆包、腾讯云、科大讯飞的语音转录 API。
- 首阶段只做录音文件／音视频文件转录，暂不做录音过程中的实时识别。
- 用户明确表示不关心逐步看到文字，因此整份文件提交，任务完成后统一展示结果。不为了制造逐步显示而切片，不用实时接口模拟文件识别。
- 用户接受配置私有 OSS／TOS，由软件自动上传并生成短期签名 URL。
- 文件转录继续使用现有项目保存、编辑、播放、导出及转录完成后的 Agent CLI 校对整理。

## 方案选择

采用“Rust 原生统一文件任务 + 四家独立适配器 + 共享私有对象存储”。前端负责配置和状态展示；密钥、上传、签名、云端提交和查询均在 Rust 执行。

比较过另外两条路径：只接各厂商极速／临时上传接口，可减少存储配置，但文件限制和开通条件不一致，豆包极速版新用户还需申请；将文件分段喂给实时接口，会引入边界、重复文本和处理速率问题，且不符合用户最新需求。因此首阶段默认使用正式整文件 API。

```mermaid
flowchart TD
    Input[本地文件或已下载音视频] --> Queue[现有文件任务队列]
    Queue --> Choice{所选转录引擎}
    Choice --> Local[现有本地 Qwen / Whisper]
    Choice --> Prepare[Rust 校验并准备音轨]
    Prepare --> Upload[私有 OSS / TOS 上传并签名]
    Prepare --> Direct[讯飞直接上传 / 腾讯小文件直传]
    Upload --> Provider[百炼 / 豆包 / 腾讯文件 API]
    Direct --> Provider2[讯飞 / 腾讯文件 API]
    Provider --> Poll[按任务 ID 查询]
    Provider2 --> Poll
    Poll --> Result[转换为项目现有 Transcript]
    Local --> Result
    Result --> Save[保存项目与导出]
    Result --> Proofread[既有 Agent CLI 校对整理]
```

## 默认产品与协议

| 服务 | 首阶段接口 | 认证与配置 | 文件入口 | 返回方式 |
| --- | --- | --- | --- | --- |
| 阿里云百炼 | Paraformer 文件识别，默认 `paraformer-v2` | API Key、北京地域；可填 Workspace ID 使用专属域名 | 音频 HTTPS URL | 提交任务、查询、取回结果 JSON |
| 火山引擎豆包 | 录音文件识别模型 2.0 标准版 | API Key、资源 ID `volc.seedasr.auc` | 音频 HTTPS URL | 提交／查询；检查响应头业务状态 |
| 腾讯云 | 标准录音文件识别 `CreateRecTask` | SecretId、SecretKey；可选 Region；默认 `16k_zh_en_2.0` | 原始音频 ≤5 MB 可 Base64；否则 HTTPS URL | `DescribeTaskStatus` 查询完整结果 |
| 讯飞 | 录音文件转写大模型 v2 | AppID、APIKey、APISecret，需开通该服务 | 二进制音频直接上传 | `orderId` 查询完整结果 |

阿里云选择 Paraformer 是为了首批使用已核实、含句子时间戳的稳定文件协议，并不等于调用文本 LLM。其文件模型后续可通过能力表扩展。豆包不将需要额外开通的极速 Base64 上传作为默认能力。腾讯不要求 APPID，因为标准异步接口使用 SecretId／SecretKey，APPID 是另一套实时／Flash 协议的字段。

每家提供明确模型选择与语言提示。语种由所选云端模型控制，首期不沿用本地 Language 选项；腾讯不能发送不存在的通用 Language 字段。首批以中文／中英混合路径为主，其他语言只呈现适配器明确支持的模型选项。云端不沿用本地专属 GPU、VAD 模型文件、翻译、采样策略等参数。

### 官方接口及限制

- 百炼：`POST https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription`，带 `Authorization: Bearer ...` 与 `X-DashScope-Async: enable`。建议的新域名为 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com`；旧域名仍可用。任务查询默认使用当前官方用户指南及 SDK 的 `GET /api/v1/tasks/{task_id}`。Paraformer API 页面与用户指南对查询方法存在 POST／GET 不一致，不能据此断言按域名区分；仅在查询明确返回 HTTP 405 时尝试无副作用的 POST 查询，不对认证失败或任务提交做此回退，mock 测试固定这一边界。结果句子 `begin_time/end_time` 为毫秒。上限 2 GB／12 小时，以提交时模型规则为准。
- 豆包：`POST https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit` 与 `/query`。`X-Api-Key`、`X-Api-Resource-Id`、`X-Api-Request-Id`，提交额外 `X-Api-Sequence: -1`。查询 body `{}`。业务 `20000001/20000002/20000000` 分别为处理中／排队／成功；句子时间毫秒。标准版上限 512 MB／5 小时。
- 腾讯：`POST https://asr.tencentcloudapi.com/`，API Version `2019-06-14`，TC3-HMAC-SHA256。标准任务使用 `SourceType=0, Url=...`；小文件可 `SourceType=1, Data, DataLen`。`ResTextFormat=2` 用于默认中英模型。公网 URL 上限 1 GB／5 小时，Base64 原始文件 ≤5 MB。`Status=0/1/2/3` 为等待／执行／完成／失败。
- 讯飞：`POST https://office-api-ist-dx.iflyaisol.com/v2/upload`，音频直接放 body；`/v2/getResult` 轮询，body `{}`，`resultType=transfer`。query 排序编码后 HMAC-SHA1／Base64，signature 放 header；查询更新时间且保留上传时 signatureRandom。支持 500 MB／5 小时。`status=0/3/4/-1` 为创建／处理／完成／失败。

限制在本机提取音轨后、上传前校验；超过所选服务上限直接说明限制，不悄悄切片或换服务。平台原视频播放链接不等于 ASR 音频 URL；分享链接仍先经过现有解析、下载和音轨校验，再上传所选服务。

## 音轨准备

复用包内 FFmpeg，准备单声道 16 kHz MP3（建议 64 kbps），避免给讯飞提交其文件接口未列出的 M4A，也避免长 WAV 带来的大小问题。不裁剪有效内容、不静音、不依赖外部模型下载。

以解码的实际采样数量计算时长；不只相信扩展名或容器声明。转码有任务超时、输出大小上限、取消和子进程退出清理。临时文件保存在任务目录，成功或失败后清理。

## 私有对象存储

设置中增加一个共享的“云转录临时存储”配置，类型为 OSS 或 TOS；可供百炼、豆包及腾讯长文件共用，不要求为每家单独建桶。

字段：存储类型、Region、官方 HTTPS Endpoint、Bucket、应用对象前缀、AccessKeyId／SecretAccessKey、可选 STS Token。Endpoint 限定官方公共域名与符合地域的 HTTPS 地址，禁止内网地址、URL 凭据和任意重定向携带认证。

由 Rust 使用官方 OSS V4／TOS V4 签名完成 PUT、签发 GET URL 和 DELETE。读取音频使用流式上传，避免把长文件整份载入内存。签名 URL 覆盖排队与取文件窗口，默认 24 小时；不可使用公开读 Bucket 替代私有存储授权。跨厂商读取是根据各 ASR 接受可公网下载 URL 的约束做出的设计，仍需真实凭据联调验证。

对象名采用应用前缀与随机任务 UUID，不含原始文件名。只清理由本应用在指定前缀下创建、并在本地清理清单登记的对象；不做 Bucket 遍历删除。

任务终态后删除对象。用户取消但任务可能已被云端受理时，不立即删掉它尚可能需要下载的音频；记录待清理状态，终态或最长保留窗口后处理。设置说明配置 Bucket 生命周期（建议 2 天）作为软件退出、断网、凭据过期后的最终清理保障；签名 URL 过期不等于对象已删除。

## 设置与界面

- 在“设置 → 转录”增加“转录服务”：本地、百炼、豆包、腾讯、讯飞。
- 每家显示自身需要的凭据、可用文件模型、配置状态及保存按钮。字段留空保留已保存密钥，支持明确清除；状态读取不返回密钥值。
- 首页现有模型选择器增加云端分组，选中云服务后无需本地权重；文件提交、重转录、录音后转录均使用所选文件服务。
- 保留已有录音行为：先录成本地文件，录音结束后按既有开关选择是否提交文件转录；不在录音时发送实时音频。
- 展示“准备音频／上传／排队／识别／获取结果／完成”。只有可计量的上传字节显示百分比；云端排队识别显示不确定进度，不伪造识别百分比。
- 普通提问及文稿校对继续使用 CLI Agent。云 ASR 设置与“AI 助手”的 CLI 配置分开。
- 默认仍使用用户现有本地选择，只有显式选择云服务后才发送音频；设置和任务界面简明说明音频会交给哪个服务，及可能产生服务／存储费用。

## 原生模块与任务边界

新增 `desktop/src-tauri/src/cloud_asr/`，按以下责任拆分，每文件不超过项目约定的 700 行：

- `types.rs`：服务 ID、公开配置、凭据写入请求、任务阶段、结果和错误。
- `credentials.rs`：应用专用密钥文件与校验；0600 文件／0700 目录、原子写入、拒绝符号链接。普通设置 JSON 只保存服务选择、模型及公开字段。
- `task.rs`：任务注册、取消、超时、进度、晚到结果隔离。
- `audio.rs`：FFmpeg 转码与时长、格式、大小校验。
- `storage/`：OSS／TOS 签名、流式上传、预签名 URL、受限清理。
- `providers/aliyun.rs`、`volcengine.rs`、`tencent.rs`、`iflytek.rs`：每家独立协议，转换为统一 Transcript。
- `commands.rs`：前端配置与任务 IPC。云端新增命令，不改变本地 `transcribe` 的既有入参。

新增前端 `lib/cloud-asr.ts` 和设置组件；在现有文件队列中按任务快照分流本地／云端。队列启动后固定本批次服务、模型和公开参数，设置页后续修改不改变在途任务。密钥在原生侧按任务取得快照，不通过前端状态或 localStorage。

云任务事件必须含应用自有 requestId／jobId，取消及重试只能作用于同一任务。轮询不得复用本地 `new_segment` 的无任务标识全局事件，以免晚到结果混入另一个文件。最终结果在服务完成后一次替换该 job 的 segments，沿用 `start/stop` 的 1/100 秒单位；厂商毫秒正确转换。

项目文件追加可选 `transcriptionSource`（服务 ID、模型、云端/本地、公开地域），旧项目无此字段仍正常读取。不可把云模型伪装为本地路径。密钥、签名 URL、远程结果 URL、临时存储对象密钥和 Cookie 不写入项目历史。

实时录音以后可在同一服务 ID 下增加独立 streaming 能力，不提前引入 WebSocket 依赖和复杂录音回调。

## 错误、重试、恢复

- 认证失败、权限／资源未开通、配额／余额、文件不合规分别显示安全提示；原始 provider body 和网络错误 URL 不直接进日志或 UI。
- 记录应用任务 ID、服务、固定阶段、固定错误码、HTTP 状态及厂商非敏感 request ID；不记录音频内容、正文、Authorization 或签名 URL。
- 轮询间隔从 3 秒起，按厂商限制调整，暂时错误退避并限制次数；任务总时长上限 2 小时。排队／网络时限与音频时长是不同限制。
- 提交 POST 失败且不知道云端是否受理时，不自动重提以免重复计费。若厂商提供幂等 request ID 则按其协议复用；否则提示手动处理。
- 保存最小在途任务记录和清理记录；程序恢复时可继续查已知 ID，不能自动重新上传或提交。恢复记录不含完整签名 URL和正文。
- 取消可靠停止本地上传、轮询、后续任务与结果消费。这几家的标准文件文档未提供可统一依赖的远程取消能力，不宣称取消后云端绝不计费。
- 失败不自动更换厂商，也不静默回退本地；用户手动重试时明确使用所选服务。

## 验证与交付条件

1. 官方样例响应 fixture：四家成功、处理中、拒绝、缺失结果、错误包裹、毫秒转换、句子排序；腾讯 TC3、讯飞 HMAC、OSS／TOS 签名对照官方实现测试向量。
2. 本地 mock HTTP：上传→提交→查询→结果→清理闭环；超时、取消、晚到结果、重复请求、签名 URL 不泄露、重启后只恢复查询。
3. 前端测试：服务切换不要求本地权重，敏感字段不回填，保存不触发刷新循环，上传和排队状态正确，完成后保存并触发既有 CLI 校对。
4. 本地引擎回归、TypeScript、相关 Rust 测试与正式构建。
5. 四家真实验收需用户在软件中填入已开通的凭据，并用明确选定的测试音频分别验证；在此之前只能声明协议／mock 验证通过，不能声明四家真实服务均已打通。不会从用户本机其他程序搜集或复用密钥。

## 官方依据（2026-11-05 核对）

- [百炼文件 API](https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api)、[文件识别指南与模型限制](https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide)。页面明确临时文件 URL 为开发用途，不作为生产存储方案。
- [豆包提交](https://www.volcengine.com/docs/doubao-voice/task-submission-http-1?lang=zh)、[查询](https://www.volcengine.com/docs/doubao-voice/result-query-http-1?lang=zh)、[当前产品接入说明与极速权限限制](https://docs.volcengine.com/docs/doubao-voice/access-must-read-1?lang=zh)。
- [腾讯标准文件识别](https://cloud.tencent.com/document/api/1093/37823)、[结果查询](https://cloud.tencent.com/document/product/1093/37822)、[官方 SDK 数据结构](https://github.com/TencentCloud/tencentcloud-sdk-python/blob/master/tencentcloud/asr/v20190614/models.py)。
- [讯飞录音文件转写大模型](https://www.xfyun.cn/doc/spark/asr_llm/Ifasr_llm.html)。
- [OSS 官方 V4 签名实现](https://github.com/aliyun/aliyun-oss-python-sdk/blob/master/oss2/auth.py)、[TOS 官方签名实现](https://github.com/volcengine/ve-tos-python-sdk/blob/master/tos/auth.py)。

## 设计审阅

本次设计遵循用户最新确认的整文件、完成后出结果方案，四家文件 API 的差异没有隐藏成同一个假协议。实现依赖限于已有 reqwest／FFmpeg／Serde 加必要的轻量签名库，不引入服务端、数据库或厂商庞大 SDK。
