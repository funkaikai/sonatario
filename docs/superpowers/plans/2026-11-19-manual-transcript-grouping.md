# 转录手动分组实施计划

**目标：** 最近记录中已保存的转录可通过菜单移动到已有分组，或移出分组，重启后保留。

**设计：** 原始 `collection` 保留媒体来源语义，新增小型本地分组覆盖文件，仅控制侧栏展示。没有覆盖时按来源自动分组；显式空组表示不分组。移动记录追加到目标组尾部，自动分集仍按原始序号排序。不搬动项目或音频文件，不更改转录和校对内容。

**兼容性：** 旧记录无覆盖时行为不变。项目目录重命名携带覆盖文件；旧版平铺项目的覆盖文件须随重命名和删除处理。归组写入不改正文 JSON，避免与校对、标记和聊天保存争用。失败保持原分组并提示重试。

## 任务

- [x] 存储：`desktop/src/lib/transcript-grouping.ts` 定义分组 DTO、校验、原子写入和读取；在 `transcripts-store.ts` 列表、旧文件重命名/删除处接入；新增 `transcript-grouping.test.ts` 验证重启读取、错误回滚、来源和正文保留。
- [x] 展示：`recent-collections.ts` 计算手动覆盖后的有效分组，保持原始合集顺序和保存/运行记录去重；`use-recent-collection-rows.ts` 支持移动后展开；`recent-collection-header.tsx` 展示通用分组标题。扩展 `recent-collections.test.ts`。
- [x] 操作：新增 `move-transcript-dialog.tsx`，提供已有分组和不分组选项；`recents-sidebar.tsx` 菜单打开共享弹窗，写入成功后刷新并展开目标分组；补界面测试。
- [x] 集成：类型检查、相关持久化/列表/侧栏测试、前端构建和 macOS 打包签名验证。

本次不增加新建分组、批量移动或拖放操作，不请求云服务，不改动媒体来源和项目目录。

## 验证结果

- 相关持久化、列表计算、弹窗和侧栏共 88 项测试通过；最后精简刷新调用后，侧栏 19 项回归再次通过。
- TypeScript、相关文件 ESLint 与 diff 检查通过。
- 浏览器模拟界面验证：菜单打开移动弹窗，选择已有组后数量从 1 篇变为 2 篇，再选择不分组恢复到 1 篇；重新打开弹窗正确显示当前分组。
- 临时模拟数据已移除，未操作用户真实转录。
- `pnpm exec tauri build --bundles app` 完成；macOS 应用及附带可执行文件本地签名后，`codesign --verify --deep --strict` 通过。
- 应用：`target/release/bundle/macos/Vibe Qwen.app`。未替换正在运行的应用。
