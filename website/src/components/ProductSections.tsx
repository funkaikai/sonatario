import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
	AudioLines,
	BookOpen,
	Check,
	Cloud,
	Cpu,
	FileAudio,
	FileText,
	FolderOpen,
	Highlighter,
	Link2,
	ListVideo,
	LockKeyhole,
	MessageCircle,
	Mic,
	Monitor,
	Plus,
	Search,
	ShieldCheck,
	Sparkles,
} from 'lucide-react'
import { product } from '~/lib/product'
import '../product-sections.css'

const sources = [
	{ id: 'files', icon: FolderOpen, title: '手边的文件，直接放进来', description: '音频、视频，或整个文件夹。拖入后继续添加，准备好了再一起提交。' },
	{ id: 'links', icon: Link2, title: '一段分享文案，也能开始', description: '粘贴音视频链接或完整分享文案，提取链接、下载音轨，再交给所选引擎。' },
	{ id: 'collection', icon: ListVideo, title: '一整个合集，按需选择', description: 'B 站合集与系列先看清单、再选内容。最近记录按合集归组，方便接着看。' },
	{ id: 'recording', icon: Mic, title: '正在发生的声音，随时记下', description: '录制麦克风、系统声音，或同时采集；也可选择百炼实时录音转录。' },
] as const

function InputIllustration({ source }: { source: (typeof sources)[number]['id'] }) {
	return (
		<div className="ps-input-scene" aria-label="输入方式示意">
			<div className="ps-window-line">
				<span />
				<span />
				<span />
				<p>新建转录</p>
			</div>
			<div className="ps-input-content">
				<div className="ps-input-emblem">
					<AudioLines size={30} strokeWidth={1.3} />
				</div>
				<h3>{source === 'recording' ? '把这一刻，记录下来。' : '想把什么声音变成文字？'}</h3>
				<div className="ps-composer">
					{source === 'files' && (
						<>
							<p className="ps-composer-placeholder">添加文件，或把音视频拖到这里…</p>
							<div className="ps-attachment">
								<FileAudio size={23} />
								<span>
									<strong>产品访谈.m4a</strong>
									<small>音频文件</small>
								</span>
								<Check size={17} />
							</div>
							<div className="ps-attachment">
								<FileText size={23} />
								<span>
									<strong>公开课.mp4</strong>
									<small>视频文件</small>
								</span>
								<Check size={17} />
							</div>
						</>
					)}
					{source === 'links' && (
						<>
							<p className="ps-share-copy">这期访谈很有启发，帮我把视频整理成文字。</p>
							<div className="ps-link-preview">
								<Link2 size={20} />
								<span>粘贴的视频分享链接</span>
							</div>
							<p className="ps-scene-note">完整文案中的有效链接，也能识别。</p>
						</>
					)}
					{source === 'collection' && (
						<>
							<p className="ps-collection-title">
								<ListVideo size={18} /> 公开课 · 系列内容
							</p>
							{['从一个好问题开始', '把想法变成可执行的计划', '建立自己的知识体系'].map((title) => (
								<div className="ps-collection-entry" key={title}>
									<span className="ps-checkbox">
										<Check size={12} />
									</span>
									{title}
								</div>
							))}
							<p className="ps-scene-note">清单内容为示例 · 可勾选后批量转录</p>
						</>
					)}
					{source === 'recording' && (
						<>
							<div className="ps-recording-wave" aria-hidden="true">
								{Array.from({ length: 29 }, (_, index) => (
									<i key={index} style={{ height: `${12 + ((index * 13 + 9) % 43)}px` }} />
								))}
							</div>
							<div className="ps-recording-sources">
								<span>
									<Mic size={16} /> 麦克风
								</span>
								<span>
									<Monitor size={16} /> 系统声音
								</span>
							</div>
							<p className="ps-scene-note">录音与实时文字显示示意</p>
						</>
					)}
					<div className="ps-composer-bottom">
						<Plus size={20} />
						<span>
							<Cpu size={15} /> 选择识别引擎
						</span>
					</div>
				</div>
				<p className="ps-scene-caption">基础转录，无需先配置 AI 助手。</p>
			</div>
		</div>
	)
}

