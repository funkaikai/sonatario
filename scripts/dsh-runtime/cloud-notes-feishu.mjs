import { createHash } from 'node:crypto'
import { readFile, writeFile, rename } from 'node:fs/promises'

// Provider capability selectors mapped to fixed official lark-cli commands by the DSH runtime.
export const CLOUD_NOTE_TOOLS = Object.freeze([
  'authen.v1.userInfo.get', 'wiki.v2.space.create', 'wiki.v2.space.list', 'wiki.v2.space.get',
  'wiki.v2.space.getNode', 'wiki.v2.spaceNode.create', 'wiki.v2.spaceNode.list',
  'wiki.v2.spaceNode.delete', 'wiki.v2.task.getDeleteNode',
  'docx.v1.document.get', 'docx.v1.documentBlock.list',
  'docx.v1.documentBlockChildren.create', 'docx.v1.documentBlockChildren.batchDelete', 'docx.v1.documentBlock.batchUpdate',
  'docx.v1.media.upload',
])
export const FEISHU_LIMITS = Object.freeze({ textBytes: 2 * 1024 * 1024, lineUtf16Units: 100000, elementCharacters: 2000, blocks: 10000, pages: 200, batch: 50 })
const BODY_HEADING = '笔记正文'
const ORIGINAL_HEADING = '原始转录'
const MAX_TITLE = 200

function fail(code) { const error = new Error(code); error.code = code; throw error }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function id(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/u.test(value)) fail('invalid_identifier'); return value }
function operationId(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/u.test(value)) fail('invalid_operation'); return value }
function title(value) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > MAX_TITLE || /[\u0000-\u001f\u007f]/u.test(value)) fail('invalid_title')
  return value
}
function text(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > FEISHU_LIMITS.textBytes || /\u0000/u.test(value)) fail('invalid_content')
  return value.replace(/\r\n?/gu, '\n')
}
function lines(value) {
  const result = text(value).split('\n')
  if (result.length > FEISHU_LIMITS.blocks || result.some((line) => line.length > FEISHU_LIMITS.lineUtf16Units)) fail('content_limit')
  return result
}
export function cloudNoteHash(noteTitle, body, original) {
  return createHash('sha256').update(JSON.stringify([title(noteTitle), text(body), text(original)])).digest('hex')
}
function clientToken(op, step) { return createHash('sha256').update(`${operationId(op)}:${step}`).digest('hex').slice(0, 32) }
function spaceMarker(op) { return `Sonatario cloud notes v1; operation=${operationId(op)}` }
function temporaryTitle(op) { return `Sonatario ${operationId(op)}` }
// Feishu permits 100,000 UTF-16 units in one text block. Split elements, not paragraphs,
// so a long transcription line round-trips without introducing visible line breaks.
function textElements(content) {
  const characters = [...content], elements = []
  for (let offset = 0; offset < characters.length; offset += FEISHU_LIMITS.elementCharacters)
    elements.push({ text_run: { content: characters.slice(offset, offset + FEISHU_LIMITS.elementCharacters).join('') } })
  return elements.length ? elements : [{ text_run: { content: '' } }]
}
function plainBlock(content, heading = false) {
  return { block_type: heading ? 4 : 2, [heading ? 'heading2' : 'text']: { elements: textElements(content) } }
}
function revision(value) { if (!Number.isSafeInteger(value) || value < 1) fail('invalid_revision'); return value }

