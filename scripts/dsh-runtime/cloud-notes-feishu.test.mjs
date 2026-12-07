import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runFeishu, CLOUD_NOTE_TOOLS, cloudNoteHash } from './cloud-notes-feishu.mjs'

const operationId = 'op_0123456789abcdef'
const target = { spaceId: 'space_1', nodeToken: 'node_1', docToken: 'doc_1', operationId,
  expectedAccountId: 'user_1', expectedTenantId: 'tenant_1' }
const deleteReceipt = { space_id: target.spaceId, node_token: target.nodeToken, obj_type: 'wiki',
  include_children: false, ready: true, failed: false, status: 'success' }
function remoteError(code) { throw Object.assign(new Error(code), { code }) }
function deletion(overrides = {}, request = {}) {
  const base = fixture(), calls = []
  const endpoints = {
    'wiki.v2.spaceNode.delete': () => deleteReceipt,
    'docx.v1.document.get': () => remoteError('cloud_doc_not_found'),
    ...overrides,
  }
  const result = runFeishu({ ...target, op: 'deleteDoc', ...request }, (name, args) => {
    calls.push(name)
    return name in endpoints ? endpoints[name](args) : base.call(name, args)
  })
  return { calls, result }
}
test('removes only the bound original node and confirms that its backing Docx was removed', async () => {
  const { calls, result } = deletion({ 'wiki.v2.spaceNode.delete': (args) => {
    assert.deepEqual(args, { useUAT: true, path: { space_id: target.spaceId, node_token: target.nodeToken } })
    return deleteReceipt
  } })
  assert.deepEqual(await result, { deleted: true })
  assert.deepEqual(calls, ['authen.v1.userInfo.get', 'wiki.v2.space.get', 'wiki.v2.space.getNode',
    'wiki.v2.spaceNode.delete', 'docx.v1.document.get'])
  for (const node of [{ obj_token: 'unrelated' }, { node_type: 'shortcut' }, { space_id: 'foreign' }]) {
    const rejected = deletion({ 'wiki.v2.space.getNode': () => ({ node: { space_id: target.spaceId,
      node_token: target.nodeToken, obj_token: target.docToken, node_type: 'origin', obj_type: 'docx', ...node } }) })
    await assert.rejects(rejected.result, { code: 'target_mismatch' })
    assert.ok(!rejected.calls.includes('wiki.v2.spaceNode.delete'))
  }
  const other = deletion({}, { expectedAccountId: 'other' })
  await assert.rejects(other.result, { code: 'identity_changed' })
  assert.deepEqual(other.calls, ['authen.v1.userInfo.get'])
})
test('recovers lost deletion replies only when both remote identities are gone', async () => {
  const missing = { 'wiki.v2.space.getNode': () => remoteError('cloud_wiki_not_found') }
  const recovered = deletion(missing)
  assert.deepEqual(await recovered.result, { deleted: true })
  assert.ok(!recovered.calls.includes('wiki.v2.spaceNode.delete'))
  const stillReadable = () => ({ document: { document_id: target.docToken, title: 'Moved document', revision_id: 1 } })
  await assert.rejects(deletion({ ...missing, 'docx.v1.document.get': stillReadable }).result, { code: 'result_uncertain' })
  await assert.rejects(deletion({ 'docx.v1.document.get': stillReadable }).result, { code: 'result_uncertain' })
  await assert.rejects(deletion({ ...missing, 'docx.v1.document.get': () => remoteError('cloud_permission_denied') }).result,
    { code: 'cloud_permission_denied' })
  const gated = deletion({ 'wiki.v2.space.getNode': () => remoteError('cloud_permission_denied') })
  await assert.rejects(gated.result, { code: 'cloud_permission_denied' })
  assert.ok(!gated.calls.includes('wiki.v2.spaceNode.delete'))
})
test('resumes a verified delete task without submitting a second deletion', async () => {
  const pending = { ...deleteReceipt, task_id: 'task-7', ready: false, status: 'processing' }
  assert.deepEqual(await deletion({ 'wiki.v2.spaceNode.delete': () => pending }).result, { deleted: false, taskId: 'task-7' })
  const reply = { scenario: 'wiki_delete_node', task_id: 'task-7', ready: true, failed: false, status: 'success' }
  const poll = (receipt) => deletion({ 'wiki.v2.task.getDeleteNode': () => receipt }, { taskId: 'task-7' })
  const resumed = poll(reply)
  assert.deepEqual(await resumed.result, { deleted: true })
  assert.deepEqual(resumed.calls, ['authen.v1.userInfo.get', 'wiki.v2.task.getDeleteNode', 'docx.v1.document.get'])
  await assert.rejects(poll({ ...reply, task_id: 'other' }).result, { code: 'result_uncertain' })
  await assert.rejects(poll({ ...reply, failed: true, ready: false, status: 'failure' }).result, { code: 'cloud_delete_failed' })
  await assert.rejects(deletion({ 'wiki.v2.spaceNode.delete': () => ({ ...deleteReceipt, include_children: true }) }).result, { code: 'result_uncertain' })
  await assert.rejects(deletion({ 'wiki.v2.spaceNode.delete': () => remoteError('cloud_delete_approval_required') }).result, { code: 'cloud_delete_approval_required' })
})
function block(content, block_type = 2, block_id) {
  return { block_type, block_id, parent_id: 'doc_1', [block_type === 4 ? 'heading2' : 'text']: { elements: [{ text_run: { content } }] } }
}
function fixture() {
  const state = { title: `Sonatario ${operationId}`, revision: 1, children: [], calls: [], patchCount: 0,
    space: { space_id: 'space_1', name: 'Sonatario', visibility: 'private', open_sharing: 'closed', description: `Sonatario cloud notes v1; operation=${operationId}` } }
  const node = () => ({ space_id: 'space_1', node_token: 'node_1', obj_token: 'doc_1', obj_type: 'docx', node_type: 'origin', title: state.title, parent_node_token: '' })
  const call = async (name, args) => {
    state.calls.push({ name, args }); assert.equal(args.useUAT, true)
    switch (name) {
      case 'authen.v1.userInfo.get': return { open_id: 'user_1', tenant_key: 'tenant_1' }
      case 'wiki.v2.space.create': return { space: state.space }
      case 'wiki.v2.space.get': return { space: state.space }
      case 'wiki.v2.space.list': return { items: [state.space], has_more: false }
      case 'wiki.v2.space.getNode': return { node: node() }
      case 'wiki.v2.spaceNode.create': return { node: node() }
      case 'wiki.v2.spaceNode.list': return { items: [node()], has_more: false }
      case 'docx.v1.document.get': return { document: { document_id: 'doc_1', title: state.title, revision_id: state.revision } }
      case 'docx.v1.documentBlock.list': {
        const all = [{ block_type: 1, block_id: 'doc_1', children: state.children.map((b) => b.block_id), page: { elements: [{ text_run: { content: state.title } }] } }, ...state.children]
        const start = args.params.page_token ? Number(args.params.page_token) : 0
        const end = Math.min(start + args.params.page_size, all.length)
        return { items: structuredClone(all.slice(start, end)), has_more: end < all.length, ...(end < all.length ? { page_token: String(end) } : {}) }
      }
      case 'docx.v1.documentBlockChildren.create': {
        const newBlocks = args.data.children.map((b, index) => ({ ...structuredClone(b), block_id: `block_${state.revision}_${index}`, parent_id: 'doc_1' }))
        state.children.splice(args.data.index, 0, ...newBlocks)
        state.revision++
        return { children: [], document_revision_id: state.revision }
      }
      case 'docx.v1.documentBlockChildren.batchDelete': {
        state.children.splice(args.data.start_index, args.data.end_index - args.data.start_index)
        state.revision++
        return { document_revision_id: state.revision }
      }
      case 'docx.v1.documentBlock.batchUpdate': {
        state.patchCount++
        for (const change of args.data.requests) {
          if (change.block_id === 'doc_1') state.title = change.update_text_elements.elements.map((e) => e.text_run.content).join('')
          else {
            const b = state.children.find((item) => item.block_id === change.block_id)
            assert.ok(b)
            if (change.replace_image) b.image = { token: change.replace_image.token, width: 1280, height: 720, align: 2 }
            else b.text.elements = structuredClone(change.update_text_elements.elements)
          }
        }
        state.revision++
        return { document_revision_id: state.revision }
      }
      case 'docx.v1.media.upload': return { file_token: `image_${args.path.block_id}`, size: 10 }
      default: assert.fail(name)
    }
  }
  return { state, call }
}
async function seed(f, body = '第一段\n\n第二段 😀', original = '原文\n第二行') {
  return runFeishu({ ...target, op: 'seed', title: '转录标题', body, original }, f.call)
}
async function errorCode(promise, code) { await assert.rejects(promise, (e) => e.code === code) }