function InputSection() {
	const [source, setSource] = useState<(typeof sources)[number]['id']>('files')
	return (
		<section id="features" className="ps-section ps-input-section" aria-labelledby="ps-input-title">
			<div className="ps-section-heading">
				<p className="ps-eyebrow">从声音开始</p>
				<h2 id="ps-input-title">
					声音来自哪里，
					<br />
					文字就从哪里开始。
				</h2>
				<p>
					访谈、课程、播客，还是刚刚发生的灵感。
					<br className="ps-desktop-break" />
					让输入简单一点，把时间留给内容。
				</p>
			</div>
			<div className="ps-input-grid">
				<div className="ps-source-list" role="group" aria-label="查看不同输入方式">
					{sources.map(({ id, icon: Icon, title, description }) => (
						<button
							className={`ps-source-button ${source === id ? 'ps-selected' : ''}`}
							key={id}
							type="button"
							aria-pressed={source === id}
							onClick={() => setSource(id)}>
							<Icon size={22} strokeWidth={1.5} />
							<span>
								<strong>{title}</strong>
								<span>{description}</span>
							</span>
						</button>
					))}
				</div>
				<InputIllustration source={source} />
			</div>
			<p className="ps-footnote">链接下载受内容状态、平台限制和登录态影响。合集每次最多选择 20 条；实时识别需配置百炼服务并授予录音权限。</p>
		</section>
	)
}

const stages = [
	{ icon: Link2, name: '解析来源', description: '找到需要转录的内容', state: '已完成' },
	{ icon: FileAudio, name: '准备音轨', description: '下载、提取并检查音频', state: '已完成' },
	{ icon: AudioLines, name: '语音转录', description: '使用所选模型进行识别', state: '处理中' },
	{ icon: BookOpen, name: '整理阅读稿', description: '可选 AI 校对与分段', state: '等待中' },
	{ icon: Sparkles, name: '提炼摘要', description: '按需生成内容要点', state: '可选步骤' },
]

function WorkflowSection() {
	return (
		<section id="workflow" className="ps-section ps-workflow-section" aria-labelledby="ps-workflow-title">
			<div className="ps-workflow-heading">
				<div>
					<p className="ps-eyebrow">看得见的处理过程</p>
					<h2 id="ps-workflow-title">每一步，都有迹可循。</h2>
				</div>
				<p>
					从链接到文字，从原文到阅读稿。
					<br />
					当前进行到哪里，打开任务就知道。
				</p>
			</div>
			<div className="ps-pipeline" aria-label="链接转录的处理流程示意">
				{stages.map(({ icon: Icon, name, description, state }, index) => (
					<div className={`ps-stage ${index === 2 ? 'ps-stage-active' : ''}`} key={name}>
						<div className="ps-stage-icon">
							<Icon size={23} strokeWidth={1.5} />
						</div>
						<span className="ps-stage-state">{state}</span>
						<h3>{name}</h3>
						<p>{description}</p>
					</div>
				))}
			</div>
			<div className="ps-workflow-caption">
				<span>处理状态示意 · 实际步骤随输入和设置变化</span>
				<p>
					继续提交新任务，也能随时查看历史。
					<br className="ps-mobile-break" />
					每项任务保留自己的进度、结果与取消操作。
				</p>
			</div>
		</section>
	)
}

