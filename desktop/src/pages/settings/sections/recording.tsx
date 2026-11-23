import { invoke } from '@tauri-apps/api/core'
import { platform } from '@tauri-apps/plugin-os'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import ShortcutRecorder from '~/components/shortcut-recorder'
import { MeetingServiceIcons } from '~/components/meeting-service-icons'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import { getDefaultRecordingShortcut } from '~/lib/config'
import type { PermissionStatus } from '~/lib/permissions'
import { m } from '~/paraglide/messages.js'
import { useRecordingShortcut } from '~/providers/recording-shortcut'
import { usePreferenceProvider } from '~/providers/preference'
import { SettingsGroup, SettingsRow } from './shared'
import { openSettingsSection } from '~/lib/app'
import { CloudProviderMark } from '~/components/cloud-provider-marks'

type PermissionKind = 'microphone' | 'system_audio'

const statusLabels: Record<PermissionStatus, () => string> = {
	granted: m.permissionGranted,
	denied: m.permissionDenied,
	not_determined: m.permissionNotDetermined,
	restricted: m.permissionRestricted,
	not_applicable: m.permissionNotApplicable,
}

export function normalizePermissionStatus(value: PermissionStatus | boolean): PermissionStatus {
	if (typeof value === 'boolean') return value ? 'granted' : 'denied'
	return value
}

function PermissionRow({ kind, label, description }: { kind: PermissionKind; label: string; description: string }) {
	const [status, setStatus] = useState<PermissionStatus | null>(null)
	const [checking, setChecking] = useState(true)
	const statusCommand = kind === 'microphone' ? 'get_microphone_permission_status' : 'get_system_audio_permission_status'
	const requestCommand = kind === 'microphone' ? 'request_microphone_permission' : 'request_system_audio_permission'
	const settingsCommand = kind === 'microphone' ? 'open_microphone_settings' : 'open_system_audio_settings'

	const refresh = useCallback(async () => {
		setChecking(true)
		try {
			setStatus(await invoke<PermissionStatus>(statusCommand))
		} catch (error) {
			console.error(`Could not check ${kind} permission:`, error)
			setStatus(null)
		} finally {
			setChecking(false)
		}
	}, [kind, statusCommand])

	useEffect(() => {
		void refresh()
		window.addEventListener('focus', refresh)
		return () => window.removeEventListener('focus', refresh)
	}, [refresh])

	async function requestAccess() {
		setChecking(true)
		try {
			const result = await invoke<PermissionStatus | boolean>(requestCommand)
			setStatus(normalizePermissionStatus(result))
		} catch (error) {
			console.error(`Could not request ${kind} permission:`, error)
			toast.error(m.permissionCheckFailed(), { description: String(error) })
		} finally {
			setChecking(false)
		}
	}

	async function openSettings() {
		try {
			await invoke(settingsCommand)
		} catch (error) {
			console.error(`Could not open ${kind} settings:`, error)
			toast.error(m.permissionCheckFailed(), { description: String(error) })
		}
	}

	const showSettings = status === 'denied' || status === 'restricted'
	// The system-audio preflight API cannot distinguish "never asked" from denied, so keep the
	// request action available there; a denied microphone has a precise status and goes to Settings.
	const showRequest = status === 'not_determined' || status === null || (kind === 'system_audio' && status === 'denied')

	return (
		<SettingsRow label={label} description={description}>
			<span className="text-xs text-muted-foreground">
				{checking ? m.permissionChecking() : status ? statusLabels[status]() : m.permissionCheckFailed()}
			</span>
			{showRequest && (
				<Button variant="outline" size="sm" disabled={checking} onClick={requestAccess}>
					{m.requestPermission()}
				</Button>
			)}
			{showSettings && (
				<Button variant="outline" size="sm" disabled={checking} onClick={openSettings}>
					{m.openSystemSettings()}
				</Button>
			)}
		</SettingsRow>
	)
}

/**
 * Google Meet is recognised by reading the browser's window title, which macOS gates behind Screen
 * Recording. Zoom and Teams come from the process list and work without it, so this never blocks
 * the feature — it says which half is missing, and offers the one place that can fix it.
 */
