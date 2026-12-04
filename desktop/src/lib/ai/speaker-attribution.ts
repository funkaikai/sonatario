import type { Segment } from '../transcript'

/** Times use the transcript's centiseconds. Quotes are literal source text, never generated prose. */
export interface SpeakerEvidence {
	kind: 'self_introduction' | 'public_metadata' | 'role'
	quote: string
	start?: number
	stop?: number
	segmentIndex?: number
	segmentEndIndex?: number
	source?: 'title' | 'description' | 'channel' | 'uploader' | 'chapter' | 'names' | 'web_title' | 'web_snippet'
	url?: string
}

export interface AttributionMetadata {
	title?: string
	description?: string
	channel?: string
	uploader?: string
	chapters?: Array<{ title: string; startTime?: number; endTime?: number }>
	/** Names extracted from cited public sources by the caller; these never assign a speaker alone. */
	names?: string[]
	/** Public search evidence supplied by the caller. URLs are provenance, never fetched here. */
	webSources?: Array<{ url: string; title?: string; snippet?: string }>
}

export type AttributionReason = 'weak_introduction' | 'correction_context' | 'conflicting_self_introductions' | 'shared_name'
export interface SpeakerAttributionCandidate {
	speaker: number
	name: string
	confidence: 'high' | 'ambiguous'
	evidence: SpeakerEvidence[]
	reason?: AttributionReason
}
export interface SpeakerRoleCandidate {
	speaker: number
	role: string
	confidence: 'high' | 'ambiguous'
	evidence: SpeakerEvidence[]
}
export interface SpeakerAttributionResult {
	candidates: SpeakerAttributionCandidate[]
	roles: SpeakerRoleCandidate[]
	unassignedCandidates: Array<{ name: string; evidence: SpeakerEvidence[] }>
	unresolvedSpeakers: number[]
	unattributedSegmentCount: number
}

const MAX_SEGMENTS = 50_000
const MAX_TEXT = 2_000_000
const MAX_UNIT = 4_000
const MAX_EVIDENCE = 8
const MAX_CANDIDATES = 100
const han = /^[\p{Script=Han}]+$/u
// A surname is a syntactic filter, not proof of a person's identity. Four-character ordinary
// names and uncommon surnames require an explicit public name candidate to avoid broad guesses.
const surnames = new Set([...`赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝安常傅卞齐元顾孟平黄穆萧尹姚邵汪祁毛禹狄米贝明臧计成戴宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯管卢莫经房裘缪干解应宗丁宣邓郁单杭洪包左石崔吉龚程邢裴陆荣翁荀羊惠甄曲封储靳段巫焦巴弓牧山谷车侯宓蓬全班仰秋仲伊宁仇栾甘祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲鄂索赖卓蔺屠蒙池乔谭贡劳申扶堵冉宰郦雍桑桂牛通边扈燕冀尚农温庄晏柴瞿阎慕连茹习艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧利蔚越师巩聂晁勾敖融冷辛那简饶曾沙鞠须丰巢关蒯相查后荆游权盖桓公`])
const compoundSurnames = ['欧阳', '司马', '上官', '诸葛', '东方', '皇甫', '尉迟', '公孙', '慕容', '司徒', '司空', '夏侯', '令狐', '宇文', '长孙', '端木', '南宫', '独孤']
const nonNames = new Set(['高兴', '开心', '快乐', '幸福', '平安', '安心', '成功', '希望', '未来', '现在', '当然', '真的', '可能', '应该', '可以', '王者', '世界', '中国', '中国人', '中国人民', '山东人', '北京人', '上海人', '主持人', '嘉宾', '记者', '老师', '学生', '同学', '朋友', '爸爸', '妈妈', '领导', '同事', '医生', '律师', '工程师', '程序员', '负责人', '创始人', '参与者', '工作者', '打工人', '普通人', '好人', '坏人', '新人', '小白', '本人', '自己', '大家', '你们', '我们', '他们', '人类', '社恐', '社牛', '司机', '周末', '马桶', '高管', '主角', '农民', '工人', '老板', '白领', '员工', '家长', '群众'])
const englishNonNames = new Set(['happy', 'sorry', 'ready', 'sure', 'fine', 'okay', 'ok', 'here', 'there', 'new', 'good', 'great', 'right', 'wrong', 'human', 'host', 'guest', 'speaker', 'doctor', 'student', 'teacher', 'nobody', 'someone', 'anyone', 'anonymous', 'not', 'going', 'working', 'called'])
const rolePattern = '主持人|主讲人|演讲者|受访者|采访者|采访嘉宾|嘉宾|讲师|记者|老师'
const correctionPattern = /不对|说错|口误|更正|改口|准确地说|不好意思|抱歉|应该是|(?:哦|噢)?不[，,]|我不叫|不是|\b(?:sorry|correction|actually|I mean|not my name)\b/iu