function EngineSection() {
	const [engine, setEngine] = useState<'local' | 'cloud'>('local')
	return (
		<section id="engines" className="ps-section" aria-labelledby="ps-engine-title">
			<div className="ps-section-heading ps-centered">
				<p className="ps-eyebrow">你的内容，你的识别方式</p>
				<h2 id="ps-engine-title">
					免费本地识别，
					<br className="ps-mobile-break" />
					云端的选择。
				</h2>
				<p>
					Qwen、Whisper 在 Mac 上运行，无需语音识别 API Key。
					<br />
					需要云端识别时，再连接自己的服务。
				</p>
			</div>
			<div className="ps-segment-wrap">
				<div className="ps-segment" role="group" aria-label="查看识别方式">
					<button type="button" aria-pressed={engine === 'local'} onClick={() => setEngine('local')}>
						<Cpu size={17} /> 本地识别
					</button>
					<button type="button" aria-pressed={engine === 'cloud'} onClick={() => setEngine('cloud')}>
						<Cloud size={18} /> 云端识别
					</button>
				</div>
			</div>
			<div className={`ps-engine-panel ps-engine-${engine}`}>
				<div className="ps-engine-art" aria-hidden="true">
					{engine === 'local' ? (
						<>
							<div className="ps-chip">
								<Cpu size={32} strokeWidth={1} />
								<strong>Qwen</strong>
								<span>LOCAL ASR</span>
							</div>
							<div className="ps-engine-art-caption">
								<Monitor size={18} /> 在你的 Mac 上完成识别
							</div>
						</>
					) : (
						<>
							<div className="ps-cloud-brands">
								<span className="ps-brand-bailian">百炼</span>
								<span className="ps-brand-doubao">豆包</span>
								<span className="ps-brand-tencent">腾讯云</span>
								<span className="ps-brand-xunfei">讯飞</span>
							</div>
							<div className="ps-engine-art-caption">
								<Cloud size={18} /> 连接你选择的云服务
							</div>
						</>
					)}
				</div>
				<div className="ps-engine-copy" key={engine} aria-live="polite">
					{engine === 'local' ? (
						<>
							<span className="ps-label">免费本地 STT</span>
							<h3>
								声音留在 Mac，
								<br />
								文字就在眼前。
							</h3>
							<p>本地语音识别不按时长或次数收费。下载或选择模型后，可离线转录本地音视频，识别过程不上传音频。</p>
							<ul className="ps-check-list">
								<li>
									<Check size={17} />
									<span>
										<strong>Qwen3-ASR-1.7B</strong>，面向中文转写场景
									</span>
								</li>
								<li>
									<Check size={17} />
									<span>支持 Whisper 等已有本地模型</span>
								</li>
								<li>
									<Check size={17} />
									<span>下载、完整性校验、修复与模型切换</span>
								</li>
							</ul>
							<p className="ps-small">当前 Qwen 在 Apple Silicon 上使用 CPU 推理，权重约 4.7 GB；时间戳为分块范围，不提供逐词精确对齐。</p>
						</>
					) : (
						<>
							<span className="ps-label">云端语音识别</span>
							<h3>
								使用熟悉的服务，
								<br />
								继续同样的工作流。
							</h3>
							<p>无需下载本地语音模型。选择已配置的云服务，转录完成后，继续阅读、整理和导出。</p>
							<div className="ps-provider-list">
								<div>
									<strong>阿里云百炼</strong>
									<span>文件转录 · 实时录音</span>
								</div>
								<div>
									<strong>火山引擎豆包</strong>
									<span>文件转录</span>
								</div>
								<div>
									<strong>腾讯云 · 讯飞</strong>
									<span>文件转录</span>
								</div>
							</div>
							<p className="ps-small">需自行开通服务、填写个人凭据，并按厂商规则付费。部分服务还需私有 OSS / TOS；音轨将发送至所选云服务。</p>
						</>
					)}
				</div>
			</div>
			<div className="ps-engine-bottom">
				<p>本地任务依次处理；云端默认同时转录 3 项，可调整为 1–8 项。</p>
				<Link className="ps-text-link" to="/docs#ai">
					了解云端识别
				</Link>
			</div>
		</section>
	)
}

