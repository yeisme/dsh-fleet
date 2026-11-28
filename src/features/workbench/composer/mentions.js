const MAX_INLINE_FILE = 32 * 1024
const MAX_DIFF = 16 * 1024

export function parseMention(value, cursor = String(value ?? '').length) {
  const before = String(value ?? '').slice(0, cursor)
  const match = before.match(/(^|[\s])@([a-z]+)(?::([^\s]*))?$/i)
  if (!match) return null
  const start = cursor - match[0].length + (match[1] ? 1 : 0)
  return { start, end: cursor, kind: match[2].toLowerCase(), query: match[3] ?? '' }
}

export function mentionCandidates({ files = [], panes = [], git = null, blueprints = [] } = {}, query = '') {
  const q = String(query).toLowerCase()
  const rows = [
    ...files.map((file) => ({ kind: 'file', id: 'file:' + (file.relPath ?? file.path), label: file.relPath ?? file.path, file })),
    ...panes.map((pane) => ({ kind: 'pane', id: 'pane:' + pane.id, label: pane.name ?? pane.sessionTitle ?? pane.id, pane })),
    ...(git ? [{ kind: 'git', id: 'git:status', label: '@git:status', git }] : []),
    ...blueprints.map((blueprint) => ({ kind: 'blueprint', id: 'blueprint:' + (blueprint.id ?? blueprint.name), label: blueprint.name ?? blueprint.id, blueprint })),
  ]
  return q ? rows.filter((row) => row.label.toLowerCase().includes(q)) : rows
}

function redact(text) {
  return String(text ?? '').replace(/(api[_-]?key|token|secret)\s*[:=]\s*[^\s]+/gi, '$1=[已脱敏]')
}

export async function resolveMention(mention, { paneId, files, panes, git, blueprints } = {}) {
  if (!mention) return { ok: false, reason: 'invalid-mention' }
  if (mention.kind === 'file') {
    const path = mention.query.split(':')[0]
    const file = await files?.resolveFile?.(paneId, path)
    if (!file?.ok) return file ?? { ok: false, reason: 'file-not-found' }
    if (!mention.inline) return { ok: true, kind: 'file', text: '@' + (file.resolved?.relPath ?? path) }
    if (Number(file.resolved?.size ?? 0) > MAX_INLINE_FILE) return { ok: false, reason: 'file-too-large', limit: MAX_INLINE_FILE }
    const preview = await files.getFilePreview(paneId, file.resolved?.relPath ?? path)
    return { ok: true, kind: 'file', text: redact(preview?.content ?? '').slice(0, MAX_INLINE_FILE) }
  }
  if (mention.kind === 'pane') {
    const target = (panes ?? []).find((pane) => pane.id === mention.query || pane.name === mention.query || pane.sessionTitle === mention.query)
    const lines = String(target?.screenDigest?.text ?? target?.screen?.text ?? '').split('\n').slice(-40)
    return { ok: Boolean(target), kind: 'pane', text: lines.join('\n'), external: true }
  }
  if (mention.kind === 'git') {
    const action = mention.query || 'status'
    const report = await git?.getGitContext?.(paneId, action)
    const text = action === 'diff' ? String(report?.diff ?? '').slice(0, MAX_DIFF) : JSON.stringify(report ?? {})
    return { ok: Boolean(report?.ok), kind: 'git', text }
  }
  if (mention.kind === 'blueprint') {
    const blueprint = (await blueprints?.getBlueprints?.())?.blueprints?.find((item) => item.name === mention.query || item.id === mention.query)
    return { ok: Boolean(blueprint), kind: 'blueprint', blueprint, card: true }
  }
  return { ok: false, reason: 'unsupported-mention' }
}

export { MAX_INLINE_FILE, MAX_DIFF }
