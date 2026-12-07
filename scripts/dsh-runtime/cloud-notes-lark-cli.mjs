/** Fixed Feishu capabilities executed by DSH through the official native lark-cli. */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { CLOUD_NOTE_TOOLS } from './cloud-notes-feishu.mjs'

const MAX_INPUT = 4 * 1024 * 1024
const MAX_OUTPUT = 8 * 1024 * 1024
const MAX_STDERR = 64 * 1024
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const failure = (code) => Object.assign(new Error(code), { code })
function requireValue(condition, code = 'cloud_invalid_request') { if (!condition) throw failure(code) }
function fields(value, allowed, required = []) {
  requireValue(record(value) && Object.keys(value).every((key) => allowed.includes(key)) && required.every((key) => own(value, key)))
  return value
}
function bounded(value, limit = MAX_INPUT) {
  let encoded
  try { encoded = JSON.stringify(value) } catch { throw failure('cloud_invalid_request') }
  requireValue(typeof encoded === 'string' && Buffer.byteLength(encoded) <= limit, 'cloud_input_too_large')
  return encoded
}
function clean(value, max = 8192) { return typeof value === 'string' && Buffer.byteLength(value) <= max && !/[\u0000-\u001f\u007f]/u.test(value) }
function id(value) { requireValue(typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/u.test(value)); return value }
function integer(value, max = Number.MAX_SAFE_INTEGER, min = 0) { requireValue(Number.isSafeInteger(value) && value >= min && value <= max); return value }
function plainText(value) { requireValue(typeof value === 'string' && !value.includes('\0')); return value }
function title(value) { requireValue(clean(value, 800) && value.trim() && [...value].length <= 200); return value }
function elements(items) {
  requireValue(Array.isArray(items) && items.length > 0 && items.length <= 100)
  let length = 0
  for (const item of items) {
    fields(item, ['text_run'], ['text_run']); fields(item.text_run, ['content'], ['content'])
    const text = plainText(item.text_run.content)
    requireValue([...text].length <= 2000); length += text.length
  }
  requireValue(length <= 100000)
}
function block(value) {
  const type = value?.block_type
  if (type === 27) {
    fields(value, ['block_type', 'image'], ['block_type', 'image']); fields(value.image, [])
    return
  }
  requireValue(type === 2 || type === 4)
  const kind = type === 2 ? 'text' : 'heading2'
  fields(value, ['block_type', kind], ['block_type', kind]); fields(value[kind], ['elements'], ['elements'])
  elements(value[kind].elements)
}
function page(params, revision = false) {
  fields(params, ['page_size', 'page_token', ...(revision ? ['document_revision_id'] : [])], ['page_size', ...(revision ? ['document_revision_id'] : [])])
  integer(params.page_size, 50, 1)
  if (own(params, 'page_token')) requireValue(clean(params.page_token) && params.page_token.length > 0)
  if (revision) integer(params.document_revision_id, Number.MAX_SAFE_INTEGER, 1)
}
function writeParams(params) {
  fields(params, ['document_revision_id', 'client_token'], ['document_revision_id', 'client_token'])
  integer(params.document_revision_id, Number.MAX_SAFE_INTEGER, 1)
  requireValue(typeof params.client_token === 'string' && /^[a-f0-9]{32}$/u.test(params.client_token))
}

