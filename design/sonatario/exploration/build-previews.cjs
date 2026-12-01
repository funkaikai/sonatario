const fs = require('node:fs/promises')
const path = require('node:path')
const sharp = require('sharp')

const output = __dirname
const ink = '#2858CB'
const paper = '#FCFBF8'
const typeface = 'Helvetica Neue, Helvetica, Arial, sans-serif'

const shapes = {
	flow: `<path d="M181 68C166 55 147 49 126 49C87 49 61 69 61 98C61 123 79 138 110 146L146 155C160 159 168 164 168 172C168 183 155 191 137 191C117 191 100 184 84 170L61 195C80 214 107 225 136 225C178 225 207 204 207 172C207 146 189 131 156 123L121 114C107 110 99 106 99 98C99 88 111 81 127 81C145 81 160 87 174 99L197 75L181 68Z" fill="currentColor"/>`,
	script: `<g fill="none" stroke="currentColor" stroke-width="18" stroke-linecap="round" stroke-linejoin="round">
		<path d="M52 93H60C68 93 68 66 79 66C92 66 89 121 103 121C114 121 113 93 125 93H204"/>
		<path d="M52 145H204"/>
		<path d="M52 193H163"/>
	</g>`,
	folio: `<path d="M78 51H198V85H99L82 116L191 151L170 187L58 151L38 123Z" fill="currentColor"/>
		<path d="M65 171H158L179 133L210 149L180 205H65Z" fill="currentColor"/>`,
}

const concepts = [
	{ id: 'a', shape: 'flow', title: 'Stream S', label: 'A', color: ink },
	{ id: 'b', shape: 'script', title: 'Sound to script', label: 'B', color: '#32675F' },
	{ id: 'c', shape: 'folio', title: 'Folded S', label: 'C', color: '#595279' },
]

const document = (width, height, content, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${extra}>${content}</svg>`
let maskIndex = 0
function glyph(shape, x, y, size, color) {
	let content = shapes[shape]
	if (shape === 'flow') {
		const id = `stream-cut-${maskIndex++}`
		content = `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256"><rect width="256" height="256" fill="white"/><path d="M87 124C101 132 125 137 145 142C165 147 178 153 184 160" fill="none" stroke="black" stroke-width="5.5" stroke-linecap="round"/></mask></defs><g mask="url(#${id})">${content}</g>`
	}
	return `<g transform="translate(${x} ${y}) scale(${size / 256})" style="color:${color}">${content}</g>`
}

function appIcon(concept, x, y, size, dark = false) {
	const color = dark ? '#F7F8FF' : concept.color
	const surface = dark ? '#2858CB' : paper
	return `<g transform="translate(${x} ${y}) scale(${size / 256})">
		<rect x="10" y="14" width="236" height="236" rx="55" fill="#172644" opacity=".09" filter="url(#shadow)"/>
		<rect x="10" y="8" width="236" height="236" rx="55" fill="${surface}" stroke="${dark ? '#4775DB' : '#E4E4E1'}" stroke-width="1.2"/>
		<path d="M64 9H192C222 9 245 32 245 62" fill="none" stroke="white" stroke-opacity="${dark ? '.25' : '.85'}" stroke-width="1.8"/>
		${glyph(concept.shape, 29, 24, 198, color, surface)}
	</g>`
}

const shadow = `<defs><filter id="shadow" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="6"/></filter></defs>`

async function writeSvgAndPng(name, svg, width) {
	await fs.writeFile(path.join(output, `${name}.svg`), svg)
	await sharp(Buffer.from(svg)).resize({ width }).png().toFile(path.join(output, `${name}.png`))
}

