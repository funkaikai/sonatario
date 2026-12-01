import { usePreferenceProvider } from '~/providers/preference'
import { SettingsGroup, SettingsNote, SettingsRow } from './shared'

export function SubtitlesSection() {
	const preference = usePreferenceProvider()
	const manualFirst = preference.subtitlePolicy === undefined || preference.subtitlePolicy === 'manual-first'

	return <div className="space-y-6">
		<SettingsGroup title="网络视频文字来源" description="用于新提交的视频链接，本地文件、录音和重新识别仍使用语音识别。">
			<SettingsRow label="字幕使用策略" description="人工原语言字幕通过完整性检查后，直接生成文稿，跳过语音识别。" clampDescription={false}>
				<select aria-label="字幕使用策略" value={manualFirst ? 'manual-first' : 'asr'}
					onChange={(event) => preference.setSubtitlePolicy?.(event.target.value === 'manual-first' ? 'manual-first' : 'asr')}
					className="h-9 max-w-52 rounded-lg border border-border bg-background px-3 text-sm">
					<option value="manual-first">仅人工原语言字幕优先</option>
					<option value="asr">始终语音识别</option>
				</select>
			</SettingsRow>
			<SettingsNote>平台自动字幕、机器翻译、来源或原语言不明，以及读取失败或明显残缺的字幕，均回退到所选语音识别模型。</SettingsNote>
		</SettingsGroup>
		<SettingsGroup title="字幕质量与核对">
			<SettingsNote>完整性检查会排除乱码、时间轴异常、明显缺段和重复内容；通过检查不代表字幕与音频完全一致，也不代表已经人工核对准确性。</SettingsNote>
			<SettingsNote>音频仍会下载并保留，方便播放核对。结果会标明平台人工字幕及语言；不满意时可使用最近记录中的“重新转录”，改用语音识别模型。</SettingsNote>
		</SettingsGroup>
	</div>
}