function ReadingSection() {
	const [view, setView] = useState<'original' | 'reading'>('reading')
	return (
		<section id="reading" className="ps-section ps-reading-section" aria-labelledby="ps-reading-title">
			<div className="ps-reading-copy">
				<p className="ps-eyebrow">安装包内置 DeepSeek Harness</p>
				<h2 id="ps-reading-title">
					原文交给 Agent，
					<br />
					整理成阅读稿。
				</h2>
				<p className="ps-lead">
					原文用来核对，阅读稿用来理解。
					<br />
					自备 DeepSeek API Key，无需另装 Agent CLI。
				</p>
				<div className="ps-reading-point">
					<BookOpen size={21} />
					<div>
						<h3>整理过的文字，读起来更顺</h3>
						<p>启用 DSH 后，新转录自动按上下文校对明确错字、补充标点、调整断句与分段。原始转录独立保留，方便播放核对。</p>
					</div>
				</div>
				<div className="ps-reading-point">
					<Highlighter size={21} />
					<div>
						<h3>重点，按自己的方式留下</h3>
						<p>选中文字，改变颜色或加粗。支持撤销重做，阅读标记随项目保存在本机。</p>
					</div>
				</div>
				<div className="ps-reading-point">
					<MessageCircle size={21} />
					<div>
						<h3>围绕这篇文稿，继续追问</h3>
						<p>请它提炼观点、归纳问题，或解释某个细节。校对、摘要和文稿问答共用所选 AI 助手，回答还可收录进笔记。</p>
					</div>
				</div>
			</div>
			<div className="ps-document-scene">
				<div className="ps-document-top">
					<span>
						<FileText size={17} /> 产品访谈
					</span>
					<Search size={18} />
				</div>
				<div className="ps-document-tabs" role="group" aria-label="查看文稿示例">
					<button type="button" aria-pressed={view === 'original'} onClick={() => setView('original')}>
						原始转录
					</button>
					<button type="button" aria-pressed={view === 'reading'} onClick={() => setView('reading')}>
						阅读稿
					</button>
					<span>示例内容</span>
				</div>
				<div className="ps-document-body" aria-live="polite">
					{view === 'reading' ? (
						<>
							<span className="ps-label">关于记录与思考</span>
							<h3>把注意力还给对话</h3>
							<p>记录的意义，不只是保存声音，更是为之后的思考留下一份可以回看的材料。</p>
							<p>
								当我们不必一边听、一边赶着记笔记，就能把更多注意力放在<span className="ps-annotated">对方真正想表达的内容</span>上。
							</p>
							<p>
								转录完成后，<strong>原文用来核对，阅读稿用来理解</strong>。把值得保留的句子标出来，让下一次回顾更有方向。
							</p>
							<div className="ps-annotation-legend">
								<Highlighter size={15} /> 个人阅读标记 · 仅在 App 内保留
							</div>
						</>
					) : (
						<>
							<span className="ps-label">原始转录 · 示例</span>
							<h3>产品访谈</h3>
							<div className="ps-original-line">
								<time>00:00</time>
								<p>我觉得记录的意义不只是保存声音，更是为之后的思考留下一份可以回看的材料。</p>
							</div>
							<div className="ps-original-line">
								<time>00:20</time>
								<p>就是当我们不必一边听一边赶着记笔记，就能把更多注意力放在对方真正想表达的内容上。</p>
							</div>
							<div className="ps-original-line">
								<time>00:40</time>
								<p>原文用来核对，阅读稿用来理解。把值得保留的句子标出来，下次回顾更有方向。</p>
							</div>
						</>
					)}
				</div>
				<div className="ps-chat-example">
					<div>
						<span>
							<MessageCircle size={15} /> 文稿对话示意
						</span>
						<span>DeepSeek Harness</span>
					</div>
					<p>这段访谈的核心观点是什么？</p>
					<blockquote>让工具承担记录，把注意力留给对话，再通过回顾和标记形成自己的理解。</blockquote>
				</div>
			</div>
			<p className="ps-footnote ps-reading-footnote">
				DSH 将相应文字与上下文发送到远端 DeepSeek 服务，按服务用量计费。校对只基于文字，不会回听音频；未配置助手时仍可免费本地转录。
			</p>
		</section>
	)
}

