/** Private, bounded host protocol. Authentication is never sent to a model. */
import { writeFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_BYTES = 8 * 1024 * 1024
const failure = (code) => Object.assign(new Error(code), { code })

const PUBLIC_CODES = new Set([
	'cloud_invalid_request', 'cloud_invalid_transport', 'cloud_invalid_response', 'cloud_invalid_result_path',
	'cloud_input_too_large', 'cloud_result_too_large', 'cloud_connection_failed', 'cloud_capability_denied',
	'cloud_missing_capability', 'cloud_timeout', 'cloud_tool_failed', 'cloud_remote_error', 'cloud_execution_failed',
	'cloud_auth_required', 'cloud_permission_denied', 'cloud_confirmation_required',
	'cloud_delete_approval_required', 'cloud_delete_failed', 'cloud_doc_not_found', 'cloud_wiki_not_found',
	'ambiguous_recovery', 'content_limit', 'identity_changed', 'incomplete_pagination', 'invalid_api_result',
	'invalid_content', 'invalid_identifier', 'invalid_operation', 'invalid_request', 'invalid_revision', 'invalid_title',
	'missing_precondition', 'original_changed', 'remote_changed', 'result_uncertain', 'space_not_private',
	'structural_update_required', 'structure_changed', 'target_mismatch', 'title_mismatch', 'unsupported_format',
	'unsupported_structure', 'unsupported_tool',
])

export async function readInput(input) {
	const chunks = []
	let bytes = 0
	for await (const chunk of input) {
		bytes += chunk.length
		if (bytes > MAX_BYTES) throw failure('cloud_input_too_large')
		chunks.push(chunk)
	}
	let inputValue
	try { inputValue = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
	catch { throw failure('cloud_invalid_request') }
	if (!inputValue || typeof inputValue !== 'object' || Array.isArray(inputValue)
		|| !inputValue.request || typeof inputValue.request !== 'object' || Array.isArray(inputValue.request)) throw failure('cloud_invalid_request')
	return inputValue
}

export async function writeResult(envelope, destination = process.env.CLOUD_NOTES_RESULT_FILE) {
	const encoded = JSON.stringify(envelope)
	if (Buffer.byteLength(encoded) > MAX_BYTES) throw failure('cloud_result_too_large')
	if (destination) {
		if (!isAbsolute(destination) || resolve(destination) !== destination
			|| await realpath(dirname(destination)) !== await realpath(process.cwd())) throw failure('cloud_invalid_result_path')
		await writeFile(destination, encoded, { flag: 'wx', mode: 0o600 })
	} else process.stdout.write(`${encoded}\n`)
}

async function main() {
	// Dependency diagnostics may include remote payloads. Only the bounded envelope is public.
	process.emitWarning = () => {}
	process.stderr.write = (_chunk, encoding, callback) => { (typeof encoding === 'function' ? encoding : callback)?.(); return true }
	const watchdog = setTimeout(() => {
		// No success receipt on deadline: the caller must reconcile possibly completed writes.
		process.exit(1)
  }, 900000)
	let envelope
	try {
		const { request, transport } = await readInput(process.stdin)
		if (transport?.type !== 'lark-cli') throw failure('cloud_invalid_transport')
		const { runFeishu, CLOUD_NOTE_TOOLS } = await import('./cloud-notes-feishu.mjs')
		const { withLarkCli } = await import('./cloud-notes-lark-cli.mjs')
		const progress = process.env.CLOUD_NOTES_RESULT_FILE && process.env.CLOUD_NOTES_PROGRESS === '1'
			? (event) => process.stdout.write(`${JSON.stringify(event)}\n`) : undefined
		const data = await withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => runFeishu(request, call, progress))
		envelope = { ok: true, data }
	} catch (error) {
		const code = PUBLIC_CODES.has(error?.code) ? error.code : 'cloud_execution_failed'
		envelope = { ok: false, code }
	}
	try { await writeResult(envelope) }
	catch { process.exitCode = 1 }
	finally { clearTimeout(watchdog) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
