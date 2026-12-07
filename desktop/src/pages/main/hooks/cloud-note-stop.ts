import { executeCloudNotes, type CloudNoteStatus } from '~/lib/cloud-notes'
import { loadCloudNotesJournal, saveCloudNotesJournal, type CloudDocument, type Link } from '~/lib/cloud-notes-state'

export function blocksCloudSync(status?: CloudNoteStatus) {
	return status?.state === 'stopping' || status?.state === 'stopped' || status?.state === 'stopError'
}

export function restoredStop(stop: NonNullable<Link['stop']>): CloudNoteStatus {
	if (stop.state === 'stopped') return { state: 'stopped', message: '本篇已停止同步。' }
	return { state: 'stopError', message: stop.taskId ? '飞书删除任务待确认，请查询结果。' : '上次取消未完成，请继续处理。' }
}

// Run inside the shared journal lane after any already-issued write has settled.
export async function finishCloudNoteStop(id: string, connectionId: string, spaceId: string, path: string) {
	const journal = await loadCloudNotesJournal()
	const link = journal.links[id]
	if (journal.connectionId !== connectionId || !link?.stop) throw new Error('本篇的停止记录与当前飞书连接不匹配。')
	if (link.stop.state === 'stopped') return '本篇已停止同步。'
	if (!link.document && link.attempted) {
		const recovered = await executeCloudNotes<CloudDocument | null>({ op: 'recoverDoc', operationId: link.operationId, spaceId })
		if (!recovered || recovered.spaceId !== spaceId || !recovered.nodeToken || !recovered.docToken)
			throw new Error('上次建文档的结果不明确。请先在飞书核对，再重试。')
		link.document = recovered
		await saveCloudNotesJournal(journal)
	}
	if (link.document) {
		if (link.document.spaceId !== spaceId) throw new Error('飞书文档与已绑定知识库不匹配。')
		const remove = (taskId?: string) => executeCloudNotes<{ deleted: boolean; taskId?: string }>({
			op: 'deleteDoc', ...link.document, operationId: link.operationId, ...(taskId && { taskId }),
		})
		let result = await remove(link.stop.taskId)
		if (result?.deleted !== true && result?.taskId && !link.stop.taskId) {
			link.stop.taskId = result.taskId
			await saveCloudNotesJournal(journal)
			result = await remove(result.taskId)
		}
		if (result?.deleted !== true) throw new Error('飞书尚未确认删除，请稍后查询结果。')
	}
	journal.links[id] = { path, operationId: link.operationId, stop: { state: 'stopped' } }
	await saveCloudNotesJournal(journal)
	return link.document ? '飞书文档已删除，本地文稿已保留。' : '已取消排队，未创建飞书文档。'
}