test('all official selectors include identity, recovery, bounded read/write capabilities', () => {
  assert.ok(CLOUD_NOTE_TOOLS.includes('authen.v1.userInfo.get'))
  assert.ok(CLOUD_NOTE_TOOLS.includes('wiki.v2.space.create'))
  assert.equal(CLOUD_NOTE_TOOLS.length, new Set(CLOUD_NOTE_TOOLS).size)
})
test('identity mismatch stops before any remote write', async () => {
  const f = fixture()
  await errorCode(runFeishu({ ...target, expectedAccountId: 'other', op: 'init', name: 'Sonatario' }, f.call), 'identity_changed')
  assert.deepEqual(f.state.calls.map((c) => c.name), ['authen.v1.userInfo.get'])
})
test('creates and recovers private space with exact operation marker', async () => {
  const f = fixture()
  for (const op of ['init', 'recoverSpace']) assert.deepEqual(await runFeishu({ ...target, op, name: 'Sonatario' }, f.call), { spaceId: 'space_1', name: 'Sonatario', visibility: 'private' })
  f.state.space.visibility = 'public'
  await errorCode(runFeishu({ ...target, op: 'create' }, f.call), 'space_not_private')
})
test('recovers temporary document by full operation ID without creating again', async () => {
  const f = fixture()
  assert.deepEqual(await runFeishu({ ...target, op: 'recoverDoc' }, f.call), { spaceId: 'space_1', nodeToken: 'node_1', docToken: 'doc_1' })
  assert.equal(f.state.calls.filter((c) => c.name === 'wiki.v2.spaceNode.create').length, 0)
})
test('binds a new node using its verified metadata when the create response has a blank title', async () => {
  const f = fixture()
  const call = async (name, args) => {
    const result = await f.call(name, args)
    if (name === 'wiki.v2.spaceNode.create') result.node.title = ''
    return result
  }
  assert.deepEqual(await runFeishu({ ...target, op: 'create' }, call), { spaceId: 'space_1', nodeToken: 'node_1', docToken: 'doc_1' })
  assert.ok(f.state.calls.some((entry) => entry.name === 'wiki.v2.space.getNode' && entry.args.params.token === 'node_1'))
})
test('seeds the existing blank document when Feishu omits its root children field', async () => {
  const f = fixture()
  const call = async (name, args) => {
    const result = await f.call(name, args)
    if (name === 'docx.v1.documentBlock.list' && result.items.length === 1 && f.state.revision === 1) {
      delete result.items[0].children
    }
    return result
  }
  const result = await seed({ call })
  assert.equal(result.body, '第一段\n\n第二段 😀')
  assert.equal(result.original, '原文\n第二行')
  assert.equal(result.title, '转录标题')
  assert.equal(f.state.calls.filter((entry) => entry.name === 'wiki.v2.spaceNode.create').length, 0)
})
test('rejects an omitted root children field when the response contains other blocks', async () => {
  const f = fixture()
  f.state.children.push(block('已有内容', 2, 'existing'))
  const call = async (name, args) => {
    const result = await f.call(name, args)
    if (name === 'docx.v1.documentBlock.list') delete result.items[0].children
    return result
  }
  await errorCode(seed({ call }), 'unsupported_structure')
  assert.ok(!f.state.calls.some((entry) => entry.name === 'docx.v1.documentBlockChildren.create'))
})
test('seeds long Unicode and empty paragraphs through batches, verifies, then restores title', async () => {
  const f = fixture(), body = Array.from({ length: 120 }, (_, i) => `${i} 中文😀 ${'a'.repeat(80)}`).join('\n') + '\n\n'
  const result = await seed(f, body)
  assert.equal(result.body, body)
  assert.equal(result.title, '转录标题')
  assert.equal(result.hash, cloudNoteHash('转录标题', body, '原文\n第二行'))
  assert.equal(f.state.calls.filter((c) => c.name === 'docx.v1.documentBlockChildren.create').length, 3)
  const before = f.state.calls.length
  assert.equal((await seed(f, body)).hash, result.hash)
  assert.equal(f.state.calls.slice(before).filter((c) => c.name.includes('create') || c.name.includes('Update')).length, 0)
})
test('resumes an interrupted seed from matching prefix without duplicates', async () => {
  const f = fixture()
  f.state.children = [block('笔记正文', 4, 'h1'), block('第一段', 2, 'first')]
  const result = await seed(f)
  assert.equal(result.body, '第一段\n\n第二段 😀')
  assert.equal(f.state.children.filter((b) => b.block_id === 'first').length, 1)
  assert.equal(f.state.calls.find((c) => c.name === 'docx.v1.documentBlockChildren.create').args.data.index, 2)
})
test('mapping mismatch, repeated cursor and read-time revision changes fail closed', async () => {
  for (const mode of ['mapping', 'pagination', 'revision']) {
    const f = fixture(); await seed(f)
    let gets = 0
    const call = async (name, args) => {
      const data = await f.call(name, args)
      if (mode === 'mapping' && name === 'wiki.v2.space.getNode') data.node.obj_token = 'wrong'
      if (mode === 'pagination' && name === 'docx.v1.documentBlock.list') return { items: [], has_more: true, page_token: 'same' }
      if (mode === 'revision' && name === 'docx.v1.document.get' && ++gets === 2) data.document.revision_id++
      return data
    }
    await errorCode(runFeishu({ ...target, op: 'read' }, call), { mapping: 'target_mismatch', pagination: 'incomplete_pagination', revision: 'remote_changed' }[mode])
  }
})
test('foreign formatting and removed headings are never flattened', async () => {
  const f = fixture(); await seed(f)
  f.state.children[1].text.elements[0].text_run.text_element_style = { bold: true }
  await errorCode(runFeishu({ ...target, op: 'read' }, f.call), 'unsupported_format')
  delete f.state.children[1].text.elements[0].text_run.text_element_style
  f.state.children[0].heading2.elements[0].text_run.content = '改名'
  await errorCode(runFeishu({ ...target, op: 'read' }, f.call), 'unsupported_structure')
})
test('approved bounded update preserves source, guards expected revision and hash', async () => {
  const f = fixture(), old = await seed(f)
  const request = { ...target, op: 'write', title: old.title, body: '修改首段\n\n第二段 😀', original: old.original, expectedHash: old.hash, expectedRevision: old.revision, layout: old.layout }
  const updated = await runFeishu(request, f.call)
  assert.equal(updated.body, request.body); assert.equal(updated.original, old.original)
  await errorCode(runFeishu(request, f.call), 'remote_changed')
  assert.equal(f.state.patchCount, 2) // initial title, then one approved body patch
})
test('unknown structural changes, source edits and missing approval snapshot cannot write', async () => {
  const f = fixture(), old = await seed(f)
  const request = { ...target, op: 'write', title: old.title, body: old.body, original: old.original, expectedHash: old.hash, expectedRevision: old.revision }
  await errorCode(runFeishu({ ...request, original: 'changed' }, f.call), 'original_changed')
  await errorCode(runFeishu({ ...request, expectedHash: undefined }, f.call), 'missing_precondition')
  assert.equal(f.state.patchCount, 1)
})
test('seed rejects oversize single lines before remote write', async () => {
  const f = fixture()
  await errorCode(seed(f, 'x'.repeat(100001)), 'content_limit')
  assert.equal(f.state.calls.length, 1)
})

