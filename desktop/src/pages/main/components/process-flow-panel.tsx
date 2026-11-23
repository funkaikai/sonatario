import { Background, BackgroundVariant, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react'
import { Ban, Check, Circle, CircleAlert, GitBranch, LoaderCircle, Minus } from 'lucide-react'
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { projectDisplayName } from '~/lib/project-name'
import type { ProcessFlow } from '../lib/process-flow'
import '@xyflow/react/dist/style.css'
import './process-flow-panel.css'

type Step = ProcessFlow['steps'][number]
type ProcessNode = Node<{ step: Step }, 'process'>

const STATUS_LABELS: Record<Step['status'], string> = {
	pending: '待开始', running: '进行中', done: '已完成', error: '失败', cancelled: '已取消', skipped: '已跳过',
}
const STATUS_ICONS = { pending: Circle, running: LoaderCircle, done: Check, error: CircleAlert, cancelled: Ban, skipped: Minus }
const NODE_SPACING = 112
const EMPTY_STEPS: Step[] = [
	{ id: 'input', label: '输入内容', detail: '粘贴链接、选择文件或开始录音', status: 'pending' },
	{ id: 'transcribe', label: '语音转录', detail: '将音频转换成文字', status: 'pending' },
	{ id: 'proofread', label: '校对整理', detail: '按语义整理阅读稿', status: 'pending' },
]

function ProcessStepNode({ data }: NodeProps<ProcessNode>) {
	const { step } = data
	const Icon = STATUS_ICONS[step.status]
	return <div className={`process-flow-step process-flow-step--${step.status}`} aria-hidden="true">
		<Handle type="target" position={Position.Top} id="in" />
		<Handle type="target" position={Position.Right} id="branch-in" />
		<div className="process-flow-step__heading">
			<span className="process-flow-step__icon"><Icon size={14} strokeWidth={1.8} /></span>
			<span className="process-flow-step__label">{step.label}</span>
			<span className="process-flow-step__status">{STATUS_LABELS[step.status]}</span>
		</div>
		<p className="process-flow-step__detail" title={step.detail}>{step.detail}</p>
		<Handle type="source" position={Position.Bottom} id="out" />
		<Handle type="source" position={Position.Right} id="branch-out" />
	</div>
}

const NODE_TYPES = { process: ProcessStepNode }

/** Refit after the canvas resizes or a task adds/removes cloud processing stages. */
function FitGraph({ container, structure }: { container: RefObject<HTMLDivElement | null>; structure: string }) {
	const initialized = useNodesInitialized()
	const { fitView } = useReactFlow()
	useEffect(() => {
		if (!initialized || !container.current) return
		let frame = 0
		const fit = () => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(() => { void fitView({ padding: 0.04, minZoom: 0.86, maxZoom: 1, duration: 0 }) })
		}
		fit()
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
		observer?.observe(container.current)
		return () => { cancelAnimationFrame(frame); observer?.disconnect() }
	}, [container, fitView, initialized, structure])
	return null
}

/** Follow stage changes, while leaving progress updates and manual scrolling alone. */
function FollowStage({ scroll, taskId, stepId }: { scroll: RefObject<HTMLDivElement | null>; taskId: string; stepId?: string }) {
	const initialized = useNodesInitialized()
	const followed = useRef<string | undefined>(undefined)
	useEffect(() => {
		const request = `${taskId}:${stepId || ''}`
		if (!initialized || !scroll.current || followed.current === request) return
		if (!stepId) { followed.current = request; return }
		let frame = 0
		// React Flow applies fitView after measuring nodes. Wait for that transform to render.
		frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				const viewport = scroll.current
				const node = viewport && Array.from(viewport.querySelectorAll<HTMLElement>('.react-flow__node')).find((element) => element.dataset.id === stepId)
				if (!viewport || !node) return
				followed.current = request
				const bounds = viewport.getBoundingClientRect()
				const target = node.getBoundingClientRect()
				if (target.top >= bounds.top + 24 && target.bottom <= bounds.bottom - 24) return
				const top = Math.max(0, viewport.scrollTop + target.top - bounds.top - Math.max(24, bounds.height * 0.25))
				const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
				if (viewport.scrollTo) viewport.scrollTo({ top, behavior: reduceMotion ? 'instant' : 'smooth' })
				else viewport.scrollTop = top
			})
		})
		return () => cancelAnimationFrame(frame)
	}, [initialized, scroll, taskId, stepId])
	return null
}

