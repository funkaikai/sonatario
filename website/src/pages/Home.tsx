import { Link } from 'react-router-dom'
import { AudioLines, Check, FileText, Github, Monitor, ShieldCheck, Sparkles } from 'lucide-react'
import ProductPreview from '~/components/ProductPreview'
import ProductSections from '~/components/ProductSections'
import { product } from '~/lib/product'
import Logo from '~/icons/Logo'
import '../product-home.css'

export default function Home() {
	return (
		<>
			<section className="ph-hero site-container" aria-labelledby="hero-title">
				<a className="ph-announcement" href="#engines">
					<AudioLines size={15} /> 本地 STT + 内置 DeepSeek Harness
				</a>
				<h1 id="hero-title">
					免费本地转录，
					<br className="ph-mobile-break" />让 Agent <span>整理原文。</span>
				</h1>
				<p className="ph-intro">
					Qwen、Whisper 在 Mac 上将音视频转成文字。
					<br className="ph-desktop-break" />
					内置 DeepSeek Harness，校对错字、断句与分段，留下好读的文稿。
				</p>
				<div className="ph-actions">
					<Link className="ph-button ph-button-primary" to="/docs">
						<Monitor size={18} /> 开始使用 Sonatario
					</Link>
					<a className="ph-button ph-button-secondary" href={product.repository} target="_blank" rel="noreferrer">
						<Github size={18} /> 查看 GitHub
					</a>
				</div>
				<p className="ph-platform">
					macOS 13.3+ · Apple Silicon <span aria-hidden="true">/</span> 免费开源 · 本地优先
				</p>
			</section>
			<section id="preview" className="ph-showcase" aria-label="Sonatario 应用交互演示">
				<div className="ph-preview-wash">
					<ProductPreview />
				</div>
				<div className="ph-preview-caption">
					<span>本地识别生成原文，Agent 整理成阅读稿。</span>
					<a href="#workflow">了解处理流程</a>
				</div>
			</section>
			<div className="ph-principles site-container">
				{[
					{ icon: ShieldCheck, title: '本地 STT，免费转录', text: '无需语音识别 API Key，不按时长或次数收费；模型准备好后可离线转录本地文件。' },
					{
						icon: Sparkles,
						title: '内置 DeepSeek Harness',
						text: '自备 DeepSeek API Key 即可启用 Agent。整理文字会发送到 DeepSeek，按服务用量计费。',
					},
					{ icon: FileText, title: '整理阅读稿，保留原文', text: 'Agent 根据文字上下文校对与分段。原始转录独立保留，随时播放核对、编辑和导出。' },
				].map(({ icon: Icon, title, text }) => (
					<article key={title}>
						<Icon size={22} strokeWidth={1.6} />
						<h2>{title}</h2>
						<p>{text}</p>
					</article>
				))}
			</div>
			<ProductSections />
			<section className="ph-closing site-container" id="get-started" aria-labelledby="closing-title">
				<div className="ph-closing-inner">
					<div className="ph-closing-icon">
						<Logo className="size-full" />
					</div>
					<p className="ph-kicker">留住声音里的好内容</p>
					<h2 id="closing-title">
						下一段值得记录的声音，
						<br />
						交给 Sonatario。
					</h2>
					<p>从一个文件开始，让听过的内容变成用得上的文字。</p>
					<Link className="ph-button ph-button-primary" to="/docs">
						<Monitor size={18} /> 查看上手指南
					</Link>
					<div className="ph-closing-facts">
						<span>
							<Check size={14} /> MIT 开源
						</span>
						<span>
							<Check size={14} /> 自主选择识别方式
						</span>
						<span>
							<Check size={14} /> 项目保存在本机
						</span>
					</div>
					<p className="ph-release-note">3.2.2 Beta 1 · Apple 芯片 Mac · 临时签名，尚未 Apple 公证，不提供自动更新。</p>
				</div>
			</section>
		</>
	)
}
