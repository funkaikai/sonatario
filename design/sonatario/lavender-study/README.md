# Sonatario 淡紫色方案

根据用户提出的淡紫色方向，调配偏灰、柔和的薰衣草紫。字标延续此前粗衬线方案，品牌展示不搭配宣传语。

| 用途 | 颜色 |
| --- | --- |
| 主字标 | `#AE9BCC` |
| 深色底字标 | `#D3C5EA` |
| 小字与操作按钮 | `#75618F` |
| 淡紫图标上的深紫 S | `#584273` |
| 图标背景渐变两端 | `#B5A2D7` / `#D2C3EA` |
| 淡紫背景 | `#F0EAF7` |
| 暖白背景 | `#FCFAFE` |
| 品牌深色背景 | `#211D29` |

淡紫主色用于品牌字标与大块视觉，不作为白底小字的默认颜色；小字与操作按钮采用同色系深紫。深色底上采用更浅的紫色字标。此方案不沿用此前配色脚本中“全部字标对白底达到 4.5:1”的约束。

## 文件

- `sonatario-lavender-presentation.svg` / `.png`：字标、深底效果、两款应用图标与色板。
- `sonatario-lavender-type-comparison.svg` / `.png`：全大写 A 与首字母大写 B 的淡紫色对比。
- `sonatario-lavender-wordmark.svg` / `.png`：透明背景主色字标。
- `sonatario-lavender-wordmark-dark.svg` / `.png`：透明背景深底用浅紫字标。
- `sonatario-lavender-initial.svg` / `.png`：透明背景淡紫首字母 S。
- `sonatario-lavender-app-icon.svg` / `.png`：淡紫底、深紫 S 图标。
- `sonatario-lavender-app-icon-light.svg` / `.png`：暖白底、淡紫 S 图标。
- `palette.json`：配色源数据。

独立标志与字标均使用路径，不依赖接收方安装字体。字形路径来自 `../wordmark-study/outlines.json`。本轮仅新增视觉方案，尚未视为最终选定的品牌色。

## 重新生成

在 Node.js 可解析到 `sharp` 的环境运行：

```sh
node design/sonatario/lavender-study/build-previews.cjs
```
