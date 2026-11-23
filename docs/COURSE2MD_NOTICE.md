# course2md 功能参考

B 站扫码登录的协议流程、二维码模块呈现、凭据筛选及登录后验证参考并适配自 [course2md v3.0.0-alpha.10](https://github.com/mizorewww/course2md/tree/v3.0.0-alpha.10)，提交 `5ac608b093d981c1f80798e2916ff6a65cb40bad`，原始文件 `crates/c2m-source/src/auth/mod.rs`。Sonatario 使用自身的 Tauri、reqwest、私有存储与下载器接口实现集成。

图文笔记参照同一版本的稳定画面变化提取、按时间对应讲解及 Markdown 配图行为（`crates/c2m-engine/src/scene.rs`、`crates/c2m-core/src/timeline.rs`）；在 Sonatario 中使用已有 FFmpeg、自有时间轴及独立项目附件实现，未引入上游 `slide-detect` 依赖。

原项目许可：

```text
MIT License

Copyright (c) 2026 mizorewww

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
