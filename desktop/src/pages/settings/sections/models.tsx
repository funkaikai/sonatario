import { useState } from 'react'
import { Check, Download, FolderOpen, Pencil, X } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import NumberField from '~/components/number-field'
import { Input } from '~/components/ui/input'
import { Switch } from '~/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { IconAction, SettingsGroup, SettingsRow, rowControlClass, type SettingsViewModel } from './shared'
import { getFriendlyModelName, getModelsFolder } from '~/lib/model'
import { ModelGlyph } from '~/components/brand-glyph'
import { isQwenModelPath } from '~/lib/qwen'
import { QwenModelSection } from './qwen-model'
import { useModelLocked } from '~/lib/model-lock'
import { toast } from 'sonner'
import { QwenLocalDirectory } from './qwen-local-directory'

export function ModelsSection({ vm }: { vm: SettingsViewModel }) {
	const [editingPath, setEditingPath] = useState<string | null>(null)
	const [editingName, setEditingName] = useState('')
	const [qwenBusy, setQwenBusy] = useState(false)
	const [directoryBusy, setDirectoryBusy] = useState(false)
	const modelLocked = useModelLocked()
	const currentModel = vm.models.find((model) => model.path === vm.preference.modelPath)
	const isRenaming = Boolean(currentModel && editingPath === currentModel.path)
	const qwenSelected = isQwenModelPath(vm.preference.modelPath ?? '')
	async function openModelFolder() {
		try { await vm.openSelectedModel(currentModel?.path ?? await getModelsFolder()) }
		catch { toast.error('无法打开模型目录，请检查本机访问权限后重试。') }
	}

	function commitRename() {
		if (!currentModel) return
		const name = editingName.trim()
		if (name) vm.preference.setModelDisplayNames({ ...vm.preference.modelDisplayNames, [currentModel.path]: name })
		setEditingPath(null)
	}

	function startRename() {
		if (!currentModel) return
		setEditingPath(currentModel.path)
		setEditingName(vm.preference.modelDisplayNames[currentModel.path] ?? getFriendlyModelName(currentModel.name))
	}

	return (
		<div className="space-y-6">
			{modelLocked && <p className="text-xs text-muted-foreground">任务处理中，语音模型暂时无法切换</p>}
			<SettingsGroup>
				<SettingsRow label={m.selectModel()} description={!vm.models.length ? '选择已有模型目录，或下载下方的语音模型。' : undefined} clampDescription={false}>
					{isRenaming ? (
						<>
							<Input
								autoFocus
								value={editingName}
								onChange={(event) => setEditingName(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === 'Enter') commitRename()
									if (event.key === 'Escape') setEditingPath(null)
								}}
								className={`w-56 ${rowControlClass}`}
							/>
							<IconAction variant="outline" label={m.save()} icon={<Check className="h-4 w-4" />} onClick={commitRename} />
							<IconAction variant="outline" label={m.cancel()} icon={<X className="h-4 w-4" />} onClick={() => setEditingPath(null)} />
						</>
					) : (
						<>
							<Select
								disabled={qwenBusy || directoryBusy || modelLocked}
								value={vm.preference.modelPath ?? undefined}
								onValueChange={vm.selectModel}
								onOpenChange={(open) => {
									if (open) vm.loadModels()
								}}>
								<SelectTrigger className={`w-56 ${rowControlClass}`}>
									<SelectValue placeholder={vm.models.length ? m.selectModel() : '尚未安装本地模型'} />
								</SelectTrigger>
								<SelectContent>
									{!vm.models.length && <p role="status" className="max-w-56 px-3 py-3 text-xs leading-5 text-muted-foreground">还没有可选择的模型。可在下方选择已有 Qwen 模型目录并保存，或点击“下载并使用”；下载完成后会自动选择。</p>}
									{vm.models.map((model, index) => (
										<SelectItem key={index} value={model.path}>
											<span className="flex items-center gap-2">
												<ModelGlyph name={model.name} className="text-muted-foreground" />
												{vm.preference.modelDisplayNames[model.path] ?? getFriendlyModelName(model.name)}
											</span>
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<IconAction
								variant="outline"
								label={currentModel ? m.showInFolder() : '打开模型目录'}
								icon={<FolderOpen className="h-4 w-4" />}
								onClick={() => void openModelFolder()}
							/>
							{currentModel && <IconAction
								variant="outline"
								label={m.rename()}
								icon={<Pencil className="h-4 w-4" />}
								onClick={startRename}
							/>}
						</>
					)}
				</SettingsRow>
			</SettingsGroup>

			{vm.isMacOS && <><QwenLocalDirectory vm={vm} disabled={qwenBusy} onBusyChange={setDirectoryBusy} /><QwenModelSection vm={vm} disabled={directoryBusy} onBusyChange={setQwenBusy} /></>}

			<SettingsGroup title={m.settingsHardware()}>
				<SettingsRow label={m.transcribeOnCpu()} description={m.transcribeOnCpuInfo()}>
					<Switch
						checked={qwenSelected || vm.preference.noGpu}
						disabled={qwenSelected}
						onCheckedChange={vm.preference.setNoGpu}
						aria-label={m.transcribeOnCpu()}
					/>
				</SettingsRow>

				{!vm.isMacOS && !vm.preference.noGpu && !qwenSelected && (
					<SettingsRow label={m.gpuDevice()}>
						{vm.gpuDevices.length > 0 ? (
							<Select
								value={vm.preference.gpuDevice != null ? String(vm.preference.gpuDevice) : 'auto'}
								onValueChange={(value) => {
									vm.preference.setGpuDevice(value === 'auto' ? null : parseInt(value, 10))
								}}>
								<SelectTrigger className={`w-56 ${rowControlClass}`}>
									<SelectValue placeholder={m.gpuDevice()} />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="auto">{m.auto()}</SelectItem>
									{vm.gpuDevices.map((device) => (
										<SelectItem key={device.index} value={String(device.index)}>
											{device.description}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : (
							<NumberField
								aria-label={m.gpuDevice()}
								value={vm.preference.gpuDevice ?? -1}
								min={-1}
								max={16}
								// Below zero means "no device pinned" — the placeholder the empty field used to show.
								format={(device) => (device < 0 ? m.auto() : undefined)}
								onChange={(value) => vm.preference.setGpuDevice(value < 0 ? null : value)}
							/>
						)}
					</SettingsRow>
				)}
			</SettingsGroup>

			{vm.corruptModels.some((model) => !isQwenModelPath(model.path)) && (
				<SettingsGroup title={m.modelFileCorrupt()}>
					{vm.corruptModels
						.filter((model) => !isQwenModelPath(model.path))
						.map((model) => (
							<SettingsRow
								key={model.path}
								label={getFriendlyModelName(model.name)}
								description={m.modelFileCorruptDescription({ name: model.name })}>
								<IconAction
									label={m.reDownload()}
									icon={<Download className="h-4 w-4" />}
									onClick={() => vm.redownloadModel(model)}
									disabled={qwenBusy || directoryBusy || modelLocked}
								/>
								<IconAction
									label={m.showInFolder()}
									icon={<FolderOpen className="h-4 w-4" />}
									onClick={() => vm.openSelectedModel(model.path)}
								/>
							</SettingsRow>
						))}
				</SettingsGroup>
			)}
		</div>
	)
}
