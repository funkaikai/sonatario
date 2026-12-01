# Sonatario 纯字标方案

按已确认的方向制作：参考 SONY 字标所体现的宽厚粗衬线气质，以 Sonatario 名称作为视觉主体，仅使用黑白，不搭配宣传语。

这份文件记录字体形态探索。后续根据用户对品牌色的要求，已新增 [彩色字标与图标方案](../color-study/README.md)，黑白稿用于保留此前的字形比较。

| 方案 | 排列 | 字体基础 | 调整 |
| --- | --- | --- | --- |
| A（推荐） | SONATARIO | Superclarendon Black | 字距与 TA / AT / AR / IO 字偶微调，横向比例 108% |
| B | Sonatario | Superclarendon Bold | 字距与 So / ta / ar / ri 字偶微调，横向比例 102% |
| C | SONATARIO | Rockwell Bold | 较舒展的字距，TA / AT / AR 字偶微调，横向比例 102% |

A 最贴近参考图的厚重全大写气质；B 更温和，名称更容易连续阅读；C 更方正、几何感更强。这一轮属于字体排版与比例探索，尚未逐字重绘字形。

## 文件

- `sonatario-wordmark-directions.png` / `.svg`：三方案对比。
- `sonatario-a-presentation.png` / `.svg`：A 的黑白字标与应用图标展示。
- `sonatario-*-wordmark.svg`：透明背景、深色字标，已转矢量路径。
- `sonatario-*-wordmark-white.svg`：透明背景、白色字标，已转矢量路径。
- 以上字标的 `.png`：2400 像素宽透明预览。
- `sonatario-*-initial.svg` / `.png`：与字标同款的 S 首字母。
- `sonatario-*-app-icon.svg` / `.png`：1024 × 1024 应用图标概念稿。
- `sonatario-wordmark-size-check.png` / `.svg`：480 / 240 / 120 像素宽度对比。

独立字标与首字母均使用 SVG 路径，不依赖接收方安装字体。对比稿中的 A / B / C 等评审标注仍使用系统字体。

## 重新生成

`export-outlines.py` 使用 macOS 自带的 CoreText 和 CoreGraphics，从本机字体生成 `outlines.json`。字体来源为 `/System/Library/Fonts/Supplemental/SuperClarendon.ttc` 和 `Rockwell.ttc`；项目内仅保存本次字标所需的字形路径。

```sh
uv run design/sonatario/wordmark-study/export-outlines.py
```

`build-previews.cjs` 使用 Node.js 和可解析到的 `sharp` 生成 SVG、PNG 与对比稿：

```sh
node design/sonatario/wordmark-study/build-previews.cjs
```

## 验证

已检查独立字标均为矢量路径、无字体回退，PNG 渲染正常且透明版本包含透明区域；已查看黑白反色、首字母图标与 480 / 240 / 120 像素宽字标效果。

本轮交付为独立视觉方案文件，尚未接入应用资源配置。
