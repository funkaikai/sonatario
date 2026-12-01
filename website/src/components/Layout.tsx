import { Outlet } from 'react-router-dom'
import Footer from './Footer'
import Nav from './Nav'

export default function Layout() {
	return (
		<div className="ph-layout">
			<a className="ph-skip" href="#main-content">
				跳转到正文
			</a>
			<Nav />
			<main id="main-content">
				<Outlet />
			</main>
			<Footer />
		</div>
	)
}
