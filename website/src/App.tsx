import { useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import Layout from '~/components/Layout'
import Home from '~/pages/Home'
import Docs from '~/pages/Docs'
import Privacy from '~/pages/Privacy'

function PagePosition() {
	const { pathname, hash } = useLocation()
	useEffect(() => {
		document.title =
			pathname === '/docs' ? '上手指南 · Sonatario' : pathname === '/privacy' ? '隐私与数据 · Sonatario' : 'Sonatario · 让声音，成为值得留下的文字'
		if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'instant' })
		else window.scrollTo({ top: 0, behavior: 'instant' })
	}, [pathname, hash])
	return null
}

export default function App() {
	return (
		<BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
			<PagePosition />
			<Routes>
				<Route element={<Layout />}>
					<Route index element={<Home />} />
					<Route path="features" element={<Navigate to="/#features" replace />} />
					<Route path="docs" element={<Docs />} />
					<Route path="privacy" element={<Privacy />} />
					<Route path="changelog/*" element={<Navigate to="/docs" replace />} />
					<Route
						path="*"
						element={
							<div className="site-container ph-not-found">
								<p className="ph-kicker">404</p>
								<h1>这个页面暂时不在这里。</h1>
								<p>回到首页，继续了解 Sonatario。</p>
								<a href={import.meta.env.BASE_URL}>返回首页</a>
							</div>
						}
					/>
				</Route>
			</Routes>
		</BrowserRouter>
	)
}
