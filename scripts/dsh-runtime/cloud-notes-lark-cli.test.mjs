import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildLarkCommand, normalizeLarkResult, withLarkCli } from './cloud-notes-lark-cli.mjs'
import { runFeishu, CLOUD_NOTE_TOOLS } from './cloud-notes-feishu.mjs'

const writeParams = { document_revision_id: 7, client_token: 'a'.repeat(32) }
const textBlock = (content) => ({ block_type: 2, text: { elements: [{ text_run: { content } }] } })
const json = (value) => Buffer.from(JSON.stringify(value))
async function rejected(fn, code) { await assert.rejects(fn, (error) => error.code === code && error.message === code) }
async function fixture(run, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'sonatario-lark-test-'))
  const command = join(folder, 'lark-cli'), capture = join(folder, 'capture.json')
  await writeFile(command, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
process.stdin.setEncoding('utf8'); let stdin = ''; for await (const chunk of process.stdin) stdin += chunk;
writeFileSync(process.env.CAPTURE, JSON.stringify({argv:process.argv.slice(2),stdin,home:process.env.HOME,quiet:process.env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER}));
${options.script ?? 'process.stdout.write(JSON.stringify({ok:true,identity:"user",data:{open_id:"user_1",tenant_key:"tenant_1"}}));'}
`)
  await chmod(command, 0o700)
  try { await run({ transport: { type: 'lark-cli', command, env: { CAPTURE: capture, HOME: folder } }, capture, folder }) }
  finally { await rm(folder, { recursive: true, force: true }) }
}

test('space creation uses typed confirmed command and stdin; document creation keeps its normal flags', () => {
  const body = { name: '转录知识库', description: 'Sonatario cloud notes v1; operation=0123456789abcdef', open_sharing: 'closed' }
  const command = buildLarkCommand('wiki.v2.space.create', { useUAT: true, data: body })
  assert.deepEqual(command.argv, ['wiki', 'spaces', 'create', '--yes', '--data', '-', '--as', 'user', '--format', 'json'])
  assert.deepEqual(JSON.parse(command.stdin), body)
  const node = buildLarkCommand('wiki.v2.spaceNode.create', { useUAT: true, path: { space_id: 'space_1' }, data: { title: '标题', obj_type: 'docx', node_type: 'origin' } })
  assert.equal(node.argv.includes('--yes'), false)
})

test('deletes only the specified wiki node, always preserves its subtree, and polls with a fixed scenario', () => {
  const args = { useUAT: true, path: { space_id: 'space_1', node_token: 'node_1' } }
  assert.deepEqual(buildLarkCommand('wiki.v2.spaceNode.delete', args).argv,
    ['wiki', '+node-delete', '--space-id=space_1', '--node-token=node_1', '--obj-type', 'wiki', '--include-children=false', '--yes', '--as', 'user', '--format', 'json'])
  assert.deepEqual(buildLarkCommand('wiki.v2.task.getDeleteNode', { useUAT: true, path: { task_id: 'task-7' } }).argv,
    ['drive', '+task_result', '--scenario', 'wiki_delete_node', '--task-id=task-7', '--as', 'user', '--format', 'json'])
  for (const extra of [{ data: { include_children: true } }, { params: { include_children: true } }, { useUAT: false }]) {
    assert.throws(() => buildLarkCommand('wiki.v2.spaceNode.delete', { ...args, ...extra }), { code: 'cloud_invalid_request' })
  }
  for (const [provider, code] of [[131011, 'cloud_delete_approval_required'], [131006, 'cloud_permission_denied'],
    [1770032, 'cloud_permission_denied'], [1770002, 'cloud_doc_not_found'], [1770003, 'cloud_doc_not_found'], [131005, 'cloud_wiki_not_found']]) {
    const stderr = Buffer.from('CLI progress line\n' + JSON.stringify({ error: { type: 'api_error', code: provider } }, null, 2))
    assert.throws(() => normalizeLarkResult(Buffer.alloc(0), stderr, 1), { code })
  }
})

test('exact Docx HTTP verbs, revisions and idempotency tokens are preserved', () => {
  const examples = [
    ['docx.v1.document.get', { document_id: 'doc_1' }, {}, undefined, 'GET', '/open-apis/docx/v1/documents/doc_1'],
    ['docx.v1.documentBlock.list', { document_id: 'doc_1' }, { document_revision_id: 7, page_size: 50, page_token: 'p1' }, undefined, 'GET', '/open-apis/docx/v1/documents/doc_1/blocks'],
    ['docx.v1.documentBlockChildren.create', { document_id: 'doc_1', block_id: 'doc_1' }, writeParams, { index: 2, children: [textBlock('新增')] }, 'POST', '/open-apis/docx/v1/documents/doc_1/blocks/doc_1/children'],
    ['docx.v1.documentBlockChildren.batchDelete', { document_id: 'doc_1', block_id: 'doc_1' }, writeParams, { start_index: 2, end_index: 3 }, 'DELETE', '/open-apis/docx/v1/documents/doc_1/blocks/doc_1/children/batch_delete'],
    ['docx.v1.documentBlock.batchUpdate', { document_id: 'doc_1' }, writeParams, { requests: [{ block_id: 'b1', update_text_elements: { elements: [{ text_run: { content: '更新' } }] } }] }, 'PATCH', '/open-apis/docx/v1/documents/doc_1/blocks/batch_update'],
  ]
  for (const [name, path, params, data, method, url] of examples) {
    const command = buildLarkCommand(name, { useUAT: true, path, params, ...(data ? { data } : {}) })
    assert.deepEqual(command.argv.slice(0, 3), ['api', method, url])
    if (Object.keys(params).length) assert.deepEqual(JSON.parse(command.argv[command.argv.indexOf('--params') + 1]), params)
    if (data) assert.deepEqual(JSON.parse(command.stdin), data)
  }
})

test('rejects arbitrary endpoint, bot identity, path traversal, extra writes and unbounded payloads', () => {
  const invalid = [
    ['other.api.delete', { useUAT: true }],
    ['authen.v1.userInfo.get', { useUAT: false }],
    ['authen.v1.userInfo.get', { useUAT: true, data: {} }],
    ['docx.v1.document.get', { useUAT: true, path: { document_id: '../messages' } }],
    ['docx.v1.document.get', { useUAT: true, path: { document_id: 'doc_1' }, params: { endpoint: 'https://example.test' } }],
    ['docx.v1.documentBlockChildren.create', { useUAT: true, path: { document_id: 'doc_1', block_id: 'other' }, params: writeParams, data: { index: 0, children: [textBlock('text')] } }],
    ['docx.v1.documentBlock.batchUpdate', { useUAT: true, path: { document_id: 'doc_1' }, params: writeParams, data: { requests: [{ block_id: 'b1', delete: true }] } }],
    ['wiki.v2.space.create', { useUAT: true, data: { name: 'x'.repeat(5 * 1024 * 1024), description: 'marker', open_sharing: 'closed' } }],
  ]
  for (const [name, args] of invalid) assert.throws(() => buildLarkCommand(name, args), (error) => /^cloud_/u.test(error.code))
})

test('CLI envelopes require user identity and never expose diagnostic strings', () => {
  assert.deepEqual(normalizeLarkResult(json({ ok: true, identity: 'user', data: { result: 1 } }), Buffer.alloc(0), 0), { result: 1 })
  for (const value of [{ code: 0, data: {} }, { ok: true, identity: 'bot', data: {} }, { ok: true, identity: 'user', data: 'text' }])
    assert.throws(() => normalizeLarkResult(json(value), Buffer.alloc(0), 0), { code: 'cloud_invalid_response' })
  const cases = [
    [{ type: 'authentication', message: 'SECRET' }, 'cloud_auth_required'],
    [{ type: 'authorization', subtype: 'missing_scope', hint: 'SECRET' }, 'cloud_permission_denied'],
    [{ type: 'confirmation', subtype: 'confirmation_required' }, 'cloud_confirmation_required'],
    [{ code: 'SECRET', message: 'SECRET' }, 'cloud_tool_failed'],
  ]
  for (const [error, code] of cases)
    assert.throws(() => normalizeLarkResult(Buffer.alloc(0), json({ ok: false, error }), 1), { code, message: code })
})

test('DSH executes identity capability through the native command with controlled environment', async () => {
  await fixture(async ({ transport, capture, folder }) => {
    const result = await withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => runFeishu({ op: 'check' }, call))
    assert.deepEqual(result, { accountId: 'user_1', tenantId: 'tenant_1' })
    const observed = JSON.parse(await readFile(capture, 'utf8'))
    assert.deepEqual(observed.argv, ['api', 'GET', '/open-apis/authen/v1/user_info', '--as', 'user', '--format', 'json'])
    assert.equal(observed.home, folder); assert.equal(observed.quiet, '1')
    await rejected(() => withLarkCli(transport, ['authen.v1.userInfo.get'], (call) => call('wiki.v2.space.get', { useUAT: true, path: { space_id: 'space_1' } })), 'cloud_capability_denied')
  })
})

test('DSH sends long document content only through stdin', async () => {
  await fixture(async ({ transport, capture }) => {
    const content = '转录'.repeat(1000)
    const data = { index: 1, children: Array.from({ length: 50 }, () => textBlock(content)) }
    await withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => call('docx.v1.documentBlockChildren.create', {
      useUAT: true, path: { document_id: 'doc_1', block_id: 'doc_1' }, params: writeParams, data,
    }))
    const observed = JSON.parse(await readFile(capture, 'utf8'))
    assert.ok(observed.argv.join(' ').length < 500)
    assert.ok(!observed.argv.join(' ').includes('转录'))
    assert.ok(observed.stdin === JSON.stringify(data), 'stdin must retain all Unicode codepoints')
  })
})

test('DSH normalizes process failures and bounded stderr without leaking output', async () => {
  await fixture(async ({ transport }) => {
    await rejected(() => withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => runFeishu({ op: 'check' }, call)), 'cloud_auth_required')
  }, { script: 'process.stderr.write(JSON.stringify({ok:false,error:{type:"authentication",message:"synthetic-secret"}})); process.exitCode=1;' })
  await fixture(async ({ transport }) => {
    await rejected(() => withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => runFeishu({ op: 'check' }, call)), 'cloud_result_too_large')
  }, { script: 'process.stderr.write("synthetic-secret".repeat(10000));' })
})

test('rejects shell transports and runtime injection environment variables', async () => {
  for (const transport of [
    { type: 'stdio', command: '/a/lark-cli' },
    { type: 'lark-cli', command: 'lark-cli' },
    { type: 'lark-cli', command: '/bin/sh' },
    { type: 'lark-cli', command: '/a/lark-cli', env: { NODE_OPTIONS: '--require malicious' } },
  ]) await rejected(() => withLarkCli(transport, CLOUD_NOTE_TOOLS, () => {}), 'cloud_invalid_transport')
})

test('image capability uses the official media upload shortcut with a fixed relative JPEG path', () => {
  const command = buildLarkCommand('docx.v1.media.upload', { useUAT: true,
    path: { document_id: 'doc_1', block_id: 'block_1' }, data: { file: 'cloud-image-0000.jpg', sourceHash: 'a'.repeat(64) } })
  assert.deepEqual(command.argv, ['docs', '+media-upload', '--file', './cloud-image-0000.jpg', '--parent-type', 'docx_image',
    '--parent-node', 'block_1', '--doc-id', 'doc_1', '--as', 'user', '--format', 'json'])
  assert.equal(command.stdin, '')
  for (const file of ['../secrets.jpg', '/tmp/image.jpg', 'https://example.com/image.jpg', 'cloud-image-0000.jpg/../x'])
    assert.throws(() => buildLarkCommand('docx.v1.media.upload', { useUAT: true,
      path: { document_id: 'doc_1', block_id: 'block_1' }, data: { file, sourceHash: 'a'.repeat(64) } }), { code: 'cloud_invalid_request' })
  const bind = buildLarkCommand('docx.v1.documentBlock.batchUpdate', { useUAT: true,
    path: { document_id: 'doc_1' }, params: writeParams, data: { requests: [{ block_id: 'block_1', replace_image: { token: 'image_token' } }] } })
  assert.deepEqual(JSON.parse(bind.stdin).requests[0].replace_image, { token: 'image_token' })
})

test('DSH uploads only staged JPEG bytes matching their hash and rejects symlinks or changed bytes', async () => {
  await fixture(async ({ transport, capture, folder }) => {
    const previous = process.cwd(), file = 'cloud-image-0000.jpg', bytes = Buffer.from([255, 216, 255, 224, 0, 1])
    const args = { useUAT: true, path: { document_id: 'doc_1', block_id: 'block_1' },
      data: { file, sourceHash: createHash('sha256').update(bytes).digest('hex') } }
    try {
      process.chdir(folder)
      await writeFile(file, bytes)
      await withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => call('docx.v1.media.upload', args))
      assert.equal(JSON.parse(await readFile(capture, 'utf8')).argv[1], '+media-upload')
      await writeFile(file, Buffer.from([255, 216, 255, 224, 0, 2]))
      await rejected(() => withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => call('docx.v1.media.upload', args)), 'cloud_invalid_request')
      await rm(file); await writeFile('elsewhere.jpg', bytes); await symlink('elsewhere.jpg', file)
      await rejected(() => withLarkCli(transport, CLOUD_NOTE_TOOLS, (call) => call('docx.v1.media.upload', args)), 'cloud_invalid_request')
    } finally { process.chdir(previous) }
  })
})
