# CLI Agent 独立识别转录意图

**Goal:** 删除百炼独立意图模型调用，由用户已配置的 Agent Harness 自行识别输入，Vibe 聚焦音视频转文字。

**Architecture:** 一次受限 CLI 文本请求，只接受 `{"intent":"transcribe|missing_source|out_of_scope|unclear"}`。本机根据固定类别生成产品引导，不回显自由问答。通过后沿用原有严格 URL 解析、下载、转录、内置校对和并发队列；纯文件/录音直接转录。

**Constraints:** 不新增依赖、不改现有云 STT 凭据和存储、不调用真实云服务或压测、不改动无关工作区内容。业务空间 ID 恢复为文件 STT 可选字段，保留用户已保存配置。

## Tasks

- [x] Harness 删除工具请求/百炼 API/置信度依赖，单次 CLI 分类，严格 JSON 校验、超时取消和安全错误；测试真实 IPC 只执行 CLI。
- [x] 删除原生意图模块/IPC/退出清理、前端意图 API、模拟接口、设置及验证组件；清理相关注册和验证脚本。
- [x] composer 保留 Harness 状态和并发快照，删除专用百炼错误；首页与流程图明确 CLI 判断，AI 设置恢复仅 CLI 配置，更新相关测试。
- [x] 更新使用/隐私/百炼说明，标注旧方案已替代；运行定向测试、类型/代码检查、原生检查，构建并严格验签 App。

## 验证（2026-11-13）

- 12 个前端测试文件、241 项测试通过，覆盖 CLI IPC、严格分类、取消/超时、文件直通、链接解析、队列并发、首页和设置。
- `cargo test -p vibe cloud_asr`：75 项离线原生回归通过；不读取真实服务凭据、不请求厂商服务。
- TypeScript、定向 ESLint、`git diff --check` 通过；仅有既有工具环境和 React 版本配置警告。
- 浏览器模拟验证：Enter 提交只执行 CLI；无关问题和缺来源请求显示固定提示且保留草稿；AI 助手无独立意图配置，百炼业务空间可选；没有意图 API IPC。
- `pnpm exec tauri build --bundles app` 成功；App 重新签名后使用 `codesign --verify --deep --strict` 验证。
- 未调用真实 CLI 模型、云端语音服务或压测，模拟分类不代表实际模型分类准确率。
