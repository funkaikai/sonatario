// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { ProcessFlow } from '../lib/process-flow'
import ProcessFlowPanel from './process-flow-panel'

const { canvas, initialized, fitView } = vi.hoisted(() => ({ canvas: vi.fn(), initialized: { value: false }, fitView: vi.fn() }))
vi.mock('@xyflow/react', () => ({
	ReactFlow: (props: Record<string, unknown>) => {
		canvas(props)
		return <div data-testid="flow-canvas">
			{(props.nodes as { id: string }[]).map((node, index) => <div className="react-flow__node" data-id={node.id} data-index={index} key={node.id} />)}
			{props.children as ReactNode}
		</div>
	},
	ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
	useReactFlow: () => ({ fitView }), useNodesInitialized: () => initialized.value,
	Handle: () => null, Background: () => null,
	Position: { Top: 'top', Bottom: 'bottom', Right: 'right' },
	MarkerType: { ArrowClosed: 'arrowclosed' }, BackgroundVariant: { Dots: 'dots' },
}))
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); initialized.value = false })

const flow: ProcessFlow = {
	id: 'recording', title: '会议录音', description: '正在语音转录',
	steps: [
		{ id: 'input', label: '输入内容', detail: '已选择本地文件', status: 'done' },
		{ id: 'transcribe', label: '语音转录', detail: '阿里云百炼', status: 'running' },
		{ id: 'proofread', label: '校对整理', detail: '等待原文', status: 'pending' },
		{ id: 'summary', label: '生成摘要', detail: '等待原文', status: 'pending' },
	],
	links: [{ source: 'input', target: 'transcribe' }, { source: 'transcribe', target: 'proofread' }, { source: 'transcribe', target: 'summary' }],
}

function canvasProps() { return canvas.mock.calls[canvas.mock.calls.length - 1][0] }

