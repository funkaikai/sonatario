const fs = require('node:fs/promises')
const path = require('node:path')
const sharp = require('sharp')

const root = __dirname
const font = 'Helvetica Neue, Helvetica, Arial, PingFang SC, sans-serif'
const svg = (width, height, content, attributes = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${attributes}>${content}</svg>`
const label = (value, x, y, size = 15, color = '#94879F', extra = '') => `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" fill="${color}" ${extra}>${value}</text>`

function place(outline, x, y, width, height, color, stretch = 1.08) {
	const [left, top, right, bottom] = outline.bounds
	const scale = Math.min(width / ((right - left) * stretch), height / (bottom - top))
	const dx = x + (width - (right - left) * scale * stretch) / 2
	const dy = y + (height - (bottom - top) * scale) / 2
	return `<g transform="translate(${dx} ${dy}) scale(${scale * stretch} ${scale}) translate(${-left} ${-top})"><path d="${outline.path}" fill="${color}"/></g>`
}

function definitions(p) {
	return `<defs><linearGradient id="lavender" x1="0" y1="1" x2="1" y2="0"><stop stop-color="${p.iconStart}"/><stop offset="1" stop-color="${p.iconEnd}"/></linearGradient><filter id="shadow" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="5"/></filter></defs>`
}

function icon(concept, p, x, y, size, filled = true) {
	return `<g transform="translate(${x} ${y}) scale(${size / 256})">
		<rect x="15" y="19" width="226" height="226" rx="52" fill="${p.iconInk}" opacity=".1" filter="url(#shadow)"/>
		<rect x="15" y="12" width="226" height="226" rx="52" fill="${filled ? 'url(#lavender)' : p.paper}" stroke="${filled ? '#C2B1DF' : '#E7DFEF'}"/>
		<path d="M68 13H188C217 13 240 36 240 65" fill="none" stroke="white" stroke-opacity=".45" stroke-width="1.5"/>
		${place(concept.initial, 69, 62, 118, 130, filled ? p.iconInk : p.primary, 1)}
	</g>`
}

async function save(name, source, width) {
	await fs.writeFile(path.join(root, `${name}.svg`), source)
	await sharp(Buffer.from(source)).resize({ width }).png().toFile(path.join(root, `${name}.png`))
}

async function main() {
	const p = JSON.parse(await fs.readFile(path.join(root, 'palette.json'), 'utf8'))
	const concepts = JSON.parse(await fs.readFile(path.join(root, '../wordmark-study/outlines.json'), 'utf8'))
	const concept = concepts[0]
	await save('sonatario-lavender-wordmark', svg(1800, 430, place(concept.wordmark, 80, 70, 1640, 290, p.primary), 'role="img" aria-label="Sonatario 淡紫色字标"'), 2400)
	await save('sonatario-lavender-wordmark-dark', svg(1800, 430, place(concept.wordmark, 80, 70, 1640, 290, p.onDark), 'role="img" aria-label="Sonatario 深色背景用淡紫字标"'), 2400)
	await save('sonatario-lavender-initial', svg(256, 256, place(concept.initial, 42, 32, 172, 192, p.primary, 1)), 1024)
	await save('sonatario-lavender-app-icon', svg(1024, 1024, definitions(p) + icon(concept, p, 0, 0, 1024)), 1024)
	await save('sonatario-lavender-app-icon-light', svg(1024, 1024, definitions(p) + icon(concept, p, 0, 0, 1024, false)), 1024)

	let board = `<rect width="1800" height="1170" fill="#F2EEF6"/>${definitions(p)}
		${label('Sonatario', 80, 71, 26, p.action)}
		${label('薰衣草紫', 1720, 69, 17, '#94879F', 'text-anchor="end"')}
		<rect x="64" y="106" width="1672" height="365" rx="24" fill="${p.paper}"/>
		${place(concept.wordmark, 151, 203, 1498, 154, p.primary)}
		<rect x="64" y="501" width="1095" height="350" rx="24" fill="${p.dark}"/>
		${place(concept.wordmark, 135, 593, 953, 123, p.onDark)}
		${place(concepts[1].wordmark, 354, 762, 515, 49, p.onDark, 1.02)}
		<rect x="1189" y="501" width="547" height="350" rx="24" fill="${p.tint}"/>
		${icon(concept, p, 1235, 572, 215)}
		${icon(concept, p, 1483, 572, 215, false)}
		<rect x="64" y="881" width="1672" height="225" rx="24" fill="${p.paper}"/>`
	for (const [index, color] of [p.primary, p.onDark, p.action, p.tint, p.paper].entries()) {
		const x = 102 + index * 312
		board += `<rect x="${x}" y="926" width="250" height="78" rx="12" fill="${color}" stroke="#D9CEE4" stroke-opacity=".45"/>${label(color, x, 1043, 14)}`
	}
	await save('sonatario-lavender-presentation', svg(1800, 1170, board), 1800)

	let comparison = `<rect width="1800" height="920" fill="#F2EEF6"/>${definitions(p)}
		${label('Sonatario', 80, 76, 27, p.action)}
		${label('淡紫色 · 字体对比', 1720, 73, 17, '#94879F', 'text-anchor="end"')}`
	for (const [index, c] of concepts.slice(0, 2).entries()) {
		const y = 124 + index * 366
		comparison += `<rect x="64" y="${y}" width="1672" height="336" rx="24" fill="${p.paper}"/>
			${label(c.id.toUpperCase(), 102, y + 47, 16, p.action)}
			${place(c.wordmark, 119, y + 93, 1240, 143, p.primary, c.id === 'a' ? 1.08 : 1.02)}
			<path d="M1415 ${y + 62}V${y + 275}" stroke="#E9E1F0"/>
			${icon(c, p, 1464, y + 77, 199)}`
	}
	await save('sonatario-lavender-type-comparison', svg(1800, 920, comparison), 1800)
	console.log('已生成淡紫色字标、深底版本、两款应用图标与字体对比。')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