function FlowCanvas({ flow, steps, scroll, focusStepId }: { flow: ProcessFlow; steps: Step[]; scroll: RefObject<HTMLDivElement | null>; focusStepId?: string }) {
	const container = useRef<HTMLDivElement>(null)
	const structure = steps.map((step) => step.id).join('|')
	const { nodes, edges } = useMemo(() => {
		const positions = new Map(steps.map((step, index) => [step.id, index]))
		const links = flow.steps.length ? flow.links : [{ source: 'input', target: 'transcribe' }, { source: 'transcribe', target: 'proofread' }]
		const nodes: ProcessNode[] = steps.map((step, index) => ({
			id: step.id, type: 'process', position: { x: 0, y: index * NODE_SPACING }, data: { step },
			width: 216, height: 84, ariaRole: 'group', draggable: false, selectable: false, focusable: false,
		}))
		const edges: Edge[] = links.flatMap((link, index) => {
			const source = positions.get(link.source)
			const target = positions.get(link.target)
			if (source === undefined || target === undefined) return []
			// A side connection keeps a parallel branch clear of the intervening card.
			const branch = target !== source + 1
			const active = steps[target].status === 'running'
			return [{
				id: `${link.source}-${link.target}-${index}`, ...link, type: 'smoothstep',
				sourceHandle: branch ? 'branch-out' : 'out', targetHandle: branch ? 'branch-in' : 'in',
				className: active ? 'process-flow-edge--active' : undefined,
				markerEnd: { type: MarkerType.ArrowClosed, color: active ? 'var(--primary)' : 'var(--border)', width: 14, height: 14 },
				selectable: false, focusable: false,
			}]
		})
		return { nodes, edges }
	}, [flow.links, flow.steps.length, steps])

	return <div ref={container} className="process-flow-graph" style={{ height: steps.length * NODE_SPACING + 32 }}>
		<ReactFlow<ProcessNode>
			nodes={nodes} edges={edges} nodeTypes={NODE_TYPES}
			nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false}
			elementsSelectable={false} edgesReconnectable={false} connectOnClick={false}
			panOnDrag={false} panOnScroll={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false}
			preventScrolling={false} disableKeyboardA11y deleteKeyCode={null} selectionKeyCode={null}
			panActivationKeyCode={null} zoomActivationKeyCode={null} autoPanOnNodeFocus={false}
			fitView fitViewOptions={{ padding: 0.04, minZoom: 0.86, maxZoom: 1 }} minZoom={0.86} maxZoom={1}
			proOptions={{ hideAttribution: true }}
		>
			<Background variant={BackgroundVariant.Dots} gap={18} size={1} color="var(--border)" />
			<FitGraph container={container} structure={structure} />
			<FollowStage scroll={scroll} taskId={flow.id} stepId={focusStepId} />
		</ReactFlow>
	</div>
}

export function ProcessFlowPanel({ flow }: { flow: ProcessFlow }) {
	const scroll = useRef<HTMLDivElement>(null)
	const steps = flow.steps.length ? flow.steps : EMPTY_STEPS
	const focusStepId = steps.find((step) => step.status === 'error')?.id
		|| steps.find((step) => step.status === 'running')?.id
		|| steps.find((step) => step.status === 'cancelled')?.id
	useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0 }, [flow.id])
	return <section className="process-flow-panel select-none" aria-label="处理流程">
		<header className="process-flow-panel__header">
			<div className="process-flow-panel__heading">
				<h2><GitBranch size={15} aria-hidden="true" />处理流程</h2>
			</div>
			<p className="process-flow-panel__title" title={projectDisplayName(flow.title)}>{projectDisplayName(flow.title) || '等待开始'}</p>
			<p className="process-flow-panel__description" role="status" aria-live="polite">{flow.description || '开始任务后，这里会显示处理进度。'}</p>
		</header>
		<ol className="sr-only" aria-label="处理步骤">
			{steps.map((step) => <li key={step.id} aria-current={step.status === 'running' ? 'step' : undefined}>
				{step.label}：{STATUS_LABELS[step.status]}{step.detail ? `，${step.detail}` : ''}
			</li>)}
		</ol>
		<div className="process-flow-panel__canvas" ref={scroll}>
			<ReactFlowProvider key={flow.id}><FlowCanvas flow={flow} steps={steps} scroll={scroll} focusStepId={focusStepId} /></ReactFlowProvider>
		</div>
	</section>
}

export default ProcessFlowPanel