test('every provider capability maps to a bounded official CLI command', async () => {
  const { buildLarkCommand } = await import('./cloud-notes-lark-cli.mjs')
  const f = fixture()
  const call = async (name, args) => {
    const command = buildLarkCommand(name, args)
    assert.deepEqual(command.argv.slice(-4), ['--as', 'user', '--format', 'json'])
    return f.call(name, args)
  }
  for (const op of ['check', 'init', 'recoverSpace', 'create', 'recoverDoc']) await runFeishu({ ...target, op, name: 'Sonatario' }, call)
  const seeded = await runFeishu({ ...target, op: 'seed', title: '标题', body: '段一\n\n段三', original: '原文' }, call)
  let current = seeded
  for (const body of ['修改\n\n段三', '修改\n新增\n\n段三', '修改\n段三']) {
    current = await runFeishu({ ...target, op: 'write', title: '新标题', body, original: seeded.original, expectedHash: current.hash, expectedRevision: current.revision }, call)
  }
  await runFeishu({ ...target, op: 'read' }, call)
})


test('approved insertion and deletion preserve untouched source and stable section IDs', async () => {
  const f = fixture(); let old = await seed(f, 'one\ntwo\nthree')
  for (const body of ['one\nTWO\nadded\nthree', 'one\nthree', '', 'first\n\nlast']) {
    const result = await runFeishu({ ...target, op: 'write', title: old.title, body, original: old.original,
      expectedHash: old.hash, expectedRevision: old.revision, layout: old.layout }, f.call)
    assert.equal(result.body, body); assert.equal(result.original, old.original); assert.deepEqual(result.layout, old.layout)
    old = result
  }
})
test('interrupted structural update requires refreshed approval instead of repeating old patch', async () => {
  const f = fixture(), old = await seed(f, 'one\ntwo')
  const request = { ...target, op: 'write', title: old.title, body: 'ONE\ntwo\nnew', original: old.original,
    expectedHash: old.hash, expectedRevision: old.revision }
  let changed = false
  const call = async (name, args) => {
    const result = await f.call(name, args)
    if (name === 'docx.v1.documentBlock.batchUpdate') changed = true
    else if (changed && name === 'wiki.v2.space.getNode') throw Object.assign(new Error('network'), { code: 'network' })
    return result
  }
  await errorCode(runFeishu(request, call), 'network')
  const count = f.state.patchCount
  await errorCode(runFeishu(request, f.call), 'remote_changed')
  assert.equal(f.state.patchCount, count)
  const remote = await runFeishu({ ...target, op: 'read' }, f.call)
  assert.equal(remote.body, 'ONE\ntwo')
  const result = await runFeishu({ ...request, expectedHash: remote.hash, expectedRevision: remote.revision }, f.call)
  assert.equal(result.body, request.body)
})