function MeetPermissionRow({ enabled }: { enabled: boolean }) {
	const [status, setStatus] = useState<PermissionStatus | null>(null)

	const refresh = useCallback(async () => {
		try {
			setStatus(await invoke<PermissionStatus>('get_screen_recording_permission_status'))
		} catch (error) {
			console.error('Could not check screen recording permission:', error)
			setStatus(null)
		}
	}, [])

	useEffect(() => {
		if (!enabled) return
		void refresh()
		// macOS reports the new answer only once the app is focused again after a grant.
		window.addEventListener('focus', refresh)
		return () => window.removeEventListener('focus', refresh)
	}, [enabled, refresh])

	// The prompt only ever appears once per app; asking on enable is the single chance to show it.
	useEffect(() => {
		if (!enabled || status !== 'not_determined') return
		void invoke<PermissionStatus>('request_screen_recording_permission')
			.then(setStatus)
			.catch((error) => console.error('Could not request screen recording permission:', error))
	}, [enabled, status])

	if (!enabled || status === null || status === 'granted' || status === 'not_applicable') return null

	return (
		<SettingsRow label={m.meetPermission()} description={m.meetPermissionInfo()}>
			<button
				type="button"
				onClick={() => void invoke('open_screen_recording_settings')}
				className="cursor-pointer text-xs font-medium text-primary underline-offset-4 hover:underline">
				{m.openSystemSettings()}
			</button>
		</SettingsRow>
	)
}

export function RecordingSection() {
	const shortcut = useRecordingShortcut()
	const { meetingDetectionEnabled, setMeetingDetectionEnabled, autoTranscribeAfterRecording, setAutoTranscribeAfterRecording,
		realtimeTranscriptionEnabled, setRealtimeTranscriptionEnabled } = usePreferenceProvider()
	const isMacOS = platform() === 'macos'

	return (
		<div className="space-y-6">
			<SettingsGroup title="实时语音转录">
				<SettingsRow label={<span className="flex items-center gap-2"><CloudProviderMark provider="aliyun" className="h-4 w-4" />阿里云百炼 · 边录边转</span>}
					description="开启后，麦克风和所选系统声音会实时发送至百炼，停止录音后保存音频与文字。复用百炼 API Key，无需 OSS。" clampDescription={false}>
					<Switch aria-label="阿里云百炼实时转录" checked={realtimeTranscriptionEnabled}
						disabled={shortcut.isShortcutRecording || shortcut.realtime.starting || shortcut.realtime.finalizing || shortcut.realtime.stage === 'listening'}
						onCheckedChange={setRealtimeTranscriptionEnabled} />
				</SettingsRow>
				<div className="space-y-2 px-4 pb-4 text-xs text-muted-foreground">
					<p>实时模型：Qwen-Audio 3.1 ASR Streaming。与文件转录的模型选择独立，按百炼用量计费。</p>
					<Button variant="outline" size="sm" onClick={() => openSettingsSection('transcription')}>配置百炼 API Key</Button>
				</div>
			</SettingsGroup>
			<SettingsGroup title={m.meetingDetection()}>
				<SettingsRow label={<MeetingServiceIcons label={m.supportedMeetingServices()} />} description={m.meetingDetectionInfo()}>
					<Switch checked={meetingDetectionEnabled} onCheckedChange={setMeetingDetectionEnabled} aria-label={m.meetingDetection()} />
				</SettingsRow>
				<MeetPermissionRow enabled={meetingDetectionEnabled} />
			</SettingsGroup>

			<SettingsGroup title={m.recordingControls()}>
				<SettingsRow label={m.autoTranscribeAfterRecording()} description={realtimeTranscriptionEnabled ? '实时转录已在录音时识别，无需再次提交文件。此选项只在关闭实时转录时生效。' : m.autoTranscribeAfterRecordingInfo()}>
					<Switch
						checked={autoTranscribeAfterRecording}
						disabled={realtimeTranscriptionEnabled}
						onCheckedChange={setAutoTranscribeAfterRecording}
						aria-label={m.autoTranscribeAfterRecording()}
					/>
				</SettingsRow>
				<SettingsRow label={m.recordingShortcutEnabled()} description={m.recordingShortcutEnabledInfo()}>
					<Switch checked={shortcut.recordingShortcutEnabled} onCheckedChange={shortcut.setRecordingShortcutEnabled} />
				</SettingsRow>
				{shortcut.recordingShortcutEnabled && (
					<SettingsRow label={m.recordingShortcut()} description={m.recordingShortcutInfo()}>
						<ShortcutRecorder
							value={shortcut.recordingShortcut}
							onChange={shortcut.setRecordingShortcut}
							defaultValue={getDefaultRecordingShortcut()}
							onCapturingChange={shortcut.setRecordingShortcutCapturing}
						/>
					</SettingsRow>
				)}
			</SettingsGroup>

			{isMacOS && (
				<SettingsGroup title={m.recordingPermissions()}>
					<PermissionRow kind="microphone" label={m.microphonePermission()} description={m.microphonePermissionInfo()} />
					<PermissionRow kind="system_audio" label={m.systemAudioPermission()} description={m.systemAudioPermissionInfo()} />
				</SettingsGroup>
			)}
		</div>
	)
}
