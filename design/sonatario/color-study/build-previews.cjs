const fs = require('node:fs/promises')
const path = require('node:path')
const sharp = require('sharp')

const root = __dirname
const uiFont = 'Helvetica Neue, Helvetica, Arial, PingFang SC, sans-serif'
const dark = '#181818'
const muted = '#858E91'
const svg = (width, height, content, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${extra}>${content}</svg>`
const text = (value, x, y, size = 16, color = muted, weight = 400, extra = '') => `<text x="${x}" y="${y}" font-family="${uiFont}" font-size="${size}" fill="${color}" font-weight="${weight}" ${extra}>${value}</text>`

function place(outline, x, y, width, height, color, stretch = 1.08) {
	const [left, top, right, bottom] = outline.bounds
	const scale = Math.min(width / ((right - left) * stretch), height / (bottom - top))
	const dx = x + (width - (right - left) * scale * stretch) / 2
	const dy = y + (height - (bottom - top) * scale) / 2
	return `<g transform="translate(${dx} ${dy}) scale(${scale * stretch} ${scale}) translate(${-left} ${-top})"><path d="${outline.path}" fill="${color}"/></g>`
}

function definitions(palettes) {
	return `<defs><filter id="shadow" x="-30%" y="-30%" width="160%" height="175%"><feGaussianBlur stdDeviation="5"/></filter>${palettes.map(p => `<linearGradient id="icon-${p.id}" x1="0" y1="1" x2="1" y2="0"><stop stop-color="${p.deep}"/><stop offset="1" stop-color="${p.iconEnd}"/></linearGradient>`).join('')}</defs>`
}

function icon(concept, palette, x, y, size, filled = true) {
	const fill = filled ? `url(#icon-${palette.id})` : palette.paper
	const color = filled ? palette.paper : palette.primary
	return `<g transform="translate(${x} ${y}) scale(${size / 256})">
		<rect x="15" y="19" width="226" height="226" rx="52" fill="${palette.deep}" opacity=".13" filter="url(#shadow)"/>
		<rect x="15" y="12" width="226" height="226" rx="52" fill="${fill}" stroke="${filled ? palette.primary : '#E0E6E3'}" stroke-width="1"/>
		<path d="M68 13H188C217 13 240 36 240 65" fill="none" stroke="white" stroke-opacity=".3" stroke-width="1.5"/>
		${place(concept.initial, 69, 62, 118, 130, color, 1)}
	</g>`
}

function swatch(color, x, y, width = 140, height = 42) {
	return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10" fill="${color}" stroke="#597879" stroke-opacity=".12"/>${text(color.toUpperCase(), x, y + height + 27, 13, '#7A8587', 400, 'letter-spacing=".5"')}`
}

function luminance(hex) {
	const channels = hex.match(/[a-f\d]{2}/gi).map(value => parseInt(value, 16) / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
	return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function contrast(a, b) {
	const x = luminance(a), y = luminance(b)
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

async function save(name, source, width) {
	await fs.writeFile(path.join(root, `${name}.svg`), source)
	await sharp(Buffer.from(source)).resize({ width }).png().toFile(path.join(root, `${name}.png`))
}

function appPreview(concept, palette, x, y, width, night = false) {
	const bg = night ? '#181818' : '#FFFFFF'
	const sidebar = night ? '#212121' : '#F9F9F9'
	const border = night ? '#303030' : '#E6E6E6'
	const foreground = night ? '#ECECEC' : '#303A3E'
	const secondary = night ? '#9AA4A6' : '#8A9294'
	const brand = night ? palette.onDark : palette.primary
	const active = night ? '#25383C' : palette.tint
	let result = `<g transform="translate(${x} ${y}) scale(${width / 1320})">
		<rect width="1320" height="770" rx="20" fill="${bg}" stroke="${border}"/>
		<path d="M20 0H255V770H20Q0 770 0 750V20Q0 0 20 0Z" fill="${sidebar}"/>
		<path d="M255 0V770" stroke="${border}"/>
		<circle cx="25" cy="24" r="5" fill="#E6A19A"/><circle cx="43" cy="24" r="5" fill="#E2C486"/><circle cx="61" cy="24" r="5" fill="#A5C5A4"/>
		${place(concept.wordmark, 22, 64, 208, 31, brand)}
		<rect x="17" y="127" width="220" height="42" rx="10" fill="${active}"/>
		${text('+', 33, 154, 23, brand)}${text('新建转录', 64, 153, 14, brand, 500)}
		${text('最近文稿', 28, 219, 12, secondary)}
		<rect x="17" y="238" width="220" height="65" rx="10" fill="${night ? '#2C2C2C' : '#F0F0F0'}"/>
		${text('产品访谈', 30, 264, 14, foreground, 500)}${text('今天 · 24 分钟', 30, 286, 11, secondary)}
		${text('播客摘录', 30, 337, 14, foreground)}${text('昨天 · 42 分钟', 30, 359, 11, secondary)}
		${text('会议记录', 30, 409, 14, foreground)}${text('昨天 · 18 分钟', 30, 431, 11, secondary)}
		${text('设置', 30, 730, 13, secondary)}
		${text('产品访谈', 298, 45, 15, foreground, 500)}
		${text('原文', 299, 99, 14, secondary)}
		${text('阅读稿', 368, 99, 14, brand, 500)}
		<rect x="368" y="112" width="44" height="2.5" rx="1.25" fill="${brand}"/>
		<path d="M285 120H1290" stroke="${border}"/>
		${text('产品访谈', 362, 203, 31, foreground, 500)}
		${text('今天 14:30 · 24 分钟 · 阅读稿', 363, 240, 13, secondary)}
		<rect x="361" y="281" width="843" height="73" rx="12" fill="${night ? '#212121' : '#F8F9F9'}" stroke="${border}"/>
		<circle cx="397" cy="318" r="17" fill="${active}"/>
		<path d="M393 310L405 318L393 326Z" fill="${brand}"/>
		${text('00:00', 1100, 323, 12, secondary)}`
	const levels = [7, 12, 22, 16, 29, 34, 23, 12, 17, 30, 40, 24, 13, 8, 19, 32, 26, 17, 11, 21, 35, 42, 24, 16, 28, 37, 26, 13, 21, 29, 16, 9, 18, 27, 36, 24, 12, 20, 28, 13, 7, 16, 25, 14, 8, 13, 23, 29, 15, 9, 17, 26, 13, 20]
	for (let index = 0; index < levels.length; index++) {
		result += `<rect x="${445 + index * 11}" y="${318 - levels[index] / 2}" width="3.5" height="${levels[index]}" rx="1.75" fill="${brand}" opacity="${index < 19 ? '.9' : '.28'}"/>`
	}
	result += `${text('关于声音与记录', 363, 408, 20, foreground, 500)}
		${text('好的记录，始于专注的倾听。我们在访谈中谈到，', 363, 449, 17, foreground)}
		${text('人们需要随时回到原始声音，也需要清晰、易读的文稿。', 363, 484, 17, foreground)}
		${text('整理后的内容，应当保留表达的语气与上下文。', 363, 519, 17, foreground)}
		${text('从想法到文稿', 363, 584, 20, foreground, 500)}
		${text('这次交流围绕真实的工作习惯展开，涵盖了访谈、', 363, 625, 17, foreground)}
		${text('学习笔记，以及日常会议内容的整理方式。', 363, 660, 17, foreground)}
		<rect x="1114" y="688" width="112" height="35" rx="10" fill="${palette.primary}"/>
		${text('导出文稿', 1142, 711, 13, '#FFFFFF', 500)}
		</g>`
	return result
}

async function main() {
	const palettes = JSON.parse(await fs.readFile(path.join(root, 'palettes.json'), 'utf8'))
	const concepts = JSON.parse(await fs.readFile(path.join(root, '../wordmark-study/outlines.json'), 'utf8'))
	const concept = concepts[0]
	for (const palette of palettes) {
		const defs = definitions([palette])
		await save(`sonatario-${palette.id}-wordmark`, svg(1800, 430, place(concept.wordmark, 80, 70, 1640, 290, palette.primary), `role="img" aria-label="SONATARIO ${palette.name}字标"`), 2400)
		await save(`sonatario-${palette.id}-wordmark-dark`, svg(1800, 430, place(concept.wordmark, 80, 70, 1640, 290, palette.onDark), `role="img" aria-label="SONATARIO ${palette.name}深色模式字标"`), 2400)
		await save(`sonatario-${palette.id}-initial`, svg(256, 256, place(concept.initial, 42, 32, 172, 192, palette.primary, 1)), 1024)
		await save(`sonatario-${palette.id}-app-icon`, svg(1024, 1024, defs + icon(concept, palette, 0, 0, 1024)), 1024)
		await save(`sonatario-${palette.id}-app-icon-light`, svg(1024, 1024, defs + icon(concept, palette, 0, 0, 1024, false)), 1024)
	}

	let board = `<rect width="1800" height="1320" fill="#F1F3F2"/>${definitions(palettes)}
		${text('Sonatario', 86, 82, 31, palettes[0].primary, 500)}
		${text('配色方案', 1714, 78, 17, muted, 400, 'text-anchor="end"')}`
	for (let index = 0; index < palettes.length; index++) {
		const p = palettes[index]
		const y = 132 + index * 382
		board += `<rect x="72" y="${y}" width="1656" height="350" rx="23" fill="${p.paper}" stroke="${index === 0 ? '#B4D4D7' : '#E0E5E2'}" stroke-width="${index === 0 ? 1.8 : 1}"/>
			${text(`${String(index + 1).padStart(2, '0')}  ${p.name}`, 109, y + 47, 19, p.primary, 500)}
			${place(concept.wordmark, 111, y + 107, 1010, 130, p.primary)}
			${[p.primary, p.onDark, p.tint, p.paper].map((color, i) => `<rect x="${112 + i * 44}" y="${y + 285}" width="28" height="20" rx="5" fill="${color}" stroke="${p.primary}" stroke-opacity=".15"/>`).join('')}
			${text(p.primary, 314, y + 301, 14, '#76858A', 400, 'letter-spacing=".8"')}
			<rect x="1160" y="${y + 20}" width="548" height="310" rx="15" fill="${dark}"/>
			${place(concept.wordmark, 1206, y + 68, 456, 69, p.onDark)}
			${icon(concept, p, 1380, y + 171, 112)}`
	}
	await save('sonatario-color-directions', svg(1800, 1320, board), 1800)

	const p = palettes[0]
	let detail = `<rect width="1800" height="1210" fill="#F0F4F2"/>${definitions([p])}
		${text('Sonatario', 80, 72, 26, p.primary, 500)}
		${text('01  潮汐青', 1720, 70, 17, muted, 400, 'text-anchor="end"')}
		<rect x="64" y="106" width="1672" height="374" rx="24" fill="${p.paper}"/>
		${place(concept.wordmark, 151, 199, 1498, 158, p.primary)}
		<rect x="64" y="510" width="1095" height="360" rx="24" fill="${dark}"/>
		${place(concept.wordmark, 135, 603, 953, 124, p.onDark)}
		${place(concept.wordmark, 384, 789, 455, 42, p.onDark)}
		<rect x="1189" y="510" width="547" height="360" rx="24" fill="${p.tint}"/>
		${icon(concept, p, 1235, 586, 215)}
		${icon(concept, p, 1483, 586, 215, false)}
		<rect x="64" y="900" width="1672" height="246" rx="24" fill="${p.paper}"/>
		${text('品牌色', 102, 949, 15, '#76858A')}
		${swatch(p.primary, 102, 975, 250, 70)}
		${swatch(p.deep, 414, 975, 250, 70)}
		${swatch(p.onDark, 726, 975, 250, 70)}
		${swatch(p.tint, 1038, 975, 250, 70)}
		${swatch(p.paper, 1350, 975, 250, 70)}`
	await save('sonatario-tide-presentation', svg(1800, 1210, detail), 1800)

	let application = `<rect width="1800" height="1310" fill="#F0F4F2"/>
		${text('Sonatario', 86, 79, 28, p.primary, 500)}
		${text('配色应用预览', 1714, 76, 17, muted, 400, 'text-anchor="end"')}
		${appPreview(concept, p, 76, 122, 1648)}
		<rect x="76" y="1128" width="1648" height="111" rx="20" fill="${dark}"/>
		${place(concept.wordmark, 108, 1164, 260, 36, p.onDark)}
		<rect x="408" y="1158" width="145" height="45" rx="10" fill="#25383C"/>
		${text('新建转录', 448, 1186, 14, p.onDark, 500)}
		${text('产品访谈', 630, 1186, 17, '#ECECEC', 500)}
		${text('阅读稿', 855, 1186, 15, p.onDark, 500)}
		<rect x="855" y="1209" width="44" height="2" rx="1" fill="${p.onDark}"/>
		<rect x="1513" y="1159" width="158" height="44" rx="10" fill="${p.primary}"/>
		${text('导出文稿', 1564, 1187, 14, '#FFFFFF', 500)}`
	await save('sonatario-tide-app-preview', svg(1800, 1310, application), 1800)

	let typeComparison = `<rect width="1800" height="1250" fill="#F0F4F2"/>${definitions([p])}
		${text('Sonatario', 86, 82, 31, p.primary, 500)}
		${text('潮汐青 · 字体对比', 1714, 78, 17, muted, 400, 'text-anchor="end"')}`
	for (let index = 0; index < concepts.length; index++) {
		const c = concepts[index]
		const y = 126 + index * 361
		typeComparison += `<rect x="72" y="${y}" width="1656" height="330" rx="23" fill="${p.paper}" stroke="#DBE5E0"/>
			${text(c.id.toUpperCase(), 109, y + 47, 16, p.primary, 500)}
			${place(c.wordmark, 128, y + 93, 1240, 143, p.primary, c.id === 'a' ? 1.08 : 1.02)}
			<path d="M1421 ${y + 60}V${y + 270}" stroke="#DFE7E1"/>
			${icon(c, p, 1468, y + 74, 198)}`
	}
	await save('sonatario-tide-type-comparison', svg(1800, 1250, typeComparison), 1800)

	const checks = palettes.map(palette => ({
		palette: palette.id,
		primaryOnWhite: contrast(palette.primary, '#FFFFFF'),
		primaryOnPaper: contrast(palette.primary, palette.paper),
		onDark: contrast(palette.onDark, dark),
		iconStart: contrast(palette.paper, palette.deep),
		iconEnd: contrast(palette.paper, palette.iconEnd),
	}))
	for (const check of checks) {
		for (const [name, ratio] of Object.entries(check)) {
			if (name !== 'palette' && ratio < 4.5) throw new Error(`${check.palette}/${name}: contrast ${ratio.toFixed(2)} below 4.5`)
		}
	}
	await fs.writeFile(path.join(root, 'contrast-checks.json'), JSON.stringify(checks, null, 2) + '\n')
	console.log('已生成三组品牌配色与潮汐青应用预览；主字标、深色字标及图标端点对比度均超过 4.5:1。')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
