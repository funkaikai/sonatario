import { dirname, downloadDir, join } from '@tauri-apps/api/path'
import * as dialog from '@tauri-apps/plugin-dialog'
import * as fs from '@tauri-apps/plugin-fs'
import { projectExportFilename } from './project-name'
import { buildIllustratedSections, illustratedImageBytes, readIllustratedImage, type IllustratedNote } from './illustrated-notes'
import { formatTimestamp, type Segment } from './transcript'

const timestamp = (time: number) => formatTimestamp(time, false, '.', false)

function escapeHtml(value: string) {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}
function markdownText(value: string) {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/([\\`*_{}[\]()#+.!|~-])/g, '\\$1')
}

export function serializeIllustratedHtml(note: IllustratedNote, segments: Segment[], title: string, images: string[]): string {
	const sections = buildIllustratedSections(note, segments)
	if (images.length !== sections.length) throw new Error('截图尚未读取完整。')
	const body = sections.map(({ frame, end, segments }, index) => {
		illustratedImageBytes(images[index])
		const time = `${timestamp(frame.time)} – ${timestamp(end)}`
		return `<section><figure><img src="${images[index]}" alt="视频 ${escapeHtml(timestamp(frame.time))} 的截图"><figcaption>${time}</figcaption></figure>${segments.map((segment) => `<p>${escapeHtml(segment.text).replace(/\r?\n/g, '<br>')}</p>`).join('\n')}</section>`
	}).join('\n')
	return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeHtml(title)}</title><style>body{margin:0;color:#222;background:#fff;font:16px/1.8 system-ui,sans-serif}main{max-width:920px;margin:auto;padding:36px 24px}h1{font-size:28px;line-height:1.3}section{margin:36px 0}figure{margin:0 0 20px}img{display:block;max-width:100%;height:auto;border-radius:10px}figcaption,.note{color:#666;font-size:13px}p{white-space:normal;overflow-wrap:anywhere}@media print{section{break-inside:avoid}main{padding:0}}</style></head><body><main><h1>${escapeHtml(title)}</h1><p class="note">截图按时间对应原始讲解，未进行视觉语义核对。${note.limited ? '截图数量达到上限，部分画面未收录。' : ''}</p>${body}</main></body></html>`
}

export function serializeIllustratedMarkdown(note: IllustratedNote, segments: Segment[], title: string, imagesFolder: string): string {
	if (!/^illustrated-[a-zA-Z0-9-]+$/.test(imagesFolder)) throw new Error('导出图片目录无效。')
	const sections = buildIllustratedSections(note, segments).map(({ frame, end, segments }) => {
		const time = `${timestamp(frame.time)} – ${timestamp(end)}`
		return `## ${time}\n\n![视频 ${timestamp(frame.time)} 的截图](./${imagesFolder}/${frame.image})\n\n${segments.map((segment) => markdownText(segment.text)).join('\n\n')}`
	})
	return `# ${markdownText(title)}\n\n截图按时间对应原始讲解，未进行视觉语义核对。${note.limited ? '截图数量达到上限，部分画面未收录。' : ''}\n\n${sections.join('\n\n')}\n`
}

/** Markdown uses a fresh sibling attachment folder; HTML embeds JPEGs and is a single portable file. */
export async function exportIllustratedNote(note: IllustratedNote, segments: Segment[], title: string, format: 'html' | 'md'): Promise<boolean> {
	const filename = projectExportFilename(title, format)
	let defaultPath = filename
	try { defaultPath = await join(await downloadDir(), filename) } catch { /* Let the save dialog choose its default folder. */ }
	const target = await dialog.save({ defaultPath, canCreateDirectories: true, filters: [{ name: format === 'html' ? '图文网页' : 'Markdown 与图片', extensions: [format] }] })
	if (!target) return false
	const validated = buildIllustratedSections(note, segments)
	const images: string[] = []
	let total = 0
	for (const { frame } of validated) {
		const image = await readIllustratedImage(note.directory, frame.image)
		total += image.length
		if (total > 96 * 1024 * 1024) throw new Error('图文导出超过大小限制，请减少截图后重试。')
		images.push(image)
	}
	if (format === 'html') {
		await fs.writeTextFile(target, serializeIllustratedHtml(note, segments, title, images))
		return true
	}
	// Never follow an existing images directory, which could be a symbolic link or belong to
	// an earlier export. mkdir without recursive must create this exact fresh directory.
	const folder = `illustrated-${crypto.randomUUID()}`
	const directory = await join(await dirname(target), folder)
	await fs.mkdir(directory)
	try {
		for (let index = 0; index < validated.length; index++) {
			await fs.writeFile(await join(directory, validated[index].frame.image), illustratedImageBytes(images[index]))
		}
		await fs.writeTextFile(target, serializeIllustratedMarkdown(note, segments, title, folder))
	} catch (error) {
		await fs.remove(directory, { recursive: true }).catch(() => undefined)
		throw error
	}
	return true
}
