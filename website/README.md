# Sonatario 产品官网

中文产品介绍页，复用 React + TypeScript + Vite。包含交互应用演示、功能介绍、引擎切换、常见问题、上手指南和隐私页。演示使用固定示例，不执行转录或连接付费服务。

## 本地开发

在 `website` 目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

验证与生产预览：

```sh
pnpm test
pnpm build
pnpm preview
```

产物为 `website/dist`，不需要后端服务。字体随构建本地打包，没有外部字体、上游统计、赞助或下载接口。原工程未再使用的上游组件仅保留源码，不会被当前页面加载。

## Cloudflare Pages

在 Pages 新建连接此 Git 仓库的项目，选择包含本次官网改动的分支，并填写：

| 配置项                 | 值                                             |
| ---------------------- | ---------------------------------------------- |
| Root directory         | `website`                                      |
| Build command          | `pnpm install --frozen-lockfile && pnpm build` |
| Build output directory | `dist`                                         |
| Node.js                | 22（环境变量 `NODE_VERSION=22`）               |
| 包管理器               | pnpm 10.4.1（已在 package.json 声明）          |

无需数据库、服务器或 API Key。默认从站点根路径 `/` 提供服务，适用于 `pages.dev` 与自定义域名。`public/_redirects` 提供 React Router 深链接回退，`public/_headers` 提供基础响应头和哈希静态资源缓存。`/docs`、`/privacy` 可直接打开或刷新。

也可在本地构建后，将 `dist` 的内容通过 Cloudflare Pages 的 Direct Upload 上传；ZIP 根目录应直接包含 `index.html`，不要再套一层 `dist`。平台上传方式不同，对 `_headers`/`_redirects` 的处理以部署结果为准。配置说明参考 [Pages 构建设置](https://developers.cloudflare.com/pages/configuration/build-configuration/) 和 [重定向](https://developers.cloudflare.com/pages/configuration/redirects/)。

2026-11-19 已在 Chrome 中直接上传到 Pages 项目 `sonatario`，当前官网地址为 <https://sonatario.pages.dev>。项目重命名不会改变 Pages 主机名，因此新建项目并部署；原 `vibe-qwen.pages.dev` 继续可用。已核验新地址的首页、`/docs` 和 `/privacy`；分享图片元信息也已使用新域名。

### 子目录部署

如果仍需将网站放在 `/vibe/`，构建时设置：

```sh
VITE_BASE_PATH=/vibe/ pnpm build
```

资源与路由会使用同一前缀。此模式需托管方将 `/vibe/*` 映射到站点产物，并配置 `/vibe/* /vibe/index.html 200`；默认 `_redirects` 针对 Cloudflare 根路径部署。GitHub Pages 没有服务器重写，需额外提供其回退机制，不属于默认部署目标。

## 内容维护

- `src/pages/Home.tsx`：主视觉和首尾 CTA。
- `src/components/ProductPreview.tsx`：交互应用窗口。
- `src/components/ProductSections.tsx`：功能、识别引擎、隐私摘要和 FAQ。
- `src/pages/Docs.tsx`、`Privacy.tsx`：上手指南和隐私摘要。
- `src/lib/product.ts`：当前仓库与文档链接。

官网品牌为 **Sonatario**。导航与页脚使用 `public/sonatario-wordmark.svg`，深色主题使用 `sonatario-wordmark-dark.svg`；应用图标使用 `sonatario-icon.png`，统一来源为仓库 `design/sonatario/wordmark-study/` 的 B 版原始素材：黑色首字母大写字标与暖白底黑色 S 图标。字标仅裁去画布空白，保留原字形与比例，深色界面使用同款反白字标。运行 `uv run scripts/apply_sonatario_brand.py` 可统一生成各端品牌资源。上游 Vibe 归属、源码 URL 与兼容旧项目目录保持其真实名称。

目前没有公开安装包，CTA 指向上手与源码。正式发布时再配置本产品自己的安装包地址。当前交付以 macOS Apple Silicon 为准，不能链接上游 Windows/Linux 或上游安装包。

分享图为 `public/og.png`，使用指定 Sonatario 图标与字标，元信息引用当前 Pages 地址。确定正式域名后，可为 `index.html` 补充 canonical、`og:url` 并同步修改分享图地址，再新增使用该域名的 sitemap，在 robots.txt 引用。当前不保留上游域名的 sitemap 或统计 ID。

### GitHub Pages 兼容

GitHub Actions 在 Ubuntu 上构建官网和手机 PWA。官网使用仓库名作为路径前缀（Sonatario 为 `/sonatario/`），并生成 `404.html` 供深链接回退。需要发布到 GitHub Pages 时，在仓库的 Settings → Pages 中选择 GitHub Actions 作为发布来源。未启用 GitHub Pages 时，工作流仍验证构建，并跳过部署。Cloudflare 仍使用默认的根路径构建。