test('eight thousand Chinese characters in one paragraph retain exact body and source', async () => {
  const f = fixture(), body = '长转录内容'.repeat(1600) + '😀', original = '原始语音'.repeat(2000)
  const result = await seed(f, body, original)
  assert.equal(result.body, body); assert.equal(result.original, original)
  const bodyBlock = f.state.children[1]
  assert.equal(bodyBlock.text.elements.length, 5)
  assert.ok(bodyBlock.text.elements.every((element) => [...element.text_run.content].length <= 2000))
  const changed = '修改' + body.slice(2)
  const written = await runFeishu({ ...target, op: 'write', title: result.title, body: changed, original,
    expectedHash: result.hash, expectedRevision: result.revision }, f.call)
  assert.equal(written.body, changed); assert.equal(written.original, original)
})

test('native images seed in the same document, retain exact body, and preserve remote image formatting on text edits', async () => {
  const f = fixture(), illustrations = [{ afterLine: 0, image: 'cloud-image-0000.jpg', sourceHash: 'a'.repeat(64) }]
  const first = await runFeishu({ ...target, op: 'seed', title: '图文', body: '00:00 截图\n阅读内容', original: '', illustrations }, f.call)
  assert.equal(first.images.length, 1); assert.equal(first.images[0].sourceHash, illustrations[0].sourceHash)
  assert.equal(first.original, ''); assert.equal(first.body, '00:00 截图\n阅读内容')
  assert.equal(f.state.children[2].block_type, 27)
  const read = await runFeishu({ ...target, op: 'read', knownImages: first.images }, f.call)
  assert.deepEqual(read.images, first.images)
  const changed = await runFeishu({ ...target, op: 'write', title: '图文修正', body: '00:00 截图\n修正内容', original: '',
    expectedRevision: read.revision, expectedHash: read.hash, expectedImageHash: read.imageHash, knownImages: read.images }, f.call)
  assert.equal(changed.imageHash, read.imageHash)
  assert.equal(changed.body, '00:00 截图\n修正内容')
  await errorCode(runFeishu({ ...target, op: 'write', title: changed.title, body: '增加\n00:00 截图\n修正内容', original: '',
    expectedRevision: changed.revision, expectedHash: changed.hash, expectedImageHash: changed.imageHash, knownImages: changed.images }, f.call), 'structural_update_required')
})

