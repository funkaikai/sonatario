import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MAX_BYTES, readInput, writeResult } from './cloud-notes.mjs'

async function run(input, cwd, extraEnv = {}) {
	const child = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('./cloud-notes.mjs', import.meta.url))],
		{ cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', HOME: cwd, NODE_NO_WARNINGS: '1', ...extraEnv } })
	let stdout = '', stderr = ''
	child.stdout.on('data', (chunk) => { stdout += chunk })
	child.stderr.on('data', (chunk) => { stderr += chunk })
	child.stdin.end(JSON.stringify(input))
	const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
	return { code, stdout, stderr }
}

test('host protocol rejects invalid UTF-8, JSON and oversized input', async () => {
	await assert.rejects(readInput(Readable.from([Buffer.alloc(MAX_BYTES + 1)])), { code: 'cloud_input_too_large' })
	await assert.rejects(readInput(Readable.from([Buffer.from('not JSON')])), { code: 'cloud_invalid_request' })
	await assert.rejects(readInput(Readable.from([Buffer.from([0xff])])), { code: 'cloud_invalid_request' })
	await assert.rejects(readInput(Readable.from([Buffer.from('{"request":[]}')])), { code: 'cloud_invalid_request' })
})

test('host protocol creates a bounded private result file only in the request directory', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'cloud-runtime-test-'))
	const oldDirectory = process.cwd()
	try {
		process.chdir(directory)
		const destination = join(directory, 'result.json')
		await writeResult({ ok: true, data: { value: 'x'.repeat(12000) } }, destination)
		assert.equal(JSON.parse(await readFile(destination, 'utf8')).data.value.length, 12000)
		assert.equal((await stat(destination)).mode & 0o777, 0o600)
		await assert.rejects(writeResult({ ok: true }, destination), { code: 'EEXIST' })
		await assert.rejects(writeResult({ ok: true }, join(oldDirectory, 'other.json')), { code: 'cloud_invalid_result_path' })
		await assert.rejects(writeResult({ ok: true, data: 'x'.repeat(MAX_BYTES) }, destination), { code: 'cloud_result_too_large' })
	} finally { process.chdir(oldDirectory); await rm(directory, { recursive: true, force: true }) }
})

test('complete bundled CLI path calls the adapter through DSH and emits only the safe envelope', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'cloud-runtime-cli-'))
	try {
		const command = join(directory, 'lark-cli')
		await writeFile(command, `#!${process.execPath}\nconst assert=require('node:assert/strict');
assert.deepEqual(process.argv.slice(2),['api','GET','/open-apis/authen/v1/user_info','--as','user','--format','json']);
console.error('private-fixture-credential');
console.log(JSON.stringify({ok:true,identity:'user',data:{open_id:'fixture-user',tenant_key:'fixture-tenant'}}));`)
		await chmod(command, 0o700)
		const input = { request: { op: 'check' }, transport: { type: 'lark-cli', command } }
		const expected = { ok: true, data: { accountId: 'fixture-user', tenantId: 'fixture-tenant' } }
		const direct = await run(input, directory)
		assert.equal(direct.code, 0)
		assert.equal(direct.stderr, '')
		assert.deepEqual(JSON.parse(direct.stdout), expected)
		const destination = join(directory, 'result.json')
		const file = await run(input, directory, { CLOUD_NOTES_RESULT_FILE: destination })
		assert.deepEqual(file, { code: 0, stdout: '', stderr: '' })
		assert.deepEqual(JSON.parse(await readFile(destination, 'utf8')), expected)
		assert.equal((await stat(destination)).mode & 0o777, 0o600)
		const readResult = join(directory, 'read-result.json')
		const read = await run({ ...input, request: { op: 'read', expectedAccountId: 'different-user' } },
			directory, { CLOUD_NOTES_RESULT_FILE: readResult, CLOUD_NOTES_PROGRESS: '1' })
		assert.deepEqual(read, { code: 0, stdout: '{"phase":"compare"}\n', stderr: '' })
		assert.deepEqual(JSON.parse(await readFile(readResult, 'utf8')), { ok: false, code: 'identity_changed' })
	} finally { await rm(directory, { recursive: true, force: true }) }
})

test('legacy MCP transports and unknown errors cannot escape the host envelope', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'cloud-runtime-reject-'))
	try {
		for (const transport of [{ type: 'stdio', command: '/bin/sh' }, { type: 'streamable-http', url: 'https://example.invalid/mcp' }]) {
			const result = await run({ request: { op: 'check' }, transport }, directory)
			assert.deepEqual(JSON.parse(result.stdout), { ok: false, code: 'cloud_invalid_transport' })
			assert.equal(result.stderr, '')
		}
		const command = join(directory, 'lark-cli')
		await writeFile(command, `#!${process.execPath}\nconsole.error('secret-credential');process.exitCode=1;`)
		await chmod(command, 0o700)
		const result = await run({ request: { op: 'check' }, transport: { type: 'lark-cli', command } }, directory)
		assert.deepEqual(JSON.parse(result.stdout), { ok: false, code: 'cloud_tool_failed' })
		assert.equal(result.stderr, '')
	} finally { await rm(directory, { recursive: true, force: true }) }
})
