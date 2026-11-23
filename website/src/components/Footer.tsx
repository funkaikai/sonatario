import { Link } from 'react-router-dom'
import { Github } from 'lucide-react'
import { product } from '~/lib/product'

export default function Footer() {
	return (
		<footer className="ph-footer">
			<div className="site-container ph-footer-top">
				<div>
					<Link className="ph-brand" to="/" aria-label="Sonatario 首页">
						<span className="ph-wordmark">
							<img className="ph-wordmark-light" src={`${import.meta.env.BASE_URL}sonatario-wordmark.svg`} alt="Sonatario" width="1648" height="233.361" />
							<img className="ph-wordmark-dark" src={`${import.meta.env.BASE_URL}sonatario-wordmark-dark.svg`} alt="" aria-hidden="true" width="1648" height="233.361" />
						</span>
					</Link>
					<p>让声音，成为值得留下的文字。</p>
					<a className="ph-footer-github" href={product.repository} target="_blank" rel="noreferrer">
						<Github size={16} /> 在 GitHub 查看源码
					</a>
				</div>
				<nav aria-label="页脚导航">
					<div>
						<strong>了解产品</strong>
						<Link to="/#features">产品功能</Link>
						<Link to="/#engines">识别引擎</Link>
						<Link to="/#faq">常见问题</Link>
					</div>
					<div>
						<strong>使用与帮助</strong>
						<Link to="/docs">上手指南</Link>
						<Link to="/privacy">隐私与数据</Link>
						<a href={product.doc('docs/FEEDBACK.md')} target="_blank" rel="noreferrer">
							帮助与反馈
						</a>
					</div>
				</nav>
			</div>
			<div className="site-container ph-footer-bottom">
				<span>© {new Date().getFullYear()} Sonatario · MIT License</span>
				<span>
					基于{' '}
					<a href="https://github.com/thewh1teagle/vibe" target="_blank" rel="noreferrer">
						Vibe
					</a>{' '}
					开源项目构建，感谢每一位贡献者。
				</span>
			</div>
		</footer>
	)
}
