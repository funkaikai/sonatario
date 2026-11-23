# 云转录服务图标来源

设置页通过 `desktop/src/components/cloud-provider-marks.tsx` 内联 SVG，使用彩色品牌图形识别服务商。图标随应用打包，不会在运行时请求第三方图片服务，也不需要安装图标库。

2026-11-07 核对并取自 [LobeHub Icons](https://github.com/lobehub/lobe-icons) 的固定提交 `ea434b96e75813517b377825e01c0df61dee8836`：

| 软件服务 | 使用的标志 | SVG 路径与颜色来源 |
| --- | --- | --- |
| 阿里云百炼 | 百炼服务标志 | [Bailian / Color.tsx](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/src/Bailian/components/Color.tsx) |
| 火山引擎豆包 | 火山引擎服务平台标志 | [Volcengine / Color.tsx](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/src/Volcengine/components/Color.tsx) |
| 腾讯云 | 腾讯云服务平台标志 | [TencentCloud / Color.tsx](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/src/TencentCloud/components/Color.tsx) |
| 讯飞 | 讯飞开放平台标志 | [IFlyTekCloud / Color.tsx](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/src/IFlyTekCloud/components/Color.tsx) |

上游对应的品牌说明页分别链接至 [百炼](https://bailian.console.aliyun.com)、[火山引擎](https://volcengine.com)、[腾讯云](https://cloud.tencent.com)、[讯飞开放平台](https://xfyun.cn)。使用服务平台标志，避免把腾讯云语音识别误标为混元，或把讯飞语音转写误标为星火模型。

适配仅移除上游组件包装和重复标题，保留原始 SVG 路径、配色及 `24 × 24` 视图。默认显示为 `20 × 20`，支持通过 `className` 调整大小；彩色图形可用于浅色与深色界面。图标为装饰元素，服务名称由相邻文字提供。

## 许可

上游使用 [MIT License](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/LICENSE)。品牌名称与标志的商标权仍属于各自所有者；这里仅用于指明软件兼容的服务，不表示厂商背书。

以下许可同时保留在内联组件源码中：

```text
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
