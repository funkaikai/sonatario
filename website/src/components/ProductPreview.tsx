import { useId, useRef, useState } from 'react'
import {
	BookOpen,
	Check,
	ChevronDown,
	FileAudio,
	FolderOpen,
	GitBranch,
	Highlighter,
	Link2,
	Mic,
	Plus,
	Search,
	Settings2,
	ShieldCheck,
	Sparkles,
	Text,
	Undo2,
} from 'lucide-react'
import '../product-preview.css'

type View = 'reading' | 'transcript' | 'flow'

const views: { id: View; label: string; icon: typeof BookOpen }[] = [
	{ id: 'reading', label: '阅读稿', icon: BookOpen },
	{ id: 'transcript', label: '原始转录', icon: Text },
	{ id: 'flow', label: '处理流程', icon: GitBranch },
]

const steps = [
	{ title: '导入音频', detail: '播客片段.mp3', icon: FileAudio },
	{ title: '准备音轨', detail: '提取并检查音频', icon: Mic },
	{ title: '语音转录', detail: 'Qwen3-ASR · 本地模型', icon: Text },
	{ title: '校对整理', detail: 'CLI Agent · 生成阅读稿', icon: Sparkles },
	{ title: '保存项目', detail: '原文与阅读稿分别保留', icon: FolderOpen },
]

const transcript = [
	{ time: '00:00', text: '今天我们想聊一聊，怎么让听过的内容真正留下来。' },
	{ time: '00:20', text: '比如一段播客，听的时候觉得特别有启发，过了两天，却想不起当时到底说了什么。' },
	{ time: '00:40', text: '所以我觉得，记录只是第一步。更重要的是把信息变成自己可以理解、可以再次使用的知识。' },
	{ time: '01:00', text: '先把音频转成文字，再整理一下断句和段落，阅读的门槛就低了很多。' },
	{ time: '01:20', text: '碰到有意思的观点，做个标记。等到需要的时候，你就能重新找到它。' },
]

function ProcessSteps({ expanded = false }: { expanded?: boolean }) {
	return (
		<ol className={`pv-steps${expanded ? ' pv-steps-expanded' : ''}`}>
			{steps.map(({ title, detail, icon: Icon }) => (
				<li key={title} className="pv-step">
					<span className="pv-step-symbol">
						<Icon size={16} strokeWidth={1.7} aria-hidden="true" />
					</span>
					<div>
						<span className="pv-step-title">{title}</span>
						<span className="pv-step-detail">{detail}</span>
					</div>
					<Check size={14} className="pv-step-check" aria-label="已完成" />
				</li>
			))}
		</ol>
	)
}