/** Selectors remain provider-internal names; callers cannot supply arbitrary CLI verbs or URLs. */
export function buildLarkCommand(name, args) {
  requireValue(CLOUD_NOTE_TOOLS.includes(name), 'cloud_capability_denied')
  fields(args, ['useUAT', 'path', 'params', 'data'], ['useUAT'])
  requireValue(args.useUAT === true)
  bounded(args)
  const path = args.path ?? {}, params = args.params ?? {}
  let argv, data
  const expect = (paths = [], queries = [], body = false) => {
    fields(path, paths, paths); fields(params, queries)
    requireValue(body === own(args, 'data'))
    paths.forEach((key) => id(path[key]))
  }
  const pagingFlags = () => ['--page-size', String(params.page_size), ...(params.page_token ? [`--page-token=${params.page_token}`] : [])]
  const raw = (method, suffix) => {
    argv = ['api', method, `/open-apis/docx/v1/documents/${id(path.document_id)}${suffix}`]
    if (Object.keys(params).length) argv.push('--params', bounded(params, 16384))
  }
  switch (name) {
    case 'authen.v1.userInfo.get':
      expect(); argv = ['api', 'GET', '/open-apis/authen/v1/user_info']; break
    case 'wiki.v2.space.create':
      expect([], [], true)
      fields(args.data, ['name', 'description', 'open_sharing'], ['name', 'description', 'open_sharing'])
      title(args.data.name)
      requireValue(args.data.open_sharing === 'closed' && /^Sonatario cloud notes v1; operation=[A-Za-z0-9_-]{16,100}$/u.test(args.data.description))
      // This capability is issued only by the application's explicitly approved init operation.
      argv = ['wiki', 'spaces', 'create', '--yes']; data = args.data; break
    case 'wiki.v2.space.list':
      expect([], ['page_size', 'page_token']); page(params)
      argv = ['wiki', 'spaces', 'list', ...pagingFlags()]; break
    case 'wiki.v2.space.get':
      expect(['space_id']); argv = ['wiki', 'spaces', 'get', `--space-id=${path.space_id}`]; break
    case 'wiki.v2.space.getNode':
      expect([], ['token', 'obj_type']); id(params.token); requireValue(params.obj_type === 'wiki')
      argv = ['wiki', 'spaces', 'get_node', `--token=${params.token}`, '--obj-type', 'wiki']; break
    case 'wiki.v2.spaceNode.create':
      expect(['space_id'], [], true)
      fields(args.data, ['title', 'obj_type', 'node_type'], ['title', 'obj_type', 'node_type'])
      title(args.data.title); requireValue(args.data.obj_type === 'docx' && args.data.node_type === 'origin')
      argv = ['wiki', 'nodes', 'create', `--space-id=${path.space_id}`]; data = args.data; break
    case 'wiki.v2.spaceNode.list':
      expect(['space_id'], ['page_size', 'page_token']); page(params)
      argv = ['wiki', 'nodes', 'list', `--space-id=${path.space_id}`, ...pagingFlags()]; break
    case 'wiki.v2.spaceNode.delete':
      expect(['space_id', 'node_token'])
      argv = ['wiki', '+node-delete', `--space-id=${path.space_id}`, `--node-token=${path.node_token}`,
        '--obj-type', 'wiki', '--include-children=false', '--yes']; break
    case 'wiki.v2.task.getDeleteNode':
      expect(['task_id'])
      argv = ['drive', '+task_result', '--scenario', 'wiki_delete_node', `--task-id=${path.task_id}`]; break
    case 'docx.v1.document.get':
      expect(['document_id']); raw('GET', ''); break
    case 'docx.v1.documentBlock.list':
      expect(['document_id'], ['page_size', 'page_token', 'document_revision_id']); page(params, true)
      raw('GET', '/blocks'); break
    case 'docx.v1.media.upload':
      expect(['document_id', 'block_id'], [], true)
      fields(args.data, ['file', 'sourceHash'], ['file', 'sourceHash'])
      requireValue(/^cloud-image-[0-9]{4}\.jpg$/u.test(args.data.file)
        && /^[a-f0-9]{64}$/u.test(args.data.sourceHash))
      argv = ['docs', '+media-upload', '--file', `./${args.data.file}`, '--parent-type', 'docx_image',
        '--parent-node', path.block_id, '--doc-id', path.document_id]
      break
    case 'docx.v1.documentBlockChildren.create':
      expect(['document_id', 'block_id'], ['document_revision_id', 'client_token'], true); writeParams(params)
      fields(args.data, ['children', 'index'], ['children', 'index']); integer(args.data.index, 10000)
      requireValue(path.block_id === path.document_id && Array.isArray(args.data.children) && args.data.children.length > 0 && args.data.children.length <= 50)
      args.data.children.forEach(block)
      raw('POST', `/blocks/${path.block_id}/children`); data = args.data; break
    case 'docx.v1.documentBlockChildren.batchDelete':
      expect(['document_id', 'block_id'], ['document_revision_id', 'client_token'], true); writeParams(params)
      fields(args.data, ['start_index', 'end_index'], ['start_index', 'end_index'])
      integer(args.data.start_index, 10000); integer(args.data.end_index, 10000)
      requireValue(path.block_id === path.document_id && args.data.end_index > args.data.start_index && args.data.end_index - args.data.start_index <= 200)
      raw('DELETE', `/blocks/${path.block_id}/children/batch_delete`); data = args.data; break
    case 'docx.v1.documentBlock.batchUpdate':
      expect(['document_id'], ['document_revision_id', 'client_token'], true); writeParams(params)
      fields(args.data, ['requests'], ['requests'])
      requireValue(Array.isArray(args.data.requests) && args.data.requests.length > 0 && args.data.requests.length <= 200)
      for (const change of args.data.requests) {
        if (own(change, 'replace_image')) {
          fields(change, ['block_id', 'replace_image'], ['block_id', 'replace_image']); id(change.block_id)
          fields(change.replace_image, ['token'], ['token']); id(change.replace_image.token)
          continue
        }
        fields(change, ['block_id', 'update_text_elements'], ['block_id', 'update_text_elements']); id(change.block_id)
        fields(change.update_text_elements, ['elements'], ['elements']); elements(change.update_text_elements.elements)
      }
      raw('PATCH', '/blocks/batch_update'); data = args.data; break
  }
  if (data) argv.push('--data', '-')
  argv.push('--as', 'user', '--format', 'json')
  return { argv, stdin: data ? bounded(data) : '', ...(name === 'docx.v1.media.upload' ? { image: args.data } : {}) }
}