describe('process flow panel', () => {
	it('exposes every stage and current status without requiring canvas interaction', () => {
		render(<ProcessFlowPanel flow={flow} />)
		const list = screen.getByRole('list', { name: '处理步骤' })
		expect(within(list).getAllByRole('listitem')).toHaveLength(4)
		expect(within(list).getByText('语音转录：进行中，阿里云百炼').getAttribute('aria-current')).toBe('step')
		expect(screen.getByRole('status').textContent).toBe('正在语音转录')
		const props = canvasProps()
		for (const key of ['nodesDraggable', 'nodesConnectable', 'elementsSelectable', 'edgesReconnectable', 'panOnDrag', 'zoomOnScroll', 'zoomOnPinch', 'zoomOnDoubleClick']) expect(props[key]).toBe(false)
		expect(props.preventScrolling).toBe(false)
		expect(props.proOptions).toEqual({ hideAttribution: true })
	})
	it('preserves parallel branches and only marks the connection to the running stage', () => {
		render(<ProcessFlowPanel flow={flow} />)
		const { edges } = canvasProps()
		expect(edges.map(({ source, target }: { source: string; target: string }) => [source, target])).toEqual([
			['input', 'transcribe'], ['transcribe', 'proofread'], ['transcribe', 'summary'],
		])
		expect(edges[0].className).toBe('process-flow-edge--active')
		expect(edges[1].className).toBeUndefined()
		expect(edges[2].sourceHandle).toBe('branch-out')
		expect(edges[2].targetHandle).toBe('branch-in')
	})

	it('replaces the previous task and exposes failure, cancellation and skipped states', () => {
		const { rerender } = render(<ProcessFlowPanel flow={flow} />)
		rerender(<ProcessFlowPanel flow={{
			id: 'failed', title: '另一个任务', description: '下载失败', links: [],
			steps: [
				{ id: 'download', label: '下载媒体', detail: '网络连接中断', status: 'error' },
				{ id: 'transcribe', label: '语音转录', detail: '', status: 'cancelled' },
				{ id: 'proofread', label: '校对整理', detail: '', status: 'skipped' },
			],
		}} />)
		expect(screen.queryByText('会议录音')).toBeNull()
		expect(screen.getByText('下载媒体：失败，网络连接中断')).toBeTruthy()
		expect(screen.getByText('语音转录：已取消')).toBeTruthy()
		expect(screen.getByText('校对整理：已跳过')).toBeTruthy()
		expect(canvasProps().nodes.map(({ id }: { id: string }) => id)).toEqual(['download', 'transcribe', 'proofread'])
	})

	it('shows a pending outline if the supplied graph is empty', () => {
		render(<ProcessFlowPanel flow={{ id: 'idle', title: '', description: '', steps: [], links: [] }} />)
		expect(screen.getByText('等待开始')).toBeTruthy()
		expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(3)
		expect(canvasProps().nodes.every(({ data }: { data: { step: { status: string } } }) => data.step.status === 'pending')).toBe(true)
		expect(screen.queryByRole('button')).toBeNull()
	})

	it('follows stage transitions after layout, preserves manual scroll on progress and stays put when done', () => {
		initialized.value = true
		let nextFrame = 0
		const frames = new Map<number, FrameRequestCallback>()
		vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame })
		vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
		vi.stubGlobal('matchMedia', () => ({ matches: true }))
		const flushFrames = () => {
			while (frames.size) { const batch = Array.from(frames.values()); frames.clear(); batch.forEach((callback) => callback(0)) }
		}
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
			const viewport = this.closest('.process-flow-panel__canvas')!
			const top = this.classList.contains('react-flow__node') ? Number(this.dataset.index) * 112 + 20 - viewport.scrollTop : 0
			const height = this.classList.contains('react-flow__node') ? 84 : 200
			return { top, bottom: top + height, height, left: 0, right: 280, width: 280, x: 0, y: top, toJSON: () => ({}) }
		})
		const current: ProcessFlow = { ...flow, steps: flow.steps.map((step) => ({ ...step, status: step.id === 'summary' ? 'running' : 'done' })) }
		const { container, rerender } = render(<ProcessFlowPanel flow={current} />)
		const viewport = container.querySelector<HTMLDivElement>('.process-flow-panel__canvas')!
		const scrollTo = vi.fn((options: ScrollToOptions) => { viewport.scrollTop = options.top || 0 })
		viewport.scrollTo = scrollTo as typeof viewport.scrollTo
		flushFrames()
		expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 306, behavior: 'instant' })

		viewport.scrollTop = 12
		rerender(<ProcessFlowPanel flow={{ ...current, description: '摘要已生成一半', steps: current.steps.map((step) => ({ ...step, detail: '进度更新' })) }} />)
		flushFrames()
		expect(scrollTo).toHaveBeenCalledOnce()
		expect(viewport.scrollTop).toBe(12)

		rerender(<ProcessFlowPanel flow={{ ...current, steps: current.steps.map((step) => ({ ...step, status: step.id === 'proofread' ? 'error' : 'done' })) }} />)
		flushFrames()
		expect(scrollTo).toHaveBeenLastCalledWith({ top: 194, behavior: 'instant' })
		expect(scrollTo).toHaveBeenCalledTimes(2)

		rerender(<ProcessFlowPanel flow={{ ...current, steps: current.steps.map((step) => ({ ...step, status: 'done' })) }} />)
		flushFrames()
		expect(scrollTo).toHaveBeenCalledTimes(2)
		expect(viewport.scrollTop).toBe(194)

		vi.stubGlobal('matchMedia', () => ({ matches: false }))
		const cancelled: ProcessFlow = { ...current, steps: current.steps.map((step) => ({ ...step, status: step.id === 'summary' ? 'cancelled' : 'done' })) }
		rerender(<ProcessFlowPanel flow={cancelled} />)
		flushFrames()
		expect(scrollTo).toHaveBeenLastCalledWith({ top: 306, behavior: 'smooth' })
		expect(scrollTo).toHaveBeenCalledTimes(3)

		viewport.scrollTop = 0
		rerender(<ProcessFlowPanel flow={{ ...cancelled, id: 'another-recording' }} />)
		flushFrames()
		expect(scrollTo).toHaveBeenCalledTimes(4)
		expect(viewport.scrollTop).toBe(306)
	})
})
