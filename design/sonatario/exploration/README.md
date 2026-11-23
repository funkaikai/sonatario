# Sonatario Logo 视觉草案

本轮定位：克制、精致的 Mac 工具。以下文件为可编辑的视觉探索稿。

品牌展示仅保留标志与 Sonatario 名称，不搭配宣传语。对比稿只增加方案编号与尺寸等评审标注。

| 方案 | 文件前缀 | 核心意象 | 权衡 |
| --- | --- | --- | --- |
| A（推荐） | `sonatario-a-` | S 字母与河流般的留白 | 品牌识别更直接；声音含义需要结合名称理解 |
| B | `sonatario-b-` | 声波逐渐成为文字行 | 功能清晰；字母与品牌关联较弱 |
| C | `sonatario-c-` | 折页般的几何 S | 文稿与编辑感较强；轮廓更硬朗 |

## 查看文件

- `sonatario-logo-directions.png` / `.svg`：三方案对比，含单色、反白与小尺寸示意。
- `sonatario-a-presentation.png` / `.svg`：推荐方案的品牌与应用图标展示。
- `sonatario-*-mark.svg`：透明背景标志源文件。
- `sonatario-*-mark.png`：1024 × 1024 透明背景标志预览。
- `sonatario-*-app-icon.svg` / `.png`：1024 × 1024 Mac 应用图标概念稿。
- `sonatario-a-wordmark.svg` / `.png`：标志与名称横排组合。
- `sonatario-small-size-check.png`：从上到下为 A / B / C，从左到右为 16 / 24 / 32 / 64 / 128 像素的实际画布尺寸。

## 设计与验证

- A 的主色为 `#2858CB`，图标底色为 `#FCFBF8`。
- 标志本体由 SVG 路径构成；A 的中间细线使用透明遮罩，支持任意背景。
- 字标采用 Helvetica Neue / Helvetica / Arial 字体回退，尚未转为轮廓。
- 已渲染查看三款对比、透明背景、单色反白及小尺寸预览。
- 应用图标使用圆角方形底板与轻微投影，属于概念预览；选定后再生成正式系统图标资源。

## 重新生成

源文件为 `build-previews.cjs`，依赖 Node.js 和 `sharp`。使用项目约定的 pnpm 在可解析到 `sharp` 的环境运行：

```sh
node design/sonatario/exploration/build-previews.cjs
```

本轮仅新增视觉草案，尚未接入应用图标配置。