test('remote image replacements or absent image guards cannot be overwritten', async () => {
  const f = fixture(), first = await runFeishu({ ...target, op: 'seed', title: '图文', body: '截图', original: '',
    illustrations: [{ afterLine: 0, image: 'cloud-image-0000.jpg', sourceHash: 'a'.repeat(64) }] }, f.call)
  const request = { ...target, op: 'write', title: first.title, body: '修改', original: '', expectedRevision: first.revision, expectedHash: first.hash }
  await errorCode(runFeishu(request, f.call), 'remote_changed')
  f.state.children[2].image.token = 'remote_replacement'
  await errorCode(runFeishu({ ...request, expectedImageHash: first.imageHash }, f.call), 'remote_changed')
})

test('image receipts recover a committed bind after process interruption without uploading twice', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sonatario-image-receipt-'))
  const previous = process.env.CLOUD_NOTES_IMAGE_RECEIPTS
  process.env.CLOUD_NOTES_IMAGE_RECEIPTS = join(folder, 'receipt.json')
  try {
    const f = fixture(), request = { ...target, op: 'seed', title: '图文', body: '截图', original: '',
      illustrations: [{ afterLine: 0, image: 'cloud-image-0000.jpg', sourceHash: 'a'.repeat(64) }] }
    const call = async (name, args) => {
      const result = await f.call(name, args)
      if (args.data?.requests?.some((change) => change.replace_image)) throw Object.assign(new Error('interrupted'), { code: 'interrupted' })
      return result
    }
    const firstProgress = [], resumedProgress = []
    await errorCode(runFeishu(request, call, (event) => firstProgress.push(event)), 'interrupted')
    assert.deepEqual(firstProgress, [{ phase: 'compare' }, { phase: 'write' }, { phase: 'images', completedImages: 0, totalImages: 1 }])
    const result = await runFeishu(request, f.call, (event) => resumedProgress.push(event))
    assert.deepEqual(resumedProgress, [{ phase: 'compare' }, { phase: 'images', completedImages: 1, totalImages: 1 }, { phase: 'verify' }])
    assert.equal(result.images[0].sourceHash, 'a'.repeat(64))
    assert.equal(f.state.calls.filter((item) => item.name === 'docx.v1.media.upload').length, 1)
    assert.equal(f.state.children.filter((item) => item.block_type === 27).length, 1)
  } finally {
    if (previous === undefined) delete process.env.CLOUD_NOTES_IMAGE_RECEIPTS
    else process.env.CLOUD_NOTES_IMAGE_RECEIPTS = previous
    await rm(folder, { recursive: true, force: true })
  }
})