async function main() {
	await fs.mkdir(output, { recursive: true })
	for (const concept of concepts) {
		const mark = document(256, 256, glyph(concept.shape, 0, 0, 256, concept.color), `role="img" aria-label="Sonatario ${concept.title} logo concept"`)
		await writeSvgAndPng(`sonatario-${concept.id}-mark`, mark, 1024)
		const icon = document(1024, 1024, shadow + appIcon(concept, 0, 0, 1024))
		await writeSvgAndPng(`sonatario-${concept.id}-app-icon`, icon, 1024)
	}

	let board = `<rect width="1800" height="1070" fill="#F2F1ED"/>
		<text x="92" y="84" font-family="${typeface}" font-size="14" font-weight="600" letter-spacing="3" fill="#646872">LOGO STUDIES / 01</text>
		<text x="88" y="163" font-family="${typeface}" font-size="68" font-weight="500" letter-spacing="-2.8" fill="#20242D">Sonatario</text>
		${shadow}`

	for (let index = 0; index < concepts.length; index++) {
		const concept = concepts[index]
		const x = 80 + index * 554
		board += `<rect x="${x}" y="258" width="532" height="748" rx="25" fill="${paper}" stroke="${index === 0 ? '#CED8F0' : '#E4E3DF'}" stroke-width="${index === 0 ? '2' : '1'}"/>
			<text x="${x + 32}" y="302" font-family="${typeface}" font-size="12" letter-spacing="1.8" font-weight="600" fill="${concept.color}">${concept.label}</text>
			${appIcon(concept, x + 136, 340, 260)}
			<text x="${x + 266}" y="661" text-anchor="middle" font-family="${typeface}" font-size="42" font-weight="500" letter-spacing="-1.3" fill="#20242D">Sonatario</text>
			<path d="M${x + 32} 735H${x + 500}" stroke="#E6E5E1"/>
			<text x="${x + 32}" y="779" font-family="${typeface}" font-size="13" font-weight="500" fill="#858892">THE SYMBOL</text>
			${glyph(concept.shape, x + 26, 800, 108, concept.color)}
			${glyph(concept.shape, x + 156, 820, 64, '#262A32')}
			<rect x="${x + 246}" y="809" width="88" height="88" rx="19" fill="#252A34"/>
			${glyph(concept.shape, x + 258, 821, 64, '#FFFFFF', '#252A34')}
			${glyph(concept.shape, x + 389, 842, 24, concept.color)}
			${glyph(concept.shape, x + 458, 846, 16, concept.color)}
			<text x="${x + 401}" y="921" text-anchor="middle" font-family="${typeface}" font-size="11" fill="#92959B">24 px</text>
			<text x="${x + 466}" y="921" text-anchor="middle" font-family="${typeface}" font-size="11" fill="#92959B">16 px</text>`
	}
	await writeSvgAndPng('sonatario-logo-directions', document(1800, 1070, board), 1800)

	const concept = concepts[0]
	const lockup = document(1200, 350, `<rect width="1200" height="350" fill="${paper}"/>${glyph('flow', 65, 57, 230, ink)}<text x="330" y="207" font-family="${typeface}" font-size="106" font-weight="500" letter-spacing="-3.6" fill="#20242D">Sonatario</text>`)
	await writeSvgAndPng('sonatario-a-wordmark', lockup, 1800)

	let detail = `<rect width="1600" height="1040" fill="#F2F1ED"/>${shadow}
		<text x="80" y="77" font-family="${typeface}" font-size="14" font-weight="600" letter-spacing="2.5" fill="#6D7482">SONATARIO</text>
		<rect x="64" y="116" width="960" height="852" rx="28" fill="${paper}"/>
		${glyph('flow', 276, 179, 526, ink)}
		<text x="544" y="792" text-anchor="middle" font-family="${typeface}" font-size="77" font-weight="500" letter-spacing="-2.8" fill="#20242D">Sonatario</text>
		<rect x="1056" y="116" width="480" height="407" rx="28" fill="#E8ECF4"/>
		${appIcon(concept, 1171, 190, 248)}
		<rect x="1056" y="547" width="480" height="421" rx="28" fill="#222831"/>
		${glyph('flow', 1104, 660, 176, '#F6F7FA', '#222831')}
		${glyph('flow', 1313, 707, 88, '#F6F7FA', '#222831')}
		${glyph('flow', 1442, 733, 40, '#F6F7FA', '#222831')}`
	await writeSvgAndPng('sonatario-a-presentation', document(1600, 1040, detail), 1600)

	const rows = []
	for (const item of concepts) {
		for (const size of [16, 24, 32, 64, 128]) {
			const target = path.join(output, `sonatario-${item.id}-${size}.png`)
			const source = document(256, 256, glyph(item.shape, 0, 0, 256, item.color))
			await sharp(Buffer.from(source)).resize(size, size).png().toFile(target)
			rows.push({ input: target, left: 106 + [16, 24, 32, 64, 128].indexOf(size) * 170, top: 62 + concepts.indexOf(item) * 160 + Math.round((128 - size) / 2) })
		}
	}
	await sharp({ create: { width: 1000, height: 560, channels: 4, background: paper } }).composite(rows).png().toFile(path.join(output, 'sonatario-small-size-check.png'))
	console.log('Created three SVG logo concepts, app-icon previews, comparison board, recommended wordmark, and size proofs in ' + output)
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
