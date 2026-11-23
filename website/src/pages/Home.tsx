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
					<AudioLines size={15} /> 本地识别，也可以连接你自己的云服务
				</a>
				<h1 id="hero-title">
					让声音，
					<br className="ph-mobile-break" />
					成为<span>值得留下的文字。</span>
				</h1>
				<p className="ph-intro">
					会议、播客、访谈，或一段想认真读完的视频。
					<br className="ph-desktop-break" />
					从转录到阅读、理解与分享，在 Sonatario 里一气呵成。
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
					<span>不止是转文字，更是你的内容工作台。</span>
					<a href="#workflow">了解处理流程</a>
				</div>
			</section>
			<div className="ph-principles site-container">
				{[
					{ icon: ShieldCheck, title: '本地优先，选择在你', text: '本地模型准备好后，离线也能转录；需要时再选择云端与 AI。' },
					{ icon: FileText, title: '从听得见，到读得懂', text: '保留原始转录，整理成阅读稿，再提炼你真正关心的内容。' },
					{ icon: Sparkles, title: '让内容继续发挥价值', text: '标记重点、导出文档与字幕，或把阅读稿保存到创作平台草稿。' },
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
					<p className="ph-release-note">当前提供 macOS Apple Silicon 本地开发构建，公开安装包尚未发布。</p>
				</div>
			</section>
		</>
	)
}
