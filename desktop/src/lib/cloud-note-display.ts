import type { CloudNotePhase, CloudNoteStatus } from './cloud-notes'

export const cloudPhaseLabels: Record<CloudNotePhase, string> = {
	prepare: '准备本篇内容',
	compare: '核对飞书版本',
	write: '写入飞书',
	images: '同步图片',
	pull: '保存飞书修改到本机',
	verify: '确认同步结果',
}

export function cloudStatusLabel(status: CloudNoteStatus | undefined, paused: boolean) {
	if (status?.state === 'stopping') return '正在取消同步'
	if (status?.state === 'stopError') return '取消结果待处理'
	if (status?.state === 'stopped') return '已取消同步'
	if (paused) return '已暂停'
	if (!status) return '尚未核对'
	switch (status.state) {
		case 'queued': return status.ahead && status.ahead > 0 ? `排队中 · 前面 ${status.ahead} 项` : '排队中'
		case 'pending': return '等待同步条件'
		case 'syncing':
			if (status.phase === 'images' && status.totalImages !== undefined && status.completedImages !== undefined) {
				return `图片已确认 ${status.completedImages} / ${status.totalImages}`
			}
			return status.phase ? cloudPhaseLabels[status.phase] : '同步中'
		case 'synced': return '已同步'
		case 'attention': return '待核对'
		case 'error': return '同步失败'
	}
}

export function cloudConfirmedTime(value?: number) {
	if (!value || !Number.isFinite(value)) return undefined
	const date = new Date(value)
	if (!Number.isFinite(date.getTime())) return undefined
	return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}
