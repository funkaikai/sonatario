// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import { lockModel } from '~/lib/model-lock'
import { ModelsSection } from './models'
import type { SettingsViewModel } from './shared'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), getModelsFolder: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('~/lib/model', () => ({ getFriendlyModelName: (name: string) => name, getModelsFolder: mocks.getModelsFolder }))
vi.mock('~/providers/toast', () => ({ useToastProvider: () => ({ open: false }) }))
vi.mock('~/components/number-field', () => ({ default: () => null }))

beforeEach(() => {
	vi.clearAllMocks()
	HTMLElement.prototype.scrollIntoView = vi.fn()
	mocks.getModelsFolder.mockResolvedValue('/models')
	mocks.invoke.mockResolvedValue({ path: '/models/Qwen3-ASR-1.7B', installed: false, reason: null })
})
afterEach(cleanup)

function fixture() {
	const vm = {
		models: [], corruptModels: [], isMacOS: true, gpuDevices: [],
		preference: { modelPath: null, modelDisplayNames: {}, noGpu: true },
		loadModels: vi.fn().mockResolvedValue(undefined), selectModel: vi.fn().mockResolvedValue(undefined),
		openSelectedModel: vi.fn().mockResolvedValue(undefined),
	} as unknown as SettingsViewModel
	return { vm, element: <TooltipProvider><ModelsSection vm={vm} /></TooltipProvider> }
}

describe('local model first installation', () => {
	it('offers an explicit installation action, an informative empty selector, and a usable folder entry', async () => {
		const { vm, element } = fixture()
		render(element)
		const download = await screen.findByRole('button', { name: '下载并使用' })
		expect(download.hasAttribute('disabled')).toBe(false)
		const selector = screen.getByRole('combobox')
		expect(selector.hasAttribute('disabled')).toBe(false)
		fireEvent.keyDown(selector, { key: 'ArrowDown' })
		expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringContaining('下载完成后会自动选择'))
		fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
		fireEvent.click(await screen.findByRole('button', { name: '打开模型目录' }))
		await waitFor(() => expect(vm.openSelectedModel).toHaveBeenCalledWith('/models'))
		expect(screen.queryByRole('button', { name: m.rename() })).toBeNull()
	})

	it('keeps reveal and rename available for an installed selection', () => {
		const { vm, element } = fixture()
		vm.models = [{ name: 'whisper', path: '/models/whisper.bin' }]
		vm.preference.modelPath = '/models/whisper.bin'
		render(element)
		fireEvent.click(screen.getByRole('button', { name: m.showInFolder() }))
		expect(vm.openSelectedModel).toHaveBeenCalledWith('/models/whisper.bin')
		expect(screen.getByRole('button', { name: m.rename() }).hasAttribute('disabled')).toBe(false)
	})

	it('preserves model-switch protection while a local job is using the model', async () => {
		const unlock = lockModel()
		try {
			render(fixture().element)
			expect(screen.getByRole('combobox').hasAttribute('disabled')).toBe(true)
			const download = await screen.findByRole('button', { name: '下载并使用' })
			expect(download.hasAttribute('disabled')).toBe(true)
			expect(screen.getByRole('button', { name: '打开模型目录' }).hasAttribute('disabled')).toBe(false)
		} finally { unlock() }
	})
})
