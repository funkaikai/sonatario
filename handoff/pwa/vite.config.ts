import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

/**
 * The deployable PWA uses relative URLs so it can be hosted at the user's
 * own HTTPS origin or subpath. Every runtime URL is rebased on
 * `import.meta.env.BASE_URL`, and the manifest/service worker use relative
 * paths so they resolve against wherever they happen to be served from.
 *
 * `PWA_BASE` can override the production base. The dev server stays at `/`
 * so `http://localhost:8088/`
 * works unchanged.
 */
const PROD_BASE = process.env.PWA_BASE ?? './'

export default defineConfig(({ command }) => ({
	base: command === 'serve' ? '/' : PROD_BASE,
	plugins: [react(), tailwindcss()],
	resolve: {
		alias: {
			'~': '/src',
		},
	},
	server: {
		port: 8088,
		strictPort: true,
		host: true,
	},
	preview: {
		port: 8088,
		strictPort: true,
		host: true,
	},
}))
