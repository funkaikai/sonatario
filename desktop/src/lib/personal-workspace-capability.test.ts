import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The browser fs mock cannot expose a missing native grant. lstat is not in fs:default.
describe('personal workspace native permissions', () => {
	it('grants metadata validation and atomic persistence commands in the main window', () => {
		const capability = JSON.parse(readFileSync(join(__dirname, '../../src-tauri/capabilities/main.json'), 'utf8'))
		const required = ['lstat', 'mkdir', 'read-dir', 'read-text-file', 'write-text-file', 'rename', 'remove']
		expect(capability.windows).toContain('main')
		expect(required.filter((command) => !capability.permissions.includes(`fs:allow-${command}`))).toEqual([])
		expect(capability.permissions.find((entry: { identifier?: string }) => entry.identifier === 'fs:scope').allow)
			.toContainEqual(expect.objectContaining({ path: '$APPDATA/**' }))
	})
})