// A rich element, comment anchor, unknown style or nested block must never be silently flattened.
function plainText(block, kind) {
  const payload = block[kind]
  if (!object(payload) || !Array.isArray(payload.elements) || (block.children?.length ?? 0)) fail('unsupported_structure')
  const style = payload.style ?? {}
  for (const [key, value] of Object.entries(style)) {
    if ((key === 'align' && value === 1) || (key === 'indentation_level' && value === 'NoIndent')) continue
    if (value === false || value === null || value === undefined) continue
    fail('unsupported_format')
  }
  let result = ''
  for (const element of payload.elements) {
    if (!object(element) || !object(element.text_run) || Object.keys(element).some((key) => key !== 'text_run')) fail('unsupported_format')
    const run = element.text_run
    if (typeof run.content !== 'string' || Object.keys(run).some((key) => !['content', 'text_element_style'].includes(key))) fail('unsupported_format')
    for (const value of Object.values(run.text_element_style ?? {})) {
      if (value === false || value === null || value === undefined || (Array.isArray(value) && !value.length)) continue
      fail('unsupported_format')
    }
    result += run.content
  }
  return text(result)
}
function sameBlock(actual, expected) {
  if (actual.block_type === 27 || expected.block_type === 27) return actual.block_type === expected.block_type
  return actual.block_type === expected.block_type && plainText(actual, actual.block_type === 4 ? 'heading2' : 'text') === plainText(expected, expected.block_type === 4 ? 'heading2' : 'text')
}
function imageValue(block) {
  if (!object(block.image) || (block.children?.length ?? 0)) fail('unsupported_structure')
  const value = block.image
  if (value.token) id(value.token)
  else if (value.token !== undefined && value.token !== '') fail('unsupported_structure')
  // Retain presentation changes in the fingerprint; never flatten an unknown field.
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
}
function imageFingerprint(images) { return createHash('sha256').update(JSON.stringify(images)).digest('hex') }