async function validateImage(command) {
  if (!command.image) return
  const file = resolve(command.image.file), metadata = await lstat(file)
  requireValue(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size > 4 && metadata.size <= 2 * 1024 * 1024
    && await realpath(file) === file, 'cloud_invalid_request')
  const bytes = await readFile(file)
  requireValue(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && createHash('sha256').update(bytes).digest('hex') === command.image.sourceHash, 'cloud_invalid_request')
}

function validateTransport(value) {
  try { fields(value, ['type', 'command', 'env'], ['type', 'command']) } catch { throw failure('cloud_invalid_transport') }
  requireValue(value.type === 'lark-cli' && clean(value.command, 4096) && isAbsolute(value.command), 'cloud_invalid_transport')
  requireValue(!/(?:^|[/\\])(?:sh|bash|zsh|fish|dash|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)$/iu.test(value.command), 'cloud_invalid_transport')
  const extra = value.env ?? {}
  requireValue(record(extra) && Object.keys(extra).length <= 64, 'cloud_invalid_transport')
  const env = {}
  // Rust sets HOME to the app-owned CLI profile; preserve it without exposing unrelated app secrets.
  for (const key of ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  for (const [key, item] of Object.entries(extra)) {
    requireValue(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(key) && clean(item, 16384)
      && !/^(?:NODE_.+|LD_.+|DYLD_.+|BASH_ENV|ENV|CLOUD_NOTES_RESULT_FILE|SONATARIO_CLOUD_MCP_TRANSPORT|__proto__|prototype|constructor)$/u.test(key), 'cloud_invalid_transport')
    env[key] = item
  }
  return { command: value.command, env: { ...env, PATH: '/usr/bin:/bin', NO_COLOR: '1', CI: '1',
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } }
}

function errorCode(value, fallback = 'cloud_remote_error') {
  if (!record(value) || !record(value.error)) return fallback
  const { type, subtype, code } = value.error
  if (code === 131011) return 'cloud_delete_approval_required'
  if (type === 'confirmation' || subtype === 'confirmation_required') return 'cloud_confirmation_required'
  if (type === 'authentication' || ['not_logged_in', 'token_expired', 'invalid_token', 'auth_required'].includes(subtype) || code === 99991668) return 'cloud_auth_required'
  if (type === 'authorization' || subtype === 'missing_scope' || [99991679, 131006, 1770032].includes(code)) return 'cloud_permission_denied'
  if (code === 131005) return 'cloud_wiki_not_found'
  if (code === 1770002 || code === 1770003) return 'cloud_doc_not_found'
  return fallback
}
function json(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw failure('cloud_invalid_response') }
}
export function normalizeLarkResult(stdout, stderr, exitCode) {
  if (exitCode !== 0) {
    let value
    // Shortcuts may print progress lines before their structured error on stderr.
    const errorText = Buffer.from(stderr).toString('utf8')
    const start = errorText.search(/^\s*\{/mu)
    try { if (start >= 0) value = JSON.parse(errorText.slice(start)) } catch { /* Never forward CLI diagnostics. */ }
    throw failure(errorCode(value, 'cloud_tool_failed'))
  }
  const value = json(stdout)
  requireValue(record(value) && value.ok === true && value.identity === 'user' && record(value.data),
    record(value) && value.ok === false ? errorCode(value) : 'cloud_invalid_response')
  return value.data
}

function execute(config, command, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(failure('cloud_timeout')); return }
    let child, problem, stdoutSize = 0, stderrSize = 0
    const stdout = [], stderr = []
    const stop = (code) => { problem ??= code; child?.kill('SIGKILL') }
    const abort = () => stop('cloud_timeout')
    const timer = setTimeout(abort, timeoutMs)
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
    try { child = spawn(config.command, command.argv, { shell: false, env: config.env, stdio: ['pipe', 'pipe', 'pipe'] }) }
    catch { cleanup(); reject(failure('cloud_connection_failed')); return }
    signal?.addEventListener('abort', abort, { once: true })
    child.on('error', () => { cleanup(); reject(failure('cloud_connection_failed')) })
    child.stdin.on('error', () => { /* Process close carries the bounded CLI error. */ })
    child.stdout.on('data', (chunk) => {
      stdoutSize += chunk.length
      if (stdoutSize > MAX_OUTPUT) stop('cloud_result_too_large'); else stdout.push(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderrSize += chunk.length
      if (stderrSize > MAX_STDERR) stop('cloud_result_too_large'); else stderr.push(chunk)
    })
    child.on('close', (code) => {
      cleanup()
      if (problem) { reject(failure(problem)); return }
      try { resolve(normalizeLarkResult(Buffer.concat(stdout), Buffer.concat(stderr), code)) }
      catch (error) { reject(error) }
    })
    child.stdin.end(command.stdin)
  })
}