function ExportSection() {
	return (
		<section className="ps-section ps-export-section" aria-labelledby="ps-export-title">
			<div className="ps-export-heading">
				<p className="ps-eyebrow">从记录，到下一次创作</p>
				<h2 id="ps-export-title">让文字，继续流动。</h2>
				<p>
					放进笔记、交给剪辑，或整理成一篇文章。
					<br />
					你需要的形式，都有合适的出口。
				</p>
			</div>
			<div className="ps-export-grid">
				<div className="ps-export-formats">
					<span className="ps-label">文档、字幕与结构化数据</span>
					<div className="ps-format-wall" aria-label="九种原始转录导出格式">
						{['TXT', 'Markdown', 'SRT', 'VTT', 'HTML', 'JSON', 'CSV', 'DOCX', 'PDF'].map((format) => (
							<span key={format}>
								<FileText size={19} strokeWidth={1.4} />
								{format}
							</span>
						))}
					</div>
					<h3>一次转录，多种去处。</h3>
					<p>导出前预览格式、主题和内容。支持批量与自动导出，原始转录可保留时间戳；阅读稿按段落导出。</p>
					<p className="ps-small">SRT / VTT 适用于原始转录；个人颜色与加粗标记目前不随复制、导出或转发保留。</p>
				</div>
				<div className="ps-share-panel">
					<div className="ps-share-paper" aria-hidden="true">
						<div />
						<div />
						<div />
						<div />
						<div />
					</div>
					<div className="ps-platforms">
						<span>CSDN</span>
						<span>知乎</span>
						<span>掘金</span>
					</div>
					<h3>从阅读稿，到文章草稿。</h3>
					<p>发送前编辑标题与正文，同时选择多个平台，逐个平台查看保存结果。打开草稿后，再补充信息并手动发布。</p>
					<Link className="ps-text-link" to="/docs#read">
						了解草稿转发
					</Link>
					<p className="ps-small">需连接浏览器同步助手并登录所选平台。保存到草稿，不会直接公开发布。</p>
				</div>
			</div>
		</section>
	)
}

const privacyRoutes = [
	{
		icon: Monitor,
		name: '本地识别',
		destination: '你的 Mac',
		description: '使用本地模型时，音频解码与语音识别在设备上完成。模型准备好后，本地文件识别可以离线进行，项目保存在本机。',
	},
	{
		icon: Cloud,
		name: '云端识别',
		destination: '你选择的云服务',
		description: '显式选择云识别后，音轨发送至对应服务；部分服务先上传到你配置的私有 OSS / TOS。使用你自己的账号与凭据。',
	},
	{
		icon: Sparkles,
		name: 'AI 文本处理',
		destination: '所选助手的模型服务',
		description: '启用校对、摘要或问答时，相应文本和上下文交给所选助手。内置 DSH 调用远端 DeepSeek 服务，需自备 API Key，并按服务用量计费。',
	},
]

function PrivacySection() {
	return (
		<section id="privacy" className="ps-section ps-privacy-section" aria-labelledby="ps-privacy-title">
			<div className="ps-privacy-heading">
				<div className="ps-privacy-emblem">
					<ShieldCheck size={29} strokeWidth={1.3} />
				</div>
				<p className="ps-eyebrow">让数据去向清楚一点</p>
				<h2 id="ps-privacy-title">
					数据去哪里，
					<br className="ps-mobile-break" />
					由你选择。
				</h2>
				<p>
					本地、云端与 AI 助手，各有自己的数据路径。
					<br />
					用之前就能知道，哪些内容会离开设备。
				</p>
			</div>
			<div className="ps-privacy-routes">
				{privacyRoutes.map(({ icon: Icon, name, destination, description }) => (
					<div className="ps-privacy-route" key={name}>
						<Icon size={23} strokeWidth={1.5} />
						<div>
							<h3>{name}</h3>
							<p>{description}</p>
						</div>
						<span>
							<LockKeyhole size={14} />
							{destination}
						</span>
					</div>
				))}
			</div>
			<div className="ps-privacy-bottom">
				<p>保存平台草稿时，仅向所选平台发送你确认的文章标题和正文。</p>
				<Link className="ps-text-link" to="/privacy">
					阅读完整隐私说明
				</Link>
			</div>
		</section>
	)
}