/** call(name, args) must return the checked API response.data, never an LLM summary. */
export async function runFeishu(request, call, progress = () => {}) {
  if (!object(request) || typeof call !== 'function') fail('invalid_request')
  const allowedOps = ['check', 'init', 'recoverSpace', 'create', 'recoverDoc', 'read', 'seed', 'write', 'deleteDoc']
  if (!allowedOps.includes(request.op)) fail('invalid_operation')
  const knownSources = new Map()
  if (request.knownImages !== undefined) {
    if (!Array.isArray(request.knownImages) || request.knownImages.length > 240) fail('invalid_content')
    for (const image of request.knownImages) {
      if (image.sourceHash === undefined) continue
      if (!/^[a-f0-9]{64}$/u.test(image.sourceHash ?? '')) fail('invalid_content')
      const token = id(image.token)
      if (knownSources.has(token) && knownSources.get(token) !== image.sourceHash) fail('invalid_content')
      knownSources.set(token, image.sourceHash)
    }
  }
  async function api(name, args = {}) {
    if (!CLOUD_NOTE_TOOLS.includes(name)) fail('unsupported_tool')
    const data = await call(name, { ...args, useUAT: true })
    if (!object(data) || ('code' in data && data.code !== 0)) fail('invalid_api_result')
    return data
  }
  async function identity() {
    const data = await api('authen.v1.userInfo.get')
    const accountId = id(data.open_id)
    const tenantId = data.tenant_key === undefined ? undefined : id(data.tenant_key)
    if ((request.expectedAccountId && request.expectedAccountId !== accountId)
      || (request.expectedTenantId && request.expectedTenantId !== tenantId)) fail('identity_changed')
    return { accountId, ...(tenantId ? { tenantId } : {}) }
  }
  async function allPages(name, args, key = 'items') {
    const items = []; const seen = new Set(); let pageToken
    for (let count = 0; count < FEISHU_LIMITS.pages; count++) {
      const data = await api(name, { ...args, params: { ...args?.params, page_size: 50, ...(pageToken ? { page_token: pageToken } : {}) } })
      if (!Array.isArray(data[key]) || typeof data.has_more !== 'boolean') fail('incomplete_pagination')
      items.push(...data[key])
      if (items.length > FEISHU_LIMITS.blocks) fail('content_limit')
      if (!data.has_more) return items
      if (typeof data.page_token !== 'string' || !data.page_token || seen.has(data.page_token)) fail('incomplete_pagination')
      pageToken = data.page_token; seen.add(pageToken)
    }
    fail('content_limit')
  }
  async function getSpace(spaceId) {
    const data = await api('wiki.v2.space.get', { path: { space_id: id(spaceId) } })
    const space = data.space
    if (!object(space) || space.space_id !== spaceId || typeof space.name !== 'string') fail('target_mismatch')
    return space
  }
  function privateSpace(space) {
    if (space.visibility !== 'private' || space.open_sharing !== 'closed') fail('space_not_private')
    return { spaceId: id(space.space_id), name: space.name, visibility: space.visibility }
  }
  async function mapping(allowMissing = false) {
    const spaceId = id(request.spaceId), nodeToken = id(request.nodeToken), docToken = id(request.docToken)
    privateSpace(await getSpace(spaceId))
    let lookup
    try { lookup = await api('wiki.v2.space.getNode', { params: { token: nodeToken, obj_type: 'wiki' } }) }
    catch (error) {
      if (allowMissing && error?.code === 'cloud_wiki_not_found') return null
      throw error
    }
    const { node } = lookup
    if (!object(node) || node.space_id !== spaceId || node.node_token !== nodeToken || node.obj_token !== docToken
      || node.obj_type !== 'docx' || node.node_type !== 'origin' || node.parent_node_token) fail('target_mismatch')
    return node
  }
  async function document() {
    const { document: doc } = await api('docx.v1.document.get', { path: { document_id: id(request.docToken) } })
    if (!object(doc) || doc.document_id !== request.docToken) fail('target_mismatch')
    title(doc.title); revision(doc.revision_id)
    return doc
  }
  async function snapshot() {
    const node = await mapping()
    const before = await document()
    const blocks = await allPages('docx.v1.documentBlock.list', { path: { document_id: request.docToken }, params: { document_revision_id: before.revision_id } })
    const after = await document()
    if (after.revision_id !== before.revision_id || before.title !== after.title) fail('remote_changed')
    if (node.title !== after.title) fail('title_mismatch')
    const root = blocks[0]
    if (!object(root) || root.block_id !== request.docToken || root.block_type !== 1) fail('unsupported_structure')
    // Feishu may omit children on the root of a newly created, empty Docx.
    const rootChildren = root.children === undefined && blocks.length === 1 ? [] : root.children
    if (!Array.isArray(rootChildren)) fail('unsupported_structure')
    const rootWithoutChildren = { ...root, children: [] }
    if (plainText(rootWithoutChildren, 'page') !== after.title) fail('title_mismatch')
    const children = blocks.slice(1)
    if (rootChildren.length !== children.length || new Set(blocks.map((block) => block.block_id)).size !== blocks.length) fail('unsupported_structure')
    for (let index = 0; index < children.length; index++) {
      const block = children[index]
      if (!object(block) || rootChildren[index] !== block.block_id || block.parent_id !== root.block_id
        || ![2, 4, 27].includes(block.block_type)) fail('unsupported_structure')
      id(block.block_id)
      if (block.block_type === 27) imageValue(block)
      else plainText(block, block.block_type === 4 ? 'heading2' : 'text')
    }
    return { title: after.title, revision: after.revision_id, children }
  }
  function decode(raw, incomplete = false) {
    const { children } = raw
    const headings = children.map((block, index) => block.block_type === 4 ? index : -1).filter((index) => index !== -1)
    if (headings.length !== 2 || headings[0] !== 0 || plainText(children[0], 'heading2') !== BODY_HEADING
      || plainText(children[headings[1]], 'heading2') !== ORIGINAL_HEADING) fail('unsupported_structure')
    const layout = { bodyHeadingId: children[0].block_id, originalHeadingId: children[headings[1]].block_id }
    if (request.layout && (request.layout.bodyHeadingId !== layout.bodyHeadingId || request.layout.originalHeadingId !== layout.originalHeadingId)) fail('structure_changed')
    const bodyBlocks = children.slice(1, headings[1]), originalBlocks = children.slice(headings[1] + 1)
    const bodyText = [], images = [], fingerprints = []
    for (const block of bodyBlocks) {
      if (block.block_type !== 27) { bodyText.push(plainText(block, 'text')); continue }
      const value = imageValue(block), token = value.token ?? ''
      if (!bodyText.length || (!token && !incomplete)) fail('result_uncertain')
      const afterLine = bodyText.length - 1
      images.push({ afterLine, blockId: block.block_id, token, ...(knownSources.has(token) ? { sourceHash: knownSources.get(token) } : {}) })
      fingerprints.push({ afterLine, blockId: block.block_id, image: value })
    }
    const body = text(bodyText.join('\n'))
    const original = text(originalBlocks.map((block) => plainText(block, 'text')).join('\n'))
    return { spaceId: request.spaceId, nodeToken: request.nodeToken, docToken: request.docToken,
      title: raw.title, body, original, revision: raw.revision, hash: cloudNoteHash(raw.title, body, original), layout,
      images, imageHash: imageFingerprint(fingerprints) }
  }
  function sameExpected(snapshot) {
    if (typeof request.expectedHash !== 'string' || !/^[a-f0-9]{64}$/u.test(request.expectedHash)
      || !Number.isSafeInteger(request.expectedRevision)) fail('missing_precondition')
    if (snapshot.hash !== request.expectedHash || snapshot.revision !== request.expectedRevision) fail('remote_changed')
    if (snapshot.images.length && request.expectedImageHash !== snapshot.imageHash) fail('remote_changed')
  }
  async function verifyDeletedDocument() {
    // A missing Wiki node alone can also mean the underlying Docx was moved into Drive.
    try { await document() }
    catch (error) {
      if (error?.code === 'cloud_doc_not_found') return { deleted: true }
      throw error
    }
    fail('result_uncertain')
  }
  async function deleteDocument() {
    id(request.expectedAccountId); operationId(request.operationId)
    const spaceId = id(request.spaceId), nodeToken = id(request.nodeToken)
    id(request.docToken)
    const taskId = request.taskId === undefined ? undefined : id(request.taskId)
    let receipt
    if (taskId) {
      receipt = await api('wiki.v2.task.getDeleteNode', { path: { task_id: taskId } })
      if (receipt.scenario !== 'wiki_delete_node' || receipt.task_id !== taskId) fail('result_uncertain')
    } else {
      if (!await mapping(true)) return verifyDeletedDocument()
      receipt = await api('wiki.v2.spaceNode.delete', { path: { space_id: spaceId, node_token: nodeToken } })
      if (receipt.space_id !== spaceId || receipt.node_token !== nodeToken || receipt.obj_type !== 'wiki'
        || receipt.include_children !== false) fail('result_uncertain')
    }
    if (receipt.failed === true) fail('cloud_delete_failed')
    if (receipt.failed !== false) fail('result_uncertain')
    if (receipt.ready === true && receipt.status === 'success') return verifyDeletedDocument()
    if (receipt.ready === false && typeof receipt.status === 'string' && !['success', 'failure', 'failed'].includes(receipt.status))
      return { deleted: false, taskId: id(receipt.task_id) }
    fail('result_uncertain')
  }
  async function updateTitle(value, raw, step) {
    if (raw.title === value) return
    await api('docx.v1.documentBlock.batchUpdate', { path: { document_id: request.docToken },
      params: { document_revision_id: raw.revision, client_token: clientToken(request.operationId, step) },
      data: { requests: [{ block_id: request.docToken, update_text_elements: { elements: [{ text_run: { content: value } }] } }] } })
  }

  // Guard the account before all operations, including reads used for recovery.
  if (['read', 'seed', 'write'].includes(request.op)) progress({ phase: 'compare' })
  const account = await identity()
  if (request.op === 'check') return account
  if (request.op === 'deleteDoc') return deleteDocument()
  if (request.op === 'init') {
    const name = title(request.name), marker = spaceMarker(request.operationId)
    const { space } = await api('wiki.v2.space.create', { data: { name, description: marker, open_sharing: 'closed' } })
    if (!object(space)) fail('result_uncertain')
    const checked = await getSpace(id(space.space_id))
    if (checked.name !== name || checked.description !== marker) fail('target_mismatch')
    return privateSpace(checked)
  }
  if (request.op === 'recoverSpace') {
    const marker = spaceMarker(request.operationId)
    const matches = (await allPages('wiki.v2.space.list', {})).filter((space) => space.description === marker)
    if (!matches.length) return null
    if (matches.length !== 1) fail('ambiguous_recovery')
    const space = await getSpace(id(matches[0].space_id))
    if (space.description !== marker || space.name !== title(request.name)) fail('target_mismatch')
    return privateSpace(space)
  }
  if (request.op === 'create' || request.op === 'recoverDoc') {
    const spaceId = id(request.spaceId), name = temporaryTitle(request.operationId)
    privateSpace(await getSpace(spaceId))
    let node
    if (request.op === 'recoverDoc') {
      const matches = (await allPages('wiki.v2.spaceNode.list', { path: { space_id: spaceId } })).filter((item) => item.title === name)
      if (!matches.length) return null
      if (matches.length !== 1) fail('ambiguous_recovery')
      node = matches[0]
    } else {
      const { node: created } = await api('wiki.v2.spaceNode.create', { path: { space_id: spaceId }, data: { title: name, obj_type: 'docx', node_type: 'origin' } })
      if (!object(created)) fail('result_uncertain')
      const nodeToken = id(created.node_token)
      const lookup = await api('wiki.v2.space.getNode', { params: { token: nodeToken, obj_type: 'wiki' } })
      node = lookup.node
      if (node?.node_token !== nodeToken || (created.obj_token && node?.obj_token !== created.obj_token)) fail('target_mismatch')
    }
    if (!object(node) || node.space_id !== spaceId || node.obj_type !== 'docx' || node.node_type !== 'origin' || node.parent_node_token || node.title !== name) fail('target_mismatch')
    return { spaceId, nodeToken: id(node.node_token), docToken: id(node.obj_token) }
  }
  if (request.op === 'read') return decode(await snapshot())
  const wantedTitle = title(request.title), wantedBody = text(request.body), wantedOriginal = text(request.original)
  const bodyLines = lines(wantedBody), originalLines = lines(wantedOriginal)
  operationId(request.operationId)
  const illustrations = request.illustrations ?? []
  if (!Array.isArray(illustrations) || illustrations.length > 240) fail('invalid_content')
  let previousLine = -1
  for (const image of illustrations) {
    if (!object(image) || !Number.isSafeInteger(image.afterLine) || image.afterLine < 0 || image.afterLine >= bodyLines.length
      || image.afterLine <= previousLine || !/^cloud-image-[0-9]{4}\.jpg$/u.test(image.image ?? '')
      || !/^[a-f0-9]{64}$/u.test(image.sourceHash ?? '')) fail('invalid_content')
    previousLine = image.afterLine
  }
  const receiptPath = process.env.CLOUD_NOTES_IMAGE_RECEIPTS
  const receiptKey = imageFingerprint([request.expectedAccountId, request.spaceId, request.docToken, request.operationId,
    wantedTitle, wantedBody, wantedOriginal, request.expectedHash, illustrations])
  let receipts = { key: receiptKey, images: {} }
  if (receiptPath && illustrations.length) {
    try {
      const bytes = await readFile(receiptPath)
      if (bytes.length > 4 * 1024 * 1024) fail('result_uncertain')
      receipts = JSON.parse(bytes.toString('utf8'))
      if (receipts.key !== receiptKey || !object(receipts.images)) fail('remote_changed')
      for (const item of Object.values(receipts.images)) {
        if (!object(item) || !/^[a-f0-9]{64}$/u.test(item.sourceHash ?? '')) fail('result_uncertain')
        knownSources.set(id(item.token), item.sourceHash)
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  async function persistReceipts() {
    if (receiptPath) {
      await writeFile(`${receiptPath}.tmp`, JSON.stringify(receipts), { mode: 0o600 })
      await rename(`${receiptPath}.tmp`, receiptPath)
    }
  }
  async function saveReceipt(blockId, token, sourceHash) {
    receipts.images[blockId] = { token, sourceHash }
    await persistReceipts()
    knownSources.set(token, sourceHash)
  }
  function rawFingerprint(raw) {
    return imageFingerprint([raw.title, raw.children.map((block) => [block.block_id, block.block_type,
      block.block_type === 27 ? imageValue(block) : plainText(block, block.block_type === 4 ? 'heading2' : 'text')])])
  }
  async function unchanged(raw) {
    const fresh = await snapshot()
    if (fresh.revision !== raw.revision || rawFingerprint(fresh) !== rawFingerprint(raw)) fail('remote_changed')
    return fresh
  }
  async function populateImages(raw) {
    const decoded = decode(raw, true)
    if (decoded.images.length !== illustrations.length) fail('result_uncertain')
    if (!illustrations.length) return raw
    let confirmed = 0
    for (let index = 0; index < illustrations.length; index++) {
      const wanted = illustrations[index], actual = decoded.images[index]
      if (actual.afterLine !== wanted.afterLine) fail('remote_changed')
      if (actual.token) {
        if (knownSources.get(actual.token) !== wanted.sourceHash) fail('remote_changed')
        confirmed++
      }
    }
    const reportImages = () => progress({ phase: 'images', completedImages: confirmed, totalImages: illustrations.length })
    reportImages()
    for (let index = 0; index < illustrations.length; index++) {
      const wanted = illustrations[index], actual = decoded.images[index]
      if (actual.token) continue
      raw = await unchanged(raw)
      let token = receipts.images[actual.blockId]?.token
      if (token && receipts.images[actual.blockId].sourceHash !== wanted.sourceHash) fail('remote_changed')
      if (!token) {
        const uploaded = await api('docx.v1.media.upload', { path: { document_id: request.docToken, block_id: actual.blockId },
          data: { file: wanted.image, sourceHash: wanted.sourceHash } })
        token = id(uploaded.file_token)
        await saveReceipt(actual.blockId, token, wanted.sourceHash)
      }
      raw = await unchanged(raw)
      await api('docx.v1.documentBlock.batchUpdate', { path: { document_id: request.docToken },
        params: { document_revision_id: raw.revision, client_token: clientToken(request.operationId, `image:${actual.blockId}:${token}`) },
        data: { requests: [{ block_id: actual.blockId, replace_image: { token } }] } })
      const next = await snapshot(), expected = structuredClone(raw)
      const changed = next.children.find((block) => block.block_id === actual.blockId)
      if (!changed || changed.image?.token !== token) fail('result_uncertain')
      // Feishu detects width/height on the initial bind. All other blocks must remain exact.
      expected.children.find((block) => block.block_id === actual.blockId).image = changed.image
      if (rawFingerprint(next) !== rawFingerprint(expected)) fail('result_uncertain')
      raw = next
      confirmed++
      reportImages()
    }
    return raw
  }
  function baseSignature(raw) {
    return raw.children.filter((block) => block.block_type !== 27).map((block) =>
      [block.block_id, block.block_type, imageFingerprint(plainText(block, block.block_type === 4 ? 'heading2' : 'text'))])
  }
  async function appendImages(raw) {
    const partial = decode(raw, true)
    if (partial.images.length > illustrations.length || partial.images.some((image, index) => image.afterLine !== illustrations[index].afterLine)) fail('remote_changed')
    if (receipts.imageBlocks && JSON.stringify(partial.images.map((image) => image.blockId)) !== JSON.stringify(receipts.imageBlocks)) fail('remote_changed')
    if (partial.images.length < illustrations.length) progress({ phase: 'images', completedImages: 0, totalImages: illustrations.length })
    for (let offset = partial.images.length; offset < illustrations.length; offset++) {
      raw = await unchanged(raw)
      const index = 2 + illustrations[offset].afterLine + offset
      await api('docx.v1.documentBlockChildren.create', { path: { document_id: request.docToken, block_id: request.docToken },
        params: { document_revision_id: raw.revision, client_token: clientToken(request.operationId, 'add-image:' + offset) },
        data: { index, children: [{ block_type: 27, image: {} }] } })
      const next = await snapshot(), inserted = next.children[index], expected = structuredClone(raw)
      if (inserted?.block_type !== 27 || inserted.image?.token) fail('result_uncertain')
      expected.children.splice(index, 0, inserted)
      if (rawFingerprint(next) !== rawFingerprint(expected)) fail('result_uncertain')
      raw = next
      receipts.imageBlocks = decode(raw, true).images.map((image) => image.blockId)
      await persistReceipts()
    }
    return populateImages(raw)
  }
  async function finishWrite(raw, titleStep) {
    raw = await unchanged(raw)
    const verifiedImages = decode(raw).imageHash
    await updateTitle(wantedTitle, raw, titleStep)
    progress({ phase: 'verify' })
    const result = decode(await snapshot())
    if (result.hash !== cloudNoteHash(wantedTitle, wantedBody, wantedOriginal) || result.imageHash !== verifiedImages) fail('result_uncertain')
    return result
  }
  if (request.op === 'seed') {
    const expectedBody = bodyLines.flatMap((line, index) => [plainBlock(line),
      ...(illustrations.some((image) => image.afterLine === index) ? [{ block_type: 27, image: {} }] : [])])
    const expected = [plainBlock(BODY_HEADING, true), ...expectedBody,
      plainBlock(ORIGINAL_HEADING, true), ...originalLines.map((line) => plainBlock(line))]
    if (expected.length > FEISHU_LIMITS.blocks) fail('content_limit')
    let raw = await snapshot()
    if (![temporaryTitle(request.operationId), wantedTitle].includes(raw.title)) fail('target_mismatch')
    if (raw.children.length > expected.length || raw.children.some((block, index) => !sameBlock(block, expected[index]))) fail('remote_changed')
    let imageIndex = 0
    for (const block of raw.children) {
      if (block.block_type !== 27) continue
      if (block.image?.token && knownSources.get(block.image.token) !== illustrations[imageIndex]?.sourceHash) fail('remote_changed')
      imageIndex++
    }
    // A completed title is only accepted when the entire initial payload already matches.
    if (raw.title === wantedTitle && raw.children.length !== expected.length) fail('remote_changed')
    if (raw.children.length < expected.length) progress({ phase: 'write' })
    while (raw.children.length < expected.length) {
      const offset = raw.children.length, batch = expected.slice(offset, offset + FEISHU_LIMITS.batch)
      await api('docx.v1.documentBlockChildren.create', { path: { document_id: request.docToken, block_id: request.docToken },
        params: { document_revision_id: raw.revision, client_token: clientToken(request.operationId, `seed:${offset}`) }, data: { children: batch, index: offset } })
      raw = await snapshot()
      if (raw.children.length !== offset + batch.length || raw.children.some((block, index) => !sameBlock(block, expected[index]))) fail('result_uncertain')
    }
    raw = await populateImages(raw)
    return finishWrite(raw, 'seed-title')
  }
  // Explicit approval permits this bounded patch, not an unproved compare-and-swap claim.
  let raw = await snapshot()
  if (receipts.bodyBase) {
    if (![receipts.bodyBase.title, wantedTitle].includes(raw.title)
      || JSON.stringify(baseSignature(raw)) !== JSON.stringify(receipts.bodyBase.signature)) fail('remote_changed')
    raw = await appendImages(raw)
    return finishWrite(raw, 'write-title:' + cloudNoteHash(wantedTitle, wantedBody, wantedOriginal))
  }
  let current = decode(raw)
  sameExpected(current)
  if (current.original !== wantedOriginal) fail('original_changed')
  const end = raw.children.findIndex((block, index) => index > 0 && block.block_type === 4)
  const bodyBlocks = raw.children.slice(1, end).filter((block) => block.block_type === 2)
  const oldLines = bodyBlocks.map((block) => plainText(block, 'text'))
  if (current.images.length) {
    if (oldLines.length !== bodyLines.length) fail('structural_update_required')
    if (request.illustrations && (illustrations.length !== current.images.length || illustrations.some((image, index) => {
      const remote = current.images[index]
      return remote.afterLine !== image.afterLine || remote.sourceHash !== image.sourceHash
    }))) fail('structural_update_required')
  }
  let prefix = 0, suffix = 0
  while (prefix < oldLines.length && prefix < bodyLines.length && oldLines[prefix] === bodyLines[prefix]) prefix++
  while (suffix < oldLines.length - prefix && suffix < bodyLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === bodyLines[bodyLines.length - 1 - suffix]) suffix++
  const oldMiddle = oldLines.length - prefix - suffix, newMiddle = bodyLines.length - prefix - suffix
  const overlap = Math.min(oldMiddle, newMiddle), extra = newMiddle - oldMiddle
  const changes = Array.from({ length: overlap }, (_, index) => ({ position: prefix + index,
    change: { block_id: bodyBlocks[prefix + index].block_id, update_text_elements: { elements: textElements(bodyLines[prefix + index]) } },
  })).filter((item) => oldLines[item.position] !== bodyLines[item.position])
  if (raw.children.length + Math.max(0, extra) + (current.images.length ? 0 : illustrations.length) > FEISHU_LIMITS.blocks) fail('content_limit')
  const expectedLines = [...oldLines]
  const wantedHash = cloudNoteHash(wantedTitle, wantedBody, wantedOriginal)
  async function beforeStep() {
    raw = await unchanged(raw)
    const checked = decode(raw)
    if (checked.hash !== current.hash || checked.imageHash !== current.imageHash) fail('remote_changed')
    current = checked
  }
  async function afterStep(expectedTitle) {
    const next = await snapshot(), result = decode(next)
    if (result.hash !== cloudNoteHash(expectedTitle, expectedLines.join('\n'), wantedOriginal)
      || result.imageHash !== current.imageHash
      || result.layout.bodyHeadingId !== current.layout.bodyHeadingId
      || result.layout.originalHeadingId !== current.layout.originalHeadingId) fail('result_uncertain')
    raw = next; current = result
  }
  if (changes.length || extra || raw.title !== wantedTitle) progress({ phase: 'write' })
  for (let offset = 0; offset < changes.length; offset += 200) {
    const batch = changes.slice(offset, offset + 200)
    await beforeStep()
    await api('docx.v1.documentBlock.batchUpdate', { path: { document_id: request.docToken },
      params: { document_revision_id: current.revision, client_token: clientToken(request.operationId, 'patch:' + request.expectedHash + ':' + wantedHash + ':' + offset) },
      data: { requests: batch.map((item) => item.change) } })
    for (const item of batch) expectedLines[item.position] = bodyLines[item.position]
    await afterStep(current.title)
  }
  let remaining = Math.abs(extra), offset = 0
  while (remaining) {
    await beforeStep()
    const count = Math.min(remaining, extra > 0 ? FEISHU_LIMITS.batch : 200)
    const position = prefix + overlap + (extra > 0 ? offset : 0), index = 1 + position
    const params = { document_revision_id: current.revision,
      client_token: clientToken(request.operationId, 'structure:' + request.expectedHash + ':' + wantedHash + ':' + offset) }
    const path = { document_id: request.docToken, block_id: request.docToken }
    if (extra > 0) {
      const additions = bodyLines.slice(position, position + count)
      await api('docx.v1.documentBlockChildren.create', { path, params, data: { index, children: additions.map((line) => plainBlock(line)) } })
      expectedLines.splice(position, 0, ...additions)
    } else {
      await api('docx.v1.documentBlockChildren.batchDelete', { path, params, data: { start_index: index, end_index: index + count } })
      expectedLines.splice(position, count)
    }
    offset += count; remaining -= count
    await afterStep(current.title)
  }
  if (!current.images.length && illustrations.length) {
    receipts.bodyBase = { title: raw.title, signature: baseSignature(raw) }
    receipts.imageBlocks = []
    await persistReceipts()
    raw = await appendImages(raw)
  }
  return finishWrite(raw, 'write-title:' + wantedHash)
}