export default function ProductPreview() {
	const [view, setView] = useState<View>('reading')
	const [marked, setMarked] = useState(true)
	const uid = useId()
	const tabs = useRef<(HTMLButtonElement | null)[]>([])

	function changeTab(index: number) {
		const next = (index + views.length) % views.length
		setView(views[next].id)
		tabs.current[next]?.focus()
	}

	return (
		<div className="pv-demo">
			<div className="pv-window" aria-label="Sonatario 产品交互演示">
				<div className="pv-titlebar">
					<div className="pv-lights" aria-hidden="true">
						<span />
						<span />
						<span />
					</div>
					<span className="pv-window-name">
						<img src={`${import.meta.env.BASE_URL}sonatario-icon.png`} alt="" aria-hidden="true" width="23" height="23" />
						Sonatario
					</span>
					<span className="pv-saved">
						<Check size={13} aria-hidden="true" />
						已保存到本机
					</span>
				</div>
				<div className="pv-workspace">
					<aside className="pv-sidebar" aria-label="示例项目列表">
						<div className="pv-new">
							<Plus size={17} strokeWidth={1.7} aria-hidden="true" />
							新建转录
						</div>
						<div className="pv-search">
							<Search size={14} aria-hidden="true" />
							<span>搜索最近记录</span>
						</div>
						<p className="pv-sidebar-label">最近记录</p>
						<div className="pv-recent pv-recent-current">
							<FileAudio size={16} aria-hidden="true" />
							<div>
								<strong>让听过的内容留下来</strong>
								<span>播客片段 · 刚刚</span>
							</div>
						</div>
						<div className="pv-recent">
							<Mic size={16} aria-hidden="true" />
							<div>
								<strong>产品想法讨论</strong>
								<span>录音 · 今天</span>
							</div>
						</div>
						<div className="pv-collection">
							<FolderOpen size={16} aria-hidden="true" />
							<span>设计与日常</span>
							<ChevronDown size={13} aria-hidden="true" />
						</div>
						<div className="pv-recent pv-recent-nested">
							<Link2 size={14} aria-hidden="true" />
							<div>
								<strong>从观察开始</strong>
								<span>合集 · 3 个文稿</span>
							</div>
						</div>
						<div className="pv-sidebar-bottom">
							<Settings2 size={16} aria-hidden="true" />
							设置
						</div>
					</aside>

					<div className="pv-editor">
						<div className="pv-toolbar">
							<div className="pv-tabs" role="tablist" aria-label="切换产品演示视图">
								{views.map(({ id, label, icon: Icon }, index) => (
									<button
										key={id}
										ref={(node) => {
											tabs.current[index] = node
										}}
										type="button"
										role="tab"
										id={`${uid}-${id}-tab`}
										aria-controls={`${uid}-panel`}
										aria-selected={view === id}
										tabIndex={view === id ? 0 : -1}
										className={`pv-tab${view === id ? ' pv-tab-active' : ''}`}
										onClick={() => setView(id)}
										onKeyDown={(event) => {
											if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
												event.preventDefault()
												changeTab(index + (event.key === 'ArrowRight' ? 1 : -1))
											}
											if (event.key === 'Home' || event.key === 'End') {
												event.preventDefault()
												changeTab(event.key === 'Home' ? 0 : views.length - 1)
											}
										}}>
										<Icon size={15} aria-hidden="true" />
										{label}
									</button>
								))}
							</div>
						</div>

						<div
							id={`${uid}-panel`}
							role="tabpanel"
							aria-labelledby={`${uid}-${view}-tab`}
							tabIndex={0}
							className={`pv-content pv-content-${view}`}>
							{view === 'reading' && (
								<article className="pv-article">
									<div className="pv-article-eyebrow">
										<Sparkles size={14} aria-hidden="true" />
										经过校对，更适合阅读
									</div>
									<h3>
										让听过的内容，
										<br />
										真正留下来。
									</h3>
									<p>一段播客、一次访谈，听的时候很有启发，过了两天，却想不起当时说了什么。</p>
									<p>
										记录只是第一步。更重要的是，<mark className={marked ? 'pv-marked' : ''}>把信息变成可以理解、可以再次使用的知识。</mark>
									</p>
									<p>把音频转成文字，整理好断句和段落。遇到有意思的观点，做一个标记，让灵感在需要的时候被重新找到。</p>
									<div className="pv-annotation-controls">
										<button type="button" aria-pressed={marked} onClick={() => setMarked(!marked)} className="pv-mark-button">
											{marked ? <Undo2 size={14} aria-hidden="true" /> : <Highlighter size={14} aria-hidden="true" />}
											{marked ? '取消重点标记' : '试试重点标记'}
										</button>
										<span role="status">{marked ? '重点一目了然' : '保留自己的阅读痕迹'}</span>
									</div>
								</article>
							)}
							{view === 'transcript' && (
								<article className="pv-transcript">
									<div className="pv-article-eyebrow">
										<FileAudio size={14} aria-hidden="true" />
										原始转录始终保留
									</div>
									<h3>让听过的内容留下来</h3>
									<p className="pv-transcript-note">示例时间范围 · 可在应用中播放核对</p>
									<div className="pv-transcript-lines">
										{transcript.map(({ time, text }) => (
											<p key={time}>
												<span className="pv-timestamp">{time}</span>
												<span>{text}</span>
											</p>
										))}
									</div>
								</article>
							)}
							{view === 'flow' && (
								<div className="pv-flow">
									<div className="pv-flow-heading">
										<h3>每一步，都看得见。</h3>
										<p>从文件到阅读稿，处理状态清晰呈现。</p>
									</div>
									<ProcessSteps expanded />
								</div>
							)}
						</div>

						<div className="pv-audio-footer">
							<FileAudio size={16} aria-hidden="true" />
							<span>播客片段.mp3</span>
							<div className="pv-wave" aria-hidden="true">
								{Array.from({ length: 34 }, (_, index) => (
									<i key={index} style={{ height: `${5 + ((index * 7 + 3) % 19)}px` }} />
								))}
							</div>
							<span className="pv-audio-label">音频与文稿一同保存</span>
						</div>
					</div>

					<aside className="pv-process" aria-label="示例任务处理状态">
						<div className="pv-process-heading">
							<GitBranch size={15} aria-hidden="true" />
							<span>处理流程</span>
						</div>
						<div className="pv-complete">
							<span>
								<Check size={15} aria-hidden="true" />
							</span>
							<div>
								<strong>文稿已就绪</strong>
								<p>从声音，到有用的文字</p>
							</div>
						</div>
						<ProcessSteps />
						<div className="pv-local-note">
							<ShieldCheck size={17} aria-hidden="true" />
							<p>
								本地模型识别
								<br />
								<span>AI 整理由所选 CLI 处理</span>
							</p>
						</div>
					</aside>
				</div>
			</div>
			<div className="pv-caption">
				<span>交互演示 · 示例内容</span>
				<span>点击上方标签，体验不同视图</span>
			</div>
		</div>
	)
}