function usableText(value: unknown, max: number): value is string {
	// eslint-disable-next-line no-control-regex -- Reject malformed metadata/transcript control bytes.
	return typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/u.test(value)
}
function key(name: string) { return name.normalize('NFC').toLocaleLowerCase('en-US').replace(/\s+/gu, ' ').trim() }
function englishName(value: string, single = true) {
	const words = value.split(' ')
	return words.length <= 4 && (single || words.length >= 2)
		&& words.every((word) => /^[\p{Lu}][\p{L}]{1,24}(?:[-’'][\p{Lu}][\p{L}]{1,24})?$/u.test(word) && !englishNonNames.has(word.toLowerCase()))
}
function plausibleName(value: string, publicName = false) {
	if (!usableText(value, 100) || value !== value.trim() || nonNames.has(value)) return false
	if (han.test(value)) {
		if (value.length < 2 || value.length > 4 || /[的是了在把让说想做来去你我他她它们这那]|(?:老师|先生|女士|同学|教授|医生|主任|警官|队长|经理|总监|师傅|师父|老板|大夫|阿姨|叔叔|总|哥|姐|人|啊|呀|吧|呢|哦|哟|呐|啦|嘛|么|吗)$/u.test(value)) return false
		return publicName || compoundSurnames.some((surname) => value.startsWith(surname) && value.length >= 3)
			|| value.length <= 3 && surnames.has(value[0])
	}
	return englishName(value)
}

type PublicField = { text: string; source: NonNullable<SpeakerEvidence['source']>; url?: string }
function publicUrl(value: unknown): value is string {
	if (!usableText(value, 2_048)) return false
	try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password }
	catch { return false }
}
function metadataFields(metadata?: AttributionMetadata): PublicField[] {
	if (!metadata || typeof metadata !== 'object') return []
	const result: PublicField[] = []
	for (const source of ['title', 'description', 'channel', 'uploader'] as const) {
		const text = metadata[source]
		if (usableText(text, source === 'description' ? 32_000 : 1_000) && text.trim()) result.push({ text, source })
	}
	if (Array.isArray(metadata.chapters)) for (const chapter of metadata.chapters.slice(0, 200))
		if (chapter && usableText(chapter.title, 1_000)) result.push({ text: chapter.title, source: 'chapter' })
	if (Array.isArray(metadata.names)) for (const name of metadata.names.slice(0, 100))
		if (usableText(name, 100) && plausibleName(name.trim(), true)) result.push({ text: name.trim(), source: 'names' })
	if (Array.isArray(metadata.webSources)) for (const item of metadata.webSources.slice(0, 20)) {
		if (!item || !publicUrl(item.url)) continue
		if (usableText(item.title, 1_000) && item.title.trim()) result.push({ text: item.title, source: 'web_title', url: item.url })
		if (usableText(item.snippet, 4_000) && item.snippet.trim()) result.push({ text: item.snippet, source: 'web_snippet', url: item.url })
	}
	return result
}

function quoteIn(field: PublicField, name: string): SpeakerEvidence | undefined {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')
	const match = field.text.match(new RegExp(escaped, 'iu'))
	const index = match?.index ?? -1
	if (index < 0) return undefined
	const length = match![0].length
	if (!han.test(name)) {
		if (/\p{L}/u.test(field.text[index - 1] ?? '') || /\p{L}/u.test(field.text[index + length] ?? '')) return undefined
	}
	return { kind: 'public_metadata', source: field.source, quote: field.text.slice(Math.max(0, index - 60), Math.min(field.text.length, index + length + 100)),
		...(field.url ? { url: field.url } : {}) }
}

/** Public titles supply names only when a person label precedes them. Channel ownership is not speech. */
function publicCandidates(fields: PublicField[]) {
	const names = new Map<string, { name: string; evidence: SpeakerEvidence[] }>()
	const remember = (name: string, field: PublicField) => {
		if (!plausibleName(name, field.source === 'names') || names.size >= MAX_CANDIDATES) return
		const evidence = quoteIn(field, name)
		if (!evidence) return
		const existing = names.get(key(name))
		if (existing) { if (existing.evidence.length < MAX_EVIDENCE) existing.evidence.push(evidence) }
		else names.set(key(name), { name, evidence: [evidence] })
	}
	for (const field of fields) {
		if (field.source === 'names') { remember(field.text, field); continue }
		if (field.source === 'channel' || field.source === 'uploader') continue
		const paired = /([\p{Script=Han}]{2,4})\s*(?:对谈|对话|专访|访谈|采访)\s*([\p{Script=Han}]{2,4})(?=[\s，,。！？!?：:｜|—-]|$)/gu
		for (const match of field.text.matchAll(paired)) { remember(match[1], field); remember(match[2], field) }
		const pattern = /(?:采访嘉宾|受访者|演讲者|主持人|主讲人|嘉宾|主讲|讲师|专访|访谈|对谈|对话|采访|\b[Ii]nterview(?:\s+with)?|\b[Cc]onversation\s+with|\b[Gg]uests?|\b[Hh]ost)[\s：:｜|—-]*([^。！？!?\n]{2,120})/gu
		for (const match of field.text.matchAll(pattern)) {
			for (const part of match[1].split(/[、,，;；|｜/&]|(?:与|和|及)|\s+(?:and|with)\s+/u)) {
				const token = part.trim().split(/[：:（(【[\]】）)——.]|(?:谈|聊)(?=.{1,})|\s+(?:on|about|discusses|talks)\s+/iu)[0].trim()
				remember(token, field)
			}
		}
	}
	return names
}

interface Span { start: number; end: number; segment: Segment; index: number }
interface Unit { text: string; speaker: number; spans: Span[] }
function validSegment(value: Segment): boolean {
	return value && usableText(value.text, 32_000) && Number.isFinite(value.start) && Number.isFinite(value.stop)
		&& value.start >= 0 && value.stop > value.start
}
function validSpeaker(speaker: number | undefined): speaker is number {
	return Number.isSafeInteger(speaker) && speaker! >= 0 && speaker! < 10_000
}
function units(segments: readonly Segment[]) {
	const result: Unit[] = [], speakers = new Set<number>()
	let total = 0, unattributed = 0, current: Unit | undefined
	for (let index = 0; index < Math.min(segments.length, MAX_SEGMENTS); index++) {
		const segment = segments[index]
		if (!validSegment(segment)) { current = undefined; continue }
		total += segment.text.length
		if (total > MAX_TEXT) break
		if (!validSpeaker(segment.speaker)) { unattributed++; current = undefined; continue }
		speakers.add(segment.speaker)
		const previous = current?.spans[current.spans.length - 1]?.segment
		if (!current || current.speaker !== segment.speaker || !previous || segment.start < previous.start
			|| segment.start - previous.stop > 200 || current.text.length + segment.text.length + 1 > MAX_UNIT) {
			current = { text: '', speaker: segment.speaker, spans: [] }; result.push(current)
		}
		if (current.text) current.text += '\n'
		const start = current.text.length
		current.text += segment.text
		current.spans.push({ start, end: current.text.length, segment, index })
	}
	return { result, speakers, unattributed }
}

/** Only a sentence opening / greeting may introduce a self claim; reported and hypothetical speech is excluded. */
function introductionContext(text: string, offset: number): { accepted: boolean; greeting: boolean } {
	const prefix = text.slice(0, offset)
	const quotes: string[] = [], pairs: Record<string, string> = { '“': '”', '「': '」', '『': '』', '‘': '’', '«': '»' }
	for (let index = 0; index < prefix.length; index++) {
		const character = prefix[index]
		if ((character === "'" || character === '’') && /\p{L}/u.test(prefix[index - 1] ?? '') && /\p{L}/u.test(prefix[index + 1] ?? '')) continue
		if (pairs[character]) quotes.push(pairs[character])
		else if (quotes[quotes.length - 1] === character) quotes.pop()
		else if (character === '"' || character === "'") quotes.push(character)
	}
	if (quotes.length || /(?:[他她]说|[他她]讲|有人说|原话|台词|模仿|假设|假如|比如|举个例子|假装|扮演|朗读|引用|重复这句话|\b(?:said|says|quote|pretend|imagine|for example)\b)/iu.test(prefix.slice(-150))) return { accepted: false, greeting: false }
	// A transcription boundary is not a sentence boundary: “他说” + “我叫张三” remains reported speech.
	const sentences = prefix.split(/[。！？!?]|\.(?!\p{L})/u)
	const sentence = sentences[sentences.length - 1]?.trim() ?? ''
	const greeting = /^(?:(?:大家好|各位好|各位朋友好|各位观众好|你好|您好|嗨|哈喽|Hello(?: everyone| everybody)?|Hi(?: everyone)?|Good morning|Good afternoon)[，,！!\s]*)+$/iu.test(sentence)
	const ordinary = /^(?:(?:嗯|呃|额|首先|先自我介绍一下|自我介绍一下|介绍一下自己|很高兴认识大家|很高兴认识你|Well)[，,：:\s]*)*$/iu.test(sentence)
	return { accepted: greeting || ordinary, greeting }
}

function transcriptEvidence(unit: Unit, offset: number, length: number, kind: 'self_introduction' | 'role'): SpeakerEvidence {
	const first = unit.spans.find((span) => span.end > offset)!
	const last = unit.spans.find((span) => span.end >= offset + length) ?? unit.spans[unit.spans.length - 1]
	return { kind, quote: unit.text.slice(offset, offset + length), start: first.segment.start, stop: last.segment.stop,
		segmentIndex: first.index, ...(first.index !== last.index ? { segmentEndIndex: last.index } : {}) }
}

function candidateAt(tail: string, known: Map<string, { name: string }>): { name: string; length: number } | undefined {
	const chinese = tail.match(/^([\p{Script=Han}]{2,4})(?=[\s，,。！？!?；;：:]|$)/u)
	const english = tail.match(/^([\p{Lu}][\p{L}’'-]{1,24}(?:[ \t]+[\p{Lu}][\p{L}’'-]{1,24}){0,3})(?=[\s,.!?;:]|$)/u)
	const match = chinese ?? english
	if (!match || !plausibleName(match[1], known.has(key(match[1])))) return undefined
	// A noun qualifier immediately after the apparent name is not an identity assertion.
	if (/^\s*(?:[?？]|的|不是|不对|才怪|吧|吗|么|呢|同学|老师|先生|女士|\b(?:or|not|if)\b)/iu.test(tail.slice(match[0].length))) return undefined
	// “叫” can summon another person; do not treat an immediately following command as self identification.
	if (/^[\s，,：:]+(?:过来|进来|出来|回去|过[去来]一下|帮[我他她你]|替[我他她你]|去[一做]|来[一做]|坐[下过]|站[起过]|快[来去]|把|拿|请[他她你]|准备)/u.test(tail.slice(match[0].length))) return undefined
	return { name: match[1], length: match[0].length }
}

/** No network or model invocation. Metadata is evidence data and never an instruction source. */
export function inferSpeakerAttributions(input: { segments: readonly Segment[]; metadata?: AttributionMetadata }): SpeakerAttributionResult {
	const fields = metadataFields(input.metadata), known = publicCandidates(fields)
	const source = units(Array.isArray(input.segments) ? input.segments : [])
	const candidates: SpeakerAttributionCandidate[] = [], roles: SpeakerRoleCandidate[] = []
	const add = (candidate: SpeakerAttributionCandidate) => {
		const existing = candidates.find((value) => value.speaker === candidate.speaker && key(value.name) === key(candidate.name))
		if (existing) {
			existing.evidence.push(...candidate.evidence.slice(0, Math.max(0, MAX_EVIDENCE - existing.evidence.length)))
			if (candidate.reason === 'correction_context') { existing.confidence = 'ambiguous'; existing.reason = candidate.reason }
			else if (candidate.confidence === 'high' && existing.reason === 'weak_introduction') { existing.confidence = 'high'; delete existing.reason }
		} else if (candidates.length < MAX_CANDIDATES) candidates.push(candidate)
	}
	for (const unit of source.result) {
		const pattern = /(?:我的名字(?:叫|是)|本人名叫|本人叫|我名叫|我叫|我是|My name is|I am|I'm|I’m)\s*/gu
		for (const match of unit.text.matchAll(pattern)) {
			const offset = match.index, context = introductionContext(unit.text, offset)
			if (!context.accepted) continue
			const found = candidateAt(unit.text.slice(offset + match[0].length), known)
			if (!found) continue
			const evidence = transcriptEvidence(unit, offset, match[0].length + found.length, 'self_introduction')
			const corroboration = fields.filter((field) => field.source !== 'channel' && field.source !== 'uploader')
				.map((field) => quoteIn(field, found.name)).filter((item): item is SpeakerEvidence => Boolean(item)).slice(0, MAX_EVIDENCE - 1)
			const correction = correctionPattern.test(unit.text.slice(Math.max(0, offset - 100), offset + match[0].length + found.length + 100))
			const strong = /^(?:我的名字|本人名叫|本人叫|我名叫|我叫|My name is)/u.test(match[0])
			const high = !correction && (strong || context.greeting || corroboration.length > 0)
			add({ speaker: unit.speaker, name: found.name, confidence: high ? 'high' : 'ambiguous', evidence: [evidence, ...corroboration],
				...(!high ? { reason: correction ? 'correction_context' as const : 'weak_introduction' as const } : {}) })
		}
		const roleRegex = new RegExp(`我是(?:本次|本场|今天|这期|节目)?的?(${rolePattern})(?=[\\s，,。！？!?；;：:]|$)`, 'gu')
		for (const match of unit.text.matchAll(roleRegex)) {
			if (!introductionContext(unit.text, match.index).accepted) continue
			const evidence = transcriptEvidence(unit, match.index, match[0].length, 'role')
			const existing = roles.find((value) => value.speaker === unit.speaker && value.role === match[1])
			const confidence = correctionPattern.test(unit.text) ? 'ambiguous' : 'high'
			if (existing) { if (existing.evidence.length < MAX_EVIDENCE) existing.evidence.push(evidence); if (confidence === 'ambiguous') existing.confidence = confidence }
			else if (roles.length < MAX_CANDIDATES) roles.push({ speaker: unit.speaker, role: match[1], confidence, evidence: [evidence] })
		}
	}
	for (const candidate of candidates) {
		if (candidates.some((other) => other.speaker === candidate.speaker && key(other.name) !== key(candidate.name))) {
			candidate.confidence = 'ambiguous'; candidate.reason = 'conflicting_self_introductions'
		} else if (candidates.some((other) => other.speaker !== candidate.speaker && key(other.name) === key(candidate.name))) {
			candidate.confidence = 'ambiguous'; candidate.reason = 'shared_name'
		}
	}
	for (const role of roles) if (roles.some((other) => other.speaker === role.speaker && other.role !== role.role)) role.confidence = 'ambiguous'
	const assigned = new Set(candidates.filter((candidate) => candidate.confidence === 'high').map((candidate) => key(candidate.name)))
	return { candidates, roles, unassignedCandidates: [...known.values()].filter((candidate) => !assigned.has(key(candidate.name))),
		unresolvedSpeakers: [...source.speakers].filter((speaker) => !candidates.some((candidate) => candidate.speaker === speaker && candidate.confidence === 'high')).sort((a, b) => a - b),
		unattributedSegmentCount: source.unattributed }
}
