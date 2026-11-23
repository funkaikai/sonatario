# 云端识别引擎设置 Implementation Plan

**Goal:** 清晰区分云端识别引擎与本地模型，并提供真正经过文件识别链路的手动测试。

**Architecture:** 复用现有 cloud_asr_transcribe/cancel/acknowledge 命令，新增独立配置测试组件，在四家共用配置表单接入。只改菜单标签及相关错误引导，不改变持久化键和厂商协议。

**Tech Stack:** React、TypeScript、现有 Tauri 文件选择与事件 API、Vitest。

## Global Constraints

- 不新增依赖、不泄露凭据、不自动调用收费 API、不执行压测。
- 每个文件不超过 700 行，保留工作区已有改动。
- 菜单“转录”改为“云端识别引擎”；“模型”改为用户已确认的“本地模型”。

### Task 1: 配置测试组件与表单接入

- [x] 新增 cloud-asr-provider-test.tsx 和独立测试，主动选择媒体后调用 transcribeCloud({requestId: `cloud-${crypto.randomUUID()}`, path, config})。
- [x] 监听 cloud_asr_progress，仅处理同一 requestId；显示固定错误映射，取消调用 cancelCloudTranscription。
- [x] 成功临时显示识别文本并 acknowledgeCloudTranscription；测试不写项目、不调用 Agent。
- [x] 表单提供保存状态、脏数据状态及测试锁，四家通用。
- [x] 运行组件及既有配置测试，验证不会自动执行或误发凭据。

### Task 2: 标签与引导

- [x] 设置菜单及页标题改名，保持内部 section ID 不变。
- [x] 更新用户可见的“设置 → 转录”配置引导；保持任务和操作中的转录用语。
- [x] 同步当前使用说明，记录测试用途、费用和范围。

### Task 3: 集成验证

- [x] 运行关联 Vitest、tsc、ESLint、git diff --check。
- [x] 浏览器模拟验证菜单、测试按钮和结果反馈。
- [x] 构建 macOS app 并验证签名；说明未调用真实云服务。

## 验证结果

- 8 个相关测试文件共 131 项 Vitest 通过；包含 45 项新组件用例及四家共用表单集成。
- TypeScript、定向 ESLint、git diff --check 通过。修复现有目标库不支持 Object.hasOwn 的兼容问题，没有升级编译目标。
- 浏览器模拟验证新菜单、未配置禁用、保存后测试成功、acknowledge、未保存编辑禁用并隐藏旧结果；测试未调用 CLI。截图 /tmp/vibe-cloud-engine-tested.png。
- pnpm exec tauri build --bundles app 完成，产物 target/release/bundle/macos/Vibe Qwen.app；采用本地开发签名。
- 未调用真实云端服务、未上传用户音频、未执行压测；云端账号、存储权限、额度及实际识别能力需用户主动测试。
- 测试不验证实时语音模型，只测试本页所选文件模型；未修改网络代理及独立开发者接口菜单。
