const fs = require('node:fs/promises')
const path = require('node:path')
const sharp = require('sharp')

const root = __dirname
const ink = '#1C1C1E'
const paper = '#FCFBF8'
const uiFont = 'Helvetica Neue, Helvetica, Arial, sans-serif'
const svg = (width, height, content, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${extra}>${content}</svg>`

function place(outline, x, y, width, height, color = ink, stretch = 1) {
	const [left, top, right, bottom] = outline.bounds
	const scale = Math.min(width / ((right - left) * stretch), height / (bottom - top))
	const dx = x + (width - (right - left) * scale * stretch) / 2
	const dy = y + (height - (bottom - top) * scale) / 2
	return `<g transform="translate(${dx} ${dy}) scale(${scale * stretch} ${scale}) translate(${-left} ${-top})"><path d="${outline.path}" fill="${color}"/></g>`
}

function icon(concept, x, y, size) {
	return `<g transform="translate(${x} ${y}) scale(${size / 256})"><rect x="10" y="15" width="236" height="236" rx="54" fill="#000" opacity=".06" filter="url(#shadow)"/><rect x="10" y="8" width="236" height="236" rx="54" fill="${paper}" stroke="#E1E0DC" stroke-width="1"/>${place(concept.initial, 66, 58, 124, 136)}</g>`
}

const shadow = '<defs><filter id="shadow" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="6"/></filter></defs>'

async function save(name, source, width) {
	await fs.writeFile(path.join(root, `${name}.svg`), source)
	await sharp(Buffer.from(source)).resize({ width }).png().toFile(path.join(root, `${name}.png`))
}

async function main() {
	const concepts = JSON.parse(await fs.readFile(path.join(root, 'outlines.json'), 'utf8'))
	const stretches = { a: 1.08, b: 1.02, c: 1.02 }
	for (const concept of concepts) {
		await save(`sonatario-${concept.id}-wordmark`, svg(1800, 430, place(concept.wordmark, 80, 70, 1640, 290, ink, stretches[concept.id]), `role="img" aria-label="${concept.text}"`), 2400)
		await save(`sonatario-${concept.id}-wordmark-white`, svg(1800, 430, place(concept.wordmark, 80, 70, 1640, 290, '#FFFFFF', stretches[concept.id]), `role="img" aria-label="${concept.text}"`), 2400)
		await save(`sonatario-${concept.id}-initial`, svg(256, 256, place(concept.initial, 42, 32, 172, 192)), 1024)
		await save(`sonatario-${concept.id}-app-icon`, svg(1024, 1024, shadow + icon(concept, 0, 0, 1024)), 1024)
	}

	let board = `<rect width="1800" height="1280" fill="#F0EFEB"/>${shadow}
		<text x="90" y="83" font-family="${uiFont}" font-size="25" font-weight="500" letter-spacing="-.5" fill="${ink}">Sonatario</text>`
	for (let index = 0; index < concepts.length; index++) {
		const concept = concepts[index]
		const y = 132 + index * 374
		board += `<rect x="72" y="${y}" width="1656" height="346" rx="22" fill="${paper}" stroke="#E2E1DC"/>
			<text x="108" y="${y + 48}" font-family="${uiFont}" font-size="14" font-weight="500" fill="#737579">${concept.id.toUpperCase()}</text>
			${place(concept.wordmark, 132, y + 94, 1240, 146, ink, stretches[concept.id])}
			<path d="M1421 ${y + 64}V${y + 282}" stroke="#E5E4DF"/>
			${icon(concept, 1470, y + 77, 194)}`
	}
	await save('sonatario-wordmark-directions', svg(1800, 1280, board), 1800)

	const preferred = concepts[0]
	let presentation = `<rect width="1800" height="1100" fill="#F0EFEB"/>${shadow}
		<rect x="64" y="64" width="1672" height="486" rx="24" fill="${paper}"/>
		${place(preferred.wordmark, 151, 212, 1498, 164, ink, stretches.a)}
		<rect x="64" y="582" width="1110" height="454" rx="24" fill="${ink}"/>
		${place(preferred.wordmark, 132, 701, 974, 136, paper, stretches.a)}
		${place(preferred.wordmark, 356, 924, 526, 44, paper, stretches.a)}
		<rect x="1206" y="582" width="530" height="454" rx="24" fill="#E7E7E4"/>
		${icon(preferred, 1341, 665, 260)}`
	await save('sonatario-a-presentation', svg(1800, 1100, presentation), 1800)

	let sizeProof = '<rect width="1500" height="660" fill="#FFFFFF"/>'
	for (let index = 0; index < concepts.length; index++) {
		const concept = concepts[index]
		const y = 44 + index * 210
		sizeProof += `<text x="32" y="${y + 26}" font-family="${uiFont}" font-size="14" fill="#737579">${concept.id.toUpperCase()}</text>`
		for (const [column, width] of [480, 240, 120].entries()) {
			const x = [92, 694, 1136][column]
			sizeProof += place(concept.wordmark, x, y + 18, width, 76, ink, stretches[concept.id])
			sizeProof += `<text x="${x}" y="${y + 139}" font-family="${uiFont}" font-size="12" fill="#8B8C90">${width} px</text>`
			const output = svg(width, 100, place(concept.wordmark, 0, 0, width, 100, ink, stretches[concept.id]))
			await sharp(Buffer.from(output)).png().toFile(path.join(root, `sonatario-${concept.id}-${width}.png`))
		}
	}
	await save('sonatario-wordmark-size-check', svg(1500, 660, sizeProof), 1500)
	console.log(`已生成三组字标、反白、首字母及应用图标预览：${root}`)
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
