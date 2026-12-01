# Sonatario 品牌配色探索

按本轮要求，为已有粗衬线字标重新调配品牌色。品牌展示只保留名称与首字母，不搭配宣传语。结合音视频转录、阅读稿和当前中性色界面，提供三套完整配色。

本轮主对比使用上一轮 A 字标保持字形一致，便于直接评估颜色；同时提供推荐色下的 A / B / C 字体对比。主字体与配色尚未视为用户最终选定。

| 方案 | 主字标 | 深色模式字标 | 设计取向 |
| --- | --- | --- | --- |
| 潮汐青（推荐） | `#267985` | `#8ED2D3` | 平衡声音工具的清晰感与文稿阅读的平静感 |
| 鸢尾紫 | `#6261AF` | `#BCB8EE` | 更柔和，偏创作与音乐气质 |
| 陶土橙 | `#B05B42` | `#EBA58C` | 温暖，偏记录、文字与人声内容 |

## 潮汐青色板

| 用途 | 颜色 |
| --- | --- |
| 浅色背景上的字标、主操作按钮 | `#267985` |
| 图标深部 | `#1D6877` |
| 图标亮部 | `#287D89` |
| 深色背景上的字标与强调文字 | `#8ED2D3` |
| 浅色选中底色 | `#EAF4F3` |
| 图标暖白与品牌展示底色 | `#FCFBF8` |

字标本体使用纯色。应用图标提供青底暖白 S 与暖白底青色 S 两款；青底只有轻微的同色系明暗变化。

## 文件

- `sonatario-color-directions.svg` / `.png`：三套配色在浅底、深底和图标上的对比。
- `sonatario-tide-presentation.svg` / `.png`：推荐色的字标、图标与色板展示。
- `sonatario-tide-app-preview.svg` / `.png`：结合项目已有侧栏、原文与阅读稿、音频播放和导出入口制作的配色概念图；并非应用运行截图。
- `sonatario-tide-type-comparison.svg` / `.png`：推荐色下 A / B / C 字体对比。
- `sonatario-{tide,iris,clay}-wordmark.svg` / `.png`：透明背景主色字标；PNG 宽 2400 像素。
- `sonatario-{tide,iris,clay}-wordmark-dark.svg` / `.png`：透明背景、用于深色底的浅色字标。
- `sonatario-{tide,iris,clay}-initial.svg` / `.png`：透明背景首字母 S。
- `sonatario-{tide,iris,clay}-app-icon.svg` / `.png`：彩色底应用图标。
- `sonatario-{tide,iris,clay}-app-icon-light.svg` / `.png`：暖白底应用图标。
- `palettes.json`：各方案颜色源数据。
- `contrast-checks.json`：根据 sRGB 相对亮度计算的颜色对比度。

独立字标与首字母使用矢量路径，沿用上一轮的 `wordmark-study/outlines.json`；接收方无需安装字体。

## 验证与范围

已查看三套配色、推荐色在浅色与深色场景的效果，以及推荐色下的字体对比。三套方案的主字标对白色 / 暖白底、浅色字标对 `#181818` 深底，以及暖白 S 对图标渐变两端的颜色对比度均超过 4.5:1。此检查针对上述色对，不代表整个概念界面的无障碍验收。

本轮新增独立视觉资产与应用配色概念图，尚未修改应用主题或接入正式图标配置。

## 重新生成

在 Node.js 可解析到 `sharp` 的环境运行：

```sh
node design/sonatario/color-study/build-previews.cjs
```
