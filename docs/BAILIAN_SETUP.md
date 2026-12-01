# 百炼文件转录首次配置

目标：先用一段本地短音频，完成“上传 OSS → 百炼识别 → 获取全文 → 本地保存”。当前支持北京地域的 Paraformer 与 `qwen-audio-3.1-asr-flash-filetrans` 文件转录，默认模型为 `paraformer-v2`。

## 1. 开通百炼并创建 API Key

1. 使用你自己的阿里云账号进入[北京地域 API Key 页面](https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key)。如果提示尚未开通服务，先阅读并完成控制台的开通流程。
2. 确认地域为**华北 2（北京）**，创建 API Key。不同地域的 Key 不能混用。
3. Key 直接填写在 Sonatario 的“设置 → 云端识别引擎 → 阿里云百炼 → 设置／管理”中，不要发到聊天或提交到代码仓库。

| Sonatario 填写项 | 首次测试填写值 |
| --- | --- |
| 文件转录引擎 | 阿里云百炼 |
| 模型 | `paraformer-v2`，或选择 `Qwen-Audio 3.1 ASR`（`qwen-audio-3.1-asr-flash-filetrans`） |
| 地域 | `cn-beijing` |
| 业务空间 ID | 可留空使用默认业务空间 |
| API Key | 你刚创建的北京地域百炼 API Key |

点击“保存阿里云百炼配置”。“凭据已保存”仅表示本机保存成功，并不代表已经验证额度或连通性。

已有 Paraformer 配置时，只需切换模型并保存；API Key 留空保留，继续使用原有 OSS。确认该 API Key 所在业务空间已获所选模型的调用权限和可用额度。下一次任务使用新模型，历史项目的模型信息不变。

官方说明：[获取 API Key](https://help.aliyun.com/zh/model-studio/get-api-key)、[Paraformer 文件识别 API](https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api)、[Qwen Filetrans API](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-filetrans-http-api)。

## 2. 开通 OSS 并创建专用私有桶

1. 进入 [OSS 控制台](https://oss.console.aliyun.com)，按提示开通对象存储。
2. 创建一个专用于 Sonatario 临时音频的 Bucket。名称全局唯一，请自行取名；首次测试建议选择**华北 2（北京）**。
3. 使用标准存储、私有读写，保留“阻止公共访问”。应用会生成签名链接，桶不需要公开读，也不需要配置 CORS。
4. 临时桶无需为本流程额外开启版本控制；如果已有版本控制，应另行配置历史版本清理，避免删除当前文件后仍保留旧版本。

官方说明：[创建存储空间](https://help.aliyun.com/zh/oss/user-guide/create-a-bucket-4)。

## 3. 为软件准备 OSS 访问凭据

百炼 API Key 与 OSS AccessKey 是两套凭据，不能相互替代。

为 Sonatario 使用独立 RAM 用户的程序访问凭据，并将权限限制在专用桶的 `vibe-cloud-asr/` 目录。该对象前缀为兼容旧版保留，已有桶、授权和生命周期规则无需因品牌变更而改名。以下为自定义 RAM Policy 示例；应用前将 `YOUR_BUCKET_NAME` 替换为实际桶名：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "oss:PutObject",
        "oss:GetObject",
        "oss:DeleteObject",
        "oss:PutObjectAcl"
      ],
      "Resource": [
        "acs:oss:*:*:YOUR_BUCKET_NAME/vibe-cloud-asr/*"
      ]
    }
  ]
}
```

上传时应用明确指定对象为私有；读取用于百炼拉取音频，删除用于任务结束后的临时文件清理。上述策略不授予创建或删除 Bucket、访问其他目录的权限。

创建 AccessKey ID 和 AccessKey Secret 后直接填写在 Sonatario；Secret 通常仅在创建时显示一次。不要使用阿里云主账号的 AccessKey。

官方说明：[RAM 用户访问 OSS](https://help.aliyun.com/zh/oss/developer-reference/use-the-accesskey-pair-of-a-ram-user-to-initiate-a-request)、[RAM Policy 配置](https://help.aliyun.com/zh/oss/user-guide/common-examples-of-ram-policies)。

## 4. 在 Sonatario 填写临时存储

打开“设置 → 音频对象存储”：

| Sonatario 填写项 | 北京桶填写值 |
| --- | --- |
| 存储服务 | 阿里云 OSS |
| 存储地域 | `cn-beijing` |
| 存储 Endpoint | `https://oss-cn-beijing.aliyuncs.com` |
| Bucket 名称 | 你实际创建的桶名 |
| 对象前缀 | `vibe-cloud-asr/` |
| Access Key ID | RAM 用户的 AccessKey ID |
| Access Key Secret | RAM 用户的 AccessKey Secret |
| Security Token | 永久 AccessKey 场景留空；使用 STS 时填写相应 Token |

首次界面可能预填杭州地域。如果使用北京桶，必须同时修改地域和 Endpoint。Endpoint 不包含桶名、目录或 `-internal`。

点击“保存存储配置”。保存不会验证远端权限，也不会自动创建 Bucket 或生命周期规则。

保存百炼与存储配置后，可回到“云端识别引擎 → 阿里云百炼”，点击“测试转录”并选择一段短音频，直接检查上传和识别是否成功。测试使用该页已保存的模型，不执行 CLI 校对，结果仅在测试区临时展示，并按百炼与 OSS 规则计费。

在 OSS 控制台为专用前缀 `vibe-cloud-asr/` 配置“最后修改后 2 天删除”的生命周期规则，作为应用清理失败时的保障。该规则只应匹配专用临时目录。官方说明：[按最后修改时间配置生命周期](https://help.aliyun.com/zh/oss/user-guide/lifecycle-rules-based-on-the-last-modified-time)。

## 5. 首次真实测试

1. 选择一段 30～60 秒、内容可对照的本地中文音频。首页文件转录引擎选择“阿里云百炼”。
2. 通过“选择文件”导入并提交，先验证本地音频，方便直接定位上传或云转录问题。
3. 任务应依次经过准备音频、上传、提交、排队／识别、获取结果，并展示原始转录全文。
4. 确认项目保存成功，重新打开项目仍能看到文字，并检查 OSS 中本次临时音频是否已清理。
5. CLI 校对是后续独立步骤。如果原文已返回而校对失败，不应重新提交百炼转录。

若失败，保留发生阶段和界面报错即可；不要贴 API Key、AccessKey、签名链接或完整凭据文件。提交任务时遇到未知受理状态不要连续重复提交，先核对百炼任务或应用恢复面板，避免重复识别和计费。

测试会把该段音频上传至你的 OSS，并交给百炼处理，按账号当前额度与计费规则结算；后续 CLI 校对还会将文字交给所配置的模型服务。费用说明见[百炼官方计费](https://help.aliyun.com/zh/model-studio/model-pricing)。

## 当前验证边界

2026-11-07：35 项原生云转录测试、25 项相关前端测试、TypeScript 类型检查和 `git diff --check` 通过。当前尚未配置用户的百炼及 OSS 凭据，未进行真实云端转录，不能将本机测试视为真实服务已跑通。

## 与首页 Agent Harness 的关系

首页文本由“设置 → AI 助手”中所选 CLI Agent Harness 自行判断转录意图并解析链接，不单独调用百炼决策模型。这一步无需百炼 API Key、业务空间 ID 或 OSS；只有选择百炼进行云端语音识别时才使用本页的 STT 配置。纯文件和录音直接进入所选转录流程。
