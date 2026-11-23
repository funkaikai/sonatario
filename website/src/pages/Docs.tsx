import { Link } from 'react-router-dom'
import { BookOpen, Github } from 'lucide-react'
import { product } from '~/lib/product'

export default function Docs() {
	return (
		<div className="ph-doc site-container">
			<header className="ph-doc-header">
				<p className="ph-kicker">开始使用</p>
				<h1>从第一段声音开始。</h1>
				<p>选一种适合自己的识别方式，导入内容。转录、整理、阅读和导出，都在同一个工作台完成。</p>
			</header>
			<div className="ph-doc-grid">
				<nav className="ph-doc-nav" aria-label="指南目录">
					{[
						['当前版本', 'version'],
						['第一次转录', 'first'],
						['云端与 AI', 'ai'],
						['阅读与导出', 'read'],
						['更多帮助', 'help'],
					].map(([label, id]) => (
						<a key={id} href={`#${id}`}>
							{label}
						</a>
					))}
				</nav>
				<div className="ph-doc-content">
					<section id="version">
						<h2>当前版本</h2>
						<p>
							Sonatario 当前面向 <strong>macOS 13.3 及以上、Apple Silicon 芯片的 Mac</strong>。源码以 MIT 许可证开放。
						</p>
						<div className="ph-doc-callout">
							<p>目前提供本地开发构建，尚无公开安装包，也未完成 Developer ID 签名、公证或自动更新渠道。此处提供当前项目的源码和构建说明。</p>
						</div>
						<a className="ph-doc-link" href={product.repository} target="_blank" rel="noreferrer">
							<Github size={18} /> 获取源码与构建说明
						</a>
						<p>
							开发构建需要 Xcode Command Line Tools、Rust、Node.js、pnpm、uv 和 chore。完整步骤见{' '}
							<a href={product.doc('QWEN.md')} target="_blank" rel="noreferrer">
								Qwen 使用与构建说明
							</a>
							。
						</p>
						<pre>{'chore setup\ncd desktop\npnpm install --frozen-lockfile\npnpm exec tauri build --bundles app'}</pre>
					</section>
					<section id="first">
						<h2>第一次转录</h2>
						<ol>
							<li>打开应用，在「设置 → 本地模型」下载 Qwen3-ASR-1.7B，或选择已有可用模型。Qwen 权重约占 4.7 GB 磁盘空间。</li>
							<li>回到「新建转录」，选择或拖入音视频文件、文件夹。也可以粘贴完整分享文案或多个媒体链接。</li>
							<li>在输入框右下选择识别服务，点击提交，或按 Enter 开始。Shift + Enter 换行。</li>
							<li>在工作台查看处理阶段与转录结果。完成的项目会出现在侧边栏，可随时重新打开。</li>
						</ol>
						<p>
							基础文件、链接和录音转录无需配置 CLI
							Agent。本地模型准备完成后，转录本地文件可以离线使用；链接下载需要联网，且可用性受来源平台、内容状态和登录要求影响。
						</p>
						<p>B 站合集可先预览清单再选择条目，一次最多选取 20 条。需要登录态时，可在设置中主动导入 B 站 Cookie。</p>
					</section>
					<section id="ai">
						<h2>按需连接云端与 AI</h2>
						<h3>云端识别</h3>
						<p>
							在「设置 → 云端识别引擎」配置自己的阿里云百炼、火山引擎豆包、腾讯云或讯飞账号凭据。部分文件服务还需要配置私有 OSS /
							TOS。首页选择云引擎后，即可开始，无需下载本地语音模型。
						</p>
						<p>
							云端文件转录默认同时处理 3 个任务，可调整为 1–8 个，实际能力受服务商配额限制。服务和对象存储按各自用量计费。详细配置见{' '}
							<a href="#cloud-setup">云服务配置步骤</a>
							。
						</p>
						<h3>阅读稿与摘要</h3>
						<p>
							在「设置 → AI 助手」连接本机 Claude Code、Codex、Gemini CLI 或 OpenCode，并明确配置默认
							CLI。新转录完成后会自动尝试校对、断句和分段，原文继续保留。未配置时直接展示原始转录，也可以稍后手动整理。
						</p>
						<h3>围绕文稿提问</h3>
						<p>
							文稿对话使用 Sonatario 专用 Codex。配置后，可对当前文稿提问、提炼要点，问答记录随项目保留。CLI
							可能使用远端模型服务，使用前请了解对应服务的数据处理方式。
						</p>
					</section>
					<section id="read">
						<h2>阅读、核对，再带走内容</h2>
						<p>
							在原文与阅读稿之间切换，结合播放器核对识别结果；可以搜索、修改原始转录，在阅读稿中标记重点。个人颜色和加粗标记目前只在应用内保留。
						</p>
						<p>
							可导出 TXT、Markdown、SRT、VTT、HTML、JSON、CSV、DOCX 和
							PDF，也支持批量及自动导出。字幕使用原始转录的时间轴；阅读稿没有字幕时间轴，本地 Qwen 时间戳为分块粗范围。
						</p>
						<p>
							连接 Wechatsync 浏览器扩展并登录平台后，可编辑阅读稿的转发副本，保存到 CSDN、知乎或掘金草稿，再自行检查与发布。配置步骤见{' '}
							<a href="#share-setup">草稿转发配置步骤</a>
							。
						</p>
					</section>
					<section id="cloud-setup">
						<h2>配置云服务</h2>
						<ol>
							<li>在厂商控制台开通所需的语音识别服务，再打开应用「设置 → 云端识别引擎」，进入对应服务的设置页。</li>
							<li>填写界面要求的 API Key 或服务凭据，选择支持的模型并保存。使用百炼、豆包及腾讯大文件转录时，按设置页要求配置自己的私有 OSS / TOS 存储。</li>
							<li>选一段较短的音频，使用设置页「测试转录」检查配置。测试同样按服务商规则计费，结果临时展示，不写入项目。</li>
							<li>回到首页选择已配置的云引擎再提交。实时录音另在录音面板中启用百炼实时识别，复用百炼凭据，无需 OSS。</li>
						</ol>
						<p>如果已有远端任务，可通过云设置中的恢复面板查询原任务。取消主要停止本地等待，已受理的任务可能继续运行与计费；出现结果不明时，先核对厂商控制台，避免重复提交。</p>
					</section>
					<section id="share-setup">
						<h2>配置草稿转发</h2>
						<ol>
							<li>在 Chrome 或 Edge 安装 <a href="https://wechatsync.com/#install" target="_blank" rel="noreferrer">Wechatsync 同步助手</a>，并登录需要使用的创作平台。</li>
							<li>在 Sonatario「设置 → 内容转发」复制扩展服务器地址，在扩展设置中开启同步桥接并填写该地址。</li>
							<li>把扩展显示的连接 Token 填入 Sonatario 并保存，检查连接与平台登录状态。使用时保持浏览器开启。</li>
							<li>在已完成的阅读稿中选择「转发」，检查标题与正文，选择 CSDN、知乎或掘金，保存后打开草稿继续编辑。</li>
						</ol>
						<p>真实平台链路受扩展版本、账号登录态和平台接口影响，需完成连接后验证。结果待核对时，先到平台草稿箱检查，再决定是否重试。</p>
					</section>
					<section id="help">
						<h2>更多帮助</h2>
						<p>
							新项目默认保存在 <code>Documents/Sonatario</code>；如果本机已有 <code>Documents/Vibe Qwen</code>，会继续沿用原目录，不移动旧数据。
							可在设置中查看和修改保存目录。模型、云端凭据和 CLI 使用各自的配置入口。
						</p>
						<p>
							<a href={product.doc('docs/FEATURE_MAP.md')} target="_blank" rel="noreferrer">
								完整功能与使用边界
							</a>{' '}
							· <Link to="/privacy">隐私与数据说明</Link> ·{' '}
							<a href={product.doc('docs/FEEDBACK.md')} target="_blank" rel="noreferrer">
								帮助与反馈
							</a>
						</p>
						<Link className="ph-doc-link" to="/">
							<BookOpen size={18} /> 返回产品介绍
						</Link>
					</section>
				</div>
			</div>
		</div>
	)
}
