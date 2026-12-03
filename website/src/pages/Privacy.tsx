import { product } from '~/lib/product'

const sections = [
	{
		id: 'local',
		title: '本地识别',
		text: '选择本地模型时，音视频在 Mac 上解码和识别，不会在这条识别流程中上传到云端语音服务。模型准备好后，本地文件转录可以离线完成。项目、媒体副本和导出文件保存在本机；这些文件未由应用额外加密，请结合系统和备份方式保护。',
	},
	{
		id: 'cloud',
		title: '云端识别与实时录音',
		text: '显式选择云端识别后，音轨会发送给所选厂商；部分服务会先存入你配置的私有 OSS / TOS。实时录音开启后，音频在录音期间发送给百炼。云端识别和存储可能计费，取消本地等待不代表服务商停止处理。凭据存于应用本机私有配置目录，未额外加密；数据保留以服务商政策为准。',
	},
	{
		id: 'agent',
		title: 'DeepSeek Harness 与文稿处理',
		text: '安装包内置 DeepSeek Harness（DSH），使用你配置的 DeepSeek API Key。启用后，链接解析涉及分享文案，校对、摘要和问答涉及相应文字与上下文，这些文本会发送到远端 DeepSeek 服务并按服务用量计费。校对只处理文字，不会回听音频。也可选择其他 AI 助手，实际接收方取决于其模型配置。未配置助手时，基础转录不会发送校对请求。',
	},
	{
		id: 'sharing',
		title: '保存到平台草稿',
		text: '主动转发时，标题和正文通过本机连接的浏览器扩展发送到选定平台，账号登录态由浏览器管理。此操作不发送音视频或云端识别密钥，也不会自动公开发布；个人颜色和加粗标记只在 Sonatario 内显示。',
	},
	{
		id: 'network',
		title: '其他联网与使用统计',
		text: '下载模型、解析媒体链接、下载音视频、打开外部文档和准备辅助工具需要网络。应用保留可关闭的使用统计开关，是否发送取决于构建时是否配置统计服务。诊断日志可能含路径与错误上下文，分享前请检查。',
	},
	{
		id: 'phone',
		title: '手机接力',
		text: '手机接力需要自行配置可信的 HTTPS 手机网页并配对。手机与电脑之间通过端到端加密传输；使用百炼实时识别时，电脑仍会把音频发送给百炼。云凭据留在电脑。手机网页与真实服务仍需部署和联调。',
	},
]

export default function Privacy() {
	return (
		<div className="ph-doc site-container">
			<header className="ph-doc-header">
				<p className="ph-kicker">隐私与数据</p>
				<h1>
					知道内容去了哪里，
					<br />
					再决定怎样处理。
				</h1>
				<p>本地优先是一种选择。云端识别、文本 AI 与草稿转发各有明确的数据路径，由你配置并使用。</p>
			</header>
			<div className="ph-doc-grid">
				<nav className="ph-doc-nav" aria-label="隐私说明目录">
					{sections.map((section) => (
						<a href={`#${section.id}`} key={section.id}>
							{section.title}
						</a>
					))}
				</nav>
				<div className="ph-doc-content">
					{sections.map((section) => (
						<section id={section.id} key={section.id}>
							<h2>{section.title}</h2>
							<p>{section.text}</p>
						</section>
					))}
					<section>
						<h2>关于本网站</h2>
						<p>
							产品介绍页在浏览器中运行，交互演示使用固定示例，不上传或处理你的音视频。本网站不加载上游网站的分析统计、赞助或下载服务。打开 GitHub
							等外部链接后，适用对应网站的数据处理方式。
						</p>
						<p>
							详细的数据流、存储位置、清理行为与服务限制，请参阅随当前产品维护的{' '}
							<a href={product.doc('docs/PRIVACY.md')} target="_blank" rel="noreferrer">
								完整隐私与数据说明
							</a>
							。
						</p>
					</section>
				</div>
			</div>
		</div>
	)
}