/** An isolated DSH registry permits only the exact adapter-issued invocation at each step. */
export async function withLarkCli(transport, allowedTools, operation) {
  const config = validateTransport(transport)
  requireValue(typeof operation === 'function' && Array.isArray(allowedTools) && allowedTools.length > 0
    && allowedTools.every((name) => CLOUD_NOTE_TOOLS.includes(name)))
  const [{ Context }, { default: SystemPrompt }, { default: ToolRuntime }] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-system-prompt'), import('@deepseek-ai/dsh-tools'),
  ])
  const ctx = new Context(), allowed = new Set(allowedTools)
  let expected
  try {
    await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false }).await()
    await ctx.plugin(ToolRuntime, { mode: 'native' }).await()
    ctx.tools.guard((exec) => !expected || exec.name !== expected.name || exec.callId !== expected.callId
      || !isDeepStrictEqual(exec.arguments, expected.args) ? 'Cloud task capability denied' : undefined)
    for (const name of allowed) ctx.tools.register({
      name, description: 'Execute one validated cloud note operation through lark-cli.',
      parameters: { type: 'object', additionalProperties: true },
      output: { schema: { type: 'object', additionalProperties: true }, render: () => [] },
      execute: async (args, exec) => {
        try {
          const command = buildLarkCommand(name, args)
          await validateImage(command)
          return { ok: true, data: await execute(config, command, exec.signal, commandTimeout(name)) }
        }
        catch (error) { return { ok: false, code: /^cloud_[a-z_]+$/u.test(error?.code ?? '') ? error.code : 'cloud_tool_failed' } }
      },
    })
    return await operation(async (name, args) => {
      requireValue(!expected && allowed.has(name), 'cloud_capability_denied')
      buildLarkCommand(name, args)
      const snapshot = structuredClone(args), callId = randomUUID(), controller = new AbortController()
      expected = { name, callId, args: structuredClone(snapshot) }
      const timer = setTimeout(() => controller.abort(), commandTimeout(name) + 5000)
      try {
        const result = await ctx.tools.execute({ name, arguments: snapshot, callId, signal: controller.signal })
        if (result.isError) throw failure(controller.signal.aborted ? 'cloud_timeout' : 'cloud_tool_failed')
        if (result.value?.ok !== true) throw failure(result.value?.code ?? 'cloud_tool_failed')
        return result.value.data
      } finally { clearTimeout(timer); expected = undefined }
    })
  } finally { await ctx.fiber.dispose() }
}

// +node-delete can poll 30 times at two-second intervals before returning its task ID.
function commandTimeout(name) { return name === 'wiki.v2.spaceNode.delete' ? 90000 : 30000 }