const faqs = [
	{
		question: '现在可以在哪些设备上使用？',
		answer: (
			<>
				3.2.2 Beta 1 面向 Apple 芯片 Mac，要求 macOS 13.3+。安装包采用临时签名，尚未 Apple 公证，不提供自动更新。 可先查看
				<Link to="/docs">开始使用</Link>与
				<a href={product.doc('docs/releases/3.2.2-beta.1.md')} target="_blank" rel="noreferrer">
					Beta 说明
				</a>
				。其他平台暂不作为当前交付目标。
			</>
		),
	},
	{
		question: '不配置 AI 助手，也能转录吗？',
		answer: (
			<>
				可以。本地文件、录音和有效音视频链接的基础转录不依赖 AI 助手。准备好本地模型即可免费转录。内置 DSH 用于可选的阅读稿整理、摘要和问答，填写自己的
				DeepSeek API Key 后启用；也支持 Claude Code、Codex、Gemini CLI 或 OpenCode。
			</>
		),
	},
	{
		question: '本地识别和云端识别，应该怎么选？',
		answer: (
			<>
				本地识别无需语音 API
				Key，不按时长或次数收费，模型准备好后可离线识别本地文件。云端识别需自行开通百炼、豆包、腾讯云或讯飞并填写凭据，部分服务还需私有对象存储。云服务按厂商规则计费，音轨会上传到对应服务。
			</>
		),
	},
	{
		question: '所有视频分享链接都能直接转录吗？',
		answer: (
			<>
				应用可处理音视频直链和部分平台链接，也提供 B
				站合集与系列清单选择。能否下载取决于内容权限、网络、登录态和平台限制。抖音链接转录在本版暂停，已保存的本地音视频可直接导入。
			</>
		),
	},
	{
		question: '阅读稿能导出字幕吗？标记会一起导出吗？',
		answer: (
			<>
				SRT 与 VTT 以原始转录的时间轴导出，阅读稿按段落导出为文档。当前 Qwen 时间戳是分块范围，不能等同于逐词精确对齐。个人文字颜色与加粗标记保存在 App
				项目内，复制、导出和平台转发目前使用纯文本内容。
			</>
		),
	},
	{
		question: '手机录音和实时转录可以怎么使用？',
		answer: (
			<>
				桌面录音提供百炼实时识别入口，需要个人百炼配置与系统录音权限。手机实时录音需要先部署自有 HTTPS
				手机网页，在设置中配置并扫码配对。手机路径已有实现与本地模拟验证，网页部署、手机权限及真实服务仍需联调，尚不提供开箱即用的公共手机入口。
			</>
		),
	},
]

function FaqSection() {
	return (
		<section id="faq" className="ps-section ps-faq-section" aria-labelledby="ps-faq-title">
			<div className="ps-faq-heading">
				<p className="ps-eyebrow">开始之前</p>
				<h2 id="ps-faq-title">你可能还想知道。</h2>
				<p>
					更多使用与配置说明，
					<br />
					都整理在文档里。
				</p>
				<Link className="ps-text-link" to="/docs">
					查看使用文档
				</Link>
			</div>
			<div className="ps-faq-list">
				{faqs.map(({ question, answer }) => (
					<details key={question}>
						<summary>
							{question}
							<Plus size={20} strokeWidth={1.5} />
						</summary>
						<div className="ps-faq-answer">{answer}</div>
					</details>
				))}
			</div>
		</section>
	)
}

export default function ProductSections() {
	return (
		<div className="ps-root">
			<InputSection />
			<WorkflowSection />
			<EngineSection />
			<ReadingSection />
			<ExportSection />
			<PrivacySection />
			<FaqSection />
		</div>
	)
}
