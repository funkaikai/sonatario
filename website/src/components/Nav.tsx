import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Menu, Moon, Sun, X } from 'lucide-react'

export default function Nav() {
	const [open, setOpen] = useState(false)
	const [dark, setDark] = useState(document.documentElement.classList.contains('dark'))
	const location = useLocation()
	function toggleTheme() {
		const next = !document.documentElement.classList.contains('dark')
		document.documentElement.classList.toggle('dark', next)
		document.documentElement.setAttribute('data-theme', next ? 'dark' : 'light')
		setDark(next)
	}
	return (
		<header className="ph-nav">
			<div className="ph-nav-inner site-container">
				<Link to="/" className="ph-brand" onClick={() => setOpen(false)} aria-label="Sonatario 首页">
					<span className="ph-wordmark">
						<img className="ph-wordmark-light" src={`${import.meta.env.BASE_URL}sonatario-wordmark.svg`} alt="Sonatario" width="1648" height="233.361" />
						<img className="ph-wordmark-dark" src={`${import.meta.env.BASE_URL}sonatario-wordmark-dark.svg`} alt="" aria-hidden="true" width="1648" height="233.361" />
					</span>
				</Link>
				<nav className={`ph-nav-links ${open ? 'is-open' : ''}`} aria-label="主导航">
					{[
						['产品功能', 'features'],
						['工作方式', 'workflow'],
						['隐私', 'privacy'],
						['常见问题', 'faq'],
					].map(([label, id]) => (
						<Link key={id} to={`/#${id}`} onClick={() => setOpen(false)}>
							{label}
						</Link>
					))}
				</nav>
				<div className="ph-nav-actions">
					<button className="ph-icon-button ph-theme-toggle" onClick={toggleTheme} aria-label={dark ? '切换浅色主题' : '切换深色主题'}>
						{dark ? <Sun size={17} /> : <Moon size={17} />}
					</button>
					<Link className="ph-nav-cta" to="/docs" aria-current={location.pathname === '/docs' ? 'page' : undefined} onClick={() => setOpen(false)}>
						开始使用
					</Link>
					<button
						className="ph-icon-button ph-menu-toggle"
						aria-label={open ? '关闭导航' : '打开导航'}
						aria-expanded={open}
						onClick={() => setOpen(!open)}>
						{open ? <X size={21} /> : <Menu size={21} />}
					</button>
				</div>
			</div>
		</header>
	)
}