test('publishes only read-back image counts and never reports a final verification on read-only checks', async () => {
  const f = fixture(), progress = []
  await runFeishu({ ...target, op: 'seed', title: 'illustrations', body: 'one\ntwo', original: '', illustrations: [
    { afterLine: 0, image: 'cloud-image-0000.jpg', sourceHash: 'a'.repeat(64) },
    { afterLine: 1, image: 'cloud-image-0001.jpg', sourceHash: 'b'.repeat(64) },
  ] }, f.call, (event) => progress.push(event))
  assert.deepEqual(progress, [
    { phase: 'compare' }, { phase: 'write' },
    ...[0, 1, 2].map((completedImages) => ({ phase: 'images', completedImages, totalImages: 2 })),
    { phase: 'verify' },
  ])
  const readProgress = []
  await runFeishu({ ...target, op: 'read' }, f.call, (event) => readProgress.push(event))
  assert.deepEqual(readProgress, [{ phase: 'compare' }])
})

test('approved large reading draft upgrades use bounded patch/insert/delete batches', async () => {
  const f = fixture(), first = await seed(f, 'old line')
  const body = Array.from({ length: 630 }, (_, index) => `段落 ${index}`).join('\n')
  const large = await runFeishu({ ...target, op: 'write', title: first.title, body, original: first.original,
    expectedRevision: first.revision, expectedHash: first.hash }, f.call)
  assert.equal(large.body, body)
  const small = await runFeishu({ ...target, op: 'write', title: large.title, body: '合并后', original: first.original,
    expectedRevision: large.revision, expectedHash: large.hash }, f.call)
  assert.equal(small.body, '合并后'); assert.equal(small.original, first.original)
  assert.ok(f.state.calls.filter((item) => item.name === 'docx.v1.documentBlockChildren.batchDelete').length >= 4)
})

test('approved plain document can gain native images after upgrading its reading body', async () => {
  const f = fixture(), first = await seed(f, '原稿')
  const result = await runFeishu({ ...target, op: 'write', title: first.title, body: '00:00\n阅读稿', original: first.original,
    expectedRevision: first.revision, expectedHash: first.hash,
    illustrations: [{ afterLine: 0, image: 'cloud-image-0000.jpg', sourceHash: 'b'.repeat(64) }] }, f.call)
  assert.equal(result.body, '00:00\n阅读稿'); assert.equal(result.images[0].afterLine, 0)
  assert.equal(result.images[0].sourceHash, 'b'.repeat(64)); assert.equal(result.original, first.original)
})

test('legacy upgrade resumes pending image binding and rejects intervening remote text changes', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sonatario-upgrade-receipt-'))
  const previous = process.env.CLOUD_NOTES_IMAGE_RECEIPTS
  process.env.CLOUD_NOTES_IMAGE_RECEIPTS = join(folder, 'receipt.json')
  try {
    const f = fixture(), first = await seed(f, '旧原稿')
    const request = { ...target, op: 'write', title: first.title, body: '时间\n阅读稿', original: first.original,
      expectedRevision: first.revision, expectedHash: first.hash,
      illustrations: [{ afterLine: 0, image: 'cloud-image-0000.jpg', sourceHash: 'c'.repeat(64) }] }
    let interrupted = false
    const call = async (name, args) => {
      if (name === 'docx.v1.media.upload' && !interrupted) { interrupted = true; throw Object.assign(new Error('interrupted'), { code: 'interrupted' }) }
      return f.call(name, args)
    }
    await errorCode(runFeishu(request, call), 'interrupted')
    await errorCode(runFeishu({ ...target, op: 'read' }, f.call), 'result_uncertain')
    f.state.children[1].text.elements[0].text_run.content = '远端修改'
    await errorCode(runFeishu(request, f.call), 'remote_changed')
    assert.equal(f.state.calls.filter((item) => item.name === 'docx.v1.media.upload').length, 0)
    f.state.children[1].text.elements[0].text_run.content = '时间'
    const completed = await runFeishu(request, f.call)
    assert.equal(completed.images.length, 1); assert.equal(completed.body, request.body)
    assert.equal(f.state.children.filter((item) => item.block_type === 27).length, 1)
  } finally {
    if (previous === undefined) delete process.env.CLOUD_NOTES_IMAGE_RECEIPTS
    else process.env.CLOUD_NOTES_IMAGE_RECEIPTS = previous
    await rm(folder, { recursive: true, force: true })
  }
})
