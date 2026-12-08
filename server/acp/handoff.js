/**
 * Portable Handoff, Export (`dsh-fleet-chat.v1` JSON + Markdown), Upload Import (2 MiB cap),
 * and Official Local AGY Dispatch reusing `AcpProcessPool`.
 */
import { createHash, randomUUID } from 'node:crypto'
import { AcpClient } from './client.js'
import { buildSummaryContext } from './history.js'
import { cleanTitle, decodeTranscriptLines } from '../../shared/transcript-decoder.js'

export const PORTABLE_SCHEMA = 'dsh-fleet-chat.v1'
export const PORTABLE_SCHEMA_VERSION = 1
export const MAX_IMPORT_UPLOAD_BYTES = 2 * 1024 * 1024

const operationReceipts = new Map()

export function recordOperationReceipt(receipt) {
  const id = receipt?.operationId || `op-${randomUUID().slice(0, 10)}`
  const full = { operationId: id, updatedAt: Date.now(), ...receipt }
  operationReceipts.set(id, full)
  if (operationReceipts.size > 200) operationReceipts.delete(operationReceipts.keys().next().value)
  return full
}

export function getOperationReceipt(opId) { return operationReceipts.get(opId) || null }
export function hashHandoffDigest(text) { return createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16) }

function extractBlocks(msg) {
  const texts = [], thoughts = [], tools = [], missingAttachments = []
  for (const b of Array.isArray(msg?.content) ? msg.content : []) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
    else if (b.type === 'reasoning' && typeof b.text === 'string') thoughts.push(b.text)
    else if (b.type === 'tool-call') tools.push({ id: b.id, name: b.name || 'tool', summary: String(b.arguments || '').slice(0, 80) })
    else if (b.type === 'image' || b.type === 'file') missingAttachments.push(b.attachment?.filename || b.attachment?.attachmentId || b.type)
  }
  return { text: texts.join('\n').trim(), reasoning: thoughts.join('\n').trim(), tools, missingAttachments }
}

export async function readSessionExportData({ hostServices, acpRuntime = null, acpBridge = null, sessionId }) {
  if (!sessionId) throw Object.assign(new Error('Missing sessionId'), { statusCode: 400 })
  const runtime = acpRuntime || acpBridge
  const services = hostServices || runtime?.hostServices || {}
  const binding = runtime?.getBinding?.(sessionId) || null

  let events = [], header = null
  const live = services?.sessions?.get?.(sessionId)
  if (live) { events = live.snapshotEvents(); header = live.header || null }
  else if (services?.sessionPersistence) {
    const stat = await services.sessionPersistence.stat(sessionId).catch(() => null)
    if (stat) {
      const handle = await services.sessionPersistence.open(sessionId, 'read')
      try { const cold = await handle.read(0); events = cold?.events || []; header = handle.header || null }
      finally { await handle.close?.().catch(() => {}) }
    }
  }
  if (!header && !events.length && !binding) throw Object.assign(new Error(`Session not found: ${sessionId}`), { statusCode: 404 })

  let title = '', lastSeq = 0
  const turns = [], missingAttachments = []
  for (const ev of events) {
    if (typeof ev.seq === 'number') lastSeq = Math.max(lastSeq, ev.seq)
    if (ev.type === 'session/title' && ev.data?.title) title = String(ev.data.title)
    else if (ev.type === 'user/message') {
      if (ev.data?.source?.kind === 'model-selection' || ev.data?.source?.kind === 'runtime-context') continue
      const ex = extractBlocks(ev.data)
      if (ex.missingAttachments.length) missingAttachments.push(...ex.missingAttachments)
      if (ex.text) turns.push({ role: 'user', text: ex.text, ts: ev.time || null })
    } else if (ev.type === 'assistant/message') {
      const msg = ev.data?.message || ev.data
      const ex = extractBlocks(msg)
      if (ex.missingAttachments.length) missingAttachments.push(...ex.missingAttachments)
      const model = msg?.source?.model ? String(msg.source.model) : undefined
      const provider = msg?.source?.provider ? String(msg.source.provider) : undefined
      if (ex.text || ex.reasoning || ex.tools.length) {
        const prev = turns[turns.length - 1]
        if (prev?.role === 'assistant' && prev.model === model) {
          if (ex.text) prev.text = prev.text ? `${prev.text}\n\n${ex.text}` : ex.text
          if (ex.reasoning) prev.reasoning = prev.reasoning ? `${prev.reasoning}\n${ex.reasoning}` : ex.reasoning
          if (ex.tools.length) prev.tools = [...(prev.tools || []), ...ex.tools]
          prev.ts = ev.time || prev.ts
        } else {
          turns.push({ role: 'assistant', text: ex.text, ...(ex.reasoning ? { reasoning: ex.reasoning } : {}), ...(ex.tools.length ? { tools: ex.tools } : {}), ...(provider ? { provider } : {}), ...(model ? { model } : {}), ts: ev.time || null })
        }
      }
    }
  }

  const firstUser = turns.find((t) => t.role === 'user')?.text || ''
  return {
    sessionId, title: title || cleanTitle(firstUser, binding?.engineLabel || `Session ${sessionId.slice(0, 8)}`),
    cwd: header?.cwd || binding?.cwd || '', createdAt: header?.createdAt || binding?.createdAt || Date.now(),
    engineLabel: binding?.engineLabel || 'DSH 原生', family: binding?.family || 'dsh', presetId: binding?.presetId || 'dsh-native',
    binding, turns, missingAttachments: [...new Set(missingAttachments)], totalEvents: events.length, lastSeq,
  }
}

export function buildPortableBundle(exportData) {
  return {
    schema: PORTABLE_SCHEMA, schemaVersion: PORTABLE_SCHEMA_VERSION, exportedAt: new Date().toISOString(),
    source: { app: 'dsh-fleet', sessionId: exportData.sessionId, engine: exportData.presetId || 'dsh-native', engineLabel: exportData.engineLabel || 'DSH 原生', family: exportData.family || 'dsh' },
    title: exportData.title, cwdHint: exportData.cwd || '',
    coverage: { turnCount: exportData.turns.length, totalTurns: exportData.turns.length, omittedTurns: 0, missingAttachments: exportData.missingAttachments || [] },
    turns: exportData.turns.map((t) => ({ role: t.role, text: t.text || '', ...(t.reasoning ? { reasoning: t.reasoning } : {}), ...(t.tools?.length ? { tools: t.tools } : {}), ...(t.model ? { model: t.model } : {}), ...(t.ts ? { ts: t.ts } : {}) })),
  }
}

export function formatHandoffMarkdown(exportData) {
  const lines = [`# ${exportData.title || '对话导出'}`, '', `- 来源引擎：${exportData.engineLabel || 'DSH 原生'}`, `- 会话 ID：\`${exportData.sessionId}\``]
  if (exportData.cwd) lines.push(`- 工作目录：\`${exportData.cwd}\``)
  if (exportData.missingAttachments?.length) lines.push(`- 未内联附件：${exportData.missingAttachments.join(', ')}`)
  lines.push('', '---', '')
  for (const t of exportData.turns || []) {
    if (t.role === 'user') lines.push('## 用户', '', t.text || '', '')
    else {
      lines.push(`## ${t.model ? `助手（${t.model}）` : `助手（${exportData.engineLabel || 'DSH'}）`}`, '')
      if (t.reasoning) lines.push('<details><summary>思考过程</summary>', '', t.reasoning, '', '</details>', '')
      if (t.tools?.length) lines.push('**工具调用**：', ...t.tools.map((tl) => `- \`${tl.name}\`${tl.summary ? ` — ${tl.summary}` : ''}`), '')
      if (t.text) lines.push(t.text, '')
    }
  }
  return `${lines.join('\n').trim()}\n`
}

export function buildHandoffPayload(exportData, { maxBytes = 12 * 1024 } = {}) {
  const text = buildSummaryContext(exportData.turns, { engineLabel: exportData.engineLabel, family: exportData.family, title: exportData.title, missingAttachments: exportData.missingAttachments }, { maxBytes })
  const omittedMatch = text.match(/Earlier (\d+) turns omitted/)
  return { text, byteLength: Buffer.byteLength(text, 'utf8'), digestHash: hashHandoffDigest(text), omittedTurns: omittedMatch ? Number(omittedMatch[1]) : 0, missingAttachments: exportData.missingAttachments || [], turnCount: exportData.turns.length }
}

function parseMarkdownConversation(rawText, fallbackTitle = '导入的 Markdown 对话') {
  const text = String(rawText || '').replace(/\r\n/g, '\n')
  const h1 = text.match(/^#\s+(.+)$/m)
  const title = h1 ? cleanTitle(h1[1], fallbackTitle) : fallbackTitle
  const matches = [...text.matchAll(/^##\s+(用户|User|助手|Assistant|Model)(?:[^\n]*)$/gim)]
  const turns = []
  if (matches.length) {
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i], body = text.slice(m.index + m[0].length, i + 1 < matches.length ? matches[i + 1].index : text.length).trim()
      if (body) turns.push({ role: /^(user|用户)$/i.test(m[1]) ? 'user' : 'assistant', text: body })
    }
  } else if (text.trim()) turns.push({ role: 'user', text: text.trim() })
  return { title, cwdHint: '', family: 'custom', turns, coverage: { turnCount: turns.length, totalTurns: turns.length, truncated: false, missingAttachments: [] } }
}

export function parseImportedUpload({ filename = 'upload.json', content = '' }) {
  const raw = String(content || ''), bytes = Buffer.byteLength(raw, 'utf8')
  if (!bytes) throw Object.assign(new Error('Empty import file'), { statusCode: 400 })
  if (bytes > MAX_IMPORT_UPLOAD_BYTES) throw Object.assign(new Error(`Import file exceeds ${MAX_IMPORT_UPLOAD_BYTES / (1024 * 1024)} MiB limit`), { statusCode: 413 })
  const lower = String(filename || '').toLowerCase()
  const baseTitle = cleanTitle(String(filename || '').replace(/\.(dsh-chat\.json|json|jsonl|md|txt)$/i, ''), '导入对话')

  if (lower.endsWith('.json') || (raw.trim().startsWith('{') && !raw.trim().includes('\n{'))) {
    let parsed = null
    try { parsed = JSON.parse(raw) } catch {}
    if (parsed && typeof parsed === 'object' && (parsed.schema === PORTABLE_SCHEMA || Array.isArray(parsed.turns))) {
      const turns = (Array.isArray(parsed.turns) ? parsed.turns : [])
        .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && (t.text || t.reasoning))
        .map((t) => ({ role: t.role, text: String(t.text || ''), ...(t.reasoning ? { reasoning: String(t.reasoning) } : {}), ...(Array.isArray(t.tools) ? { tools: t.tools } : {}), ...(t.model ? { model: String(t.model) } : {}), ...(t.ts ? { ts: t.ts } : {}) }))
      return {
        title: cleanTitle(parsed.title, baseTitle), cwdHint: typeof parsed.cwdHint === 'string' ? parsed.cwdHint : '', family: parsed.source?.family || 'custom', turns,
        coverage: { turnCount: turns.length, totalTurns: Number(parsed.coverage?.totalTurns) || turns.length, truncated: Boolean(parsed.coverage?.omittedTurns > 0), missingAttachments: Array.isArray(parsed.coverage?.missingAttachments) ? parsed.coverage.missingAttachments : [] },
      }
    }
  }

  if (lower.endsWith('.jsonl') || (raw.trim().startsWith('{') && raw.includes('\n'))) {
    const first = raw.split('\n').slice(0, 6).join('\n')
    const family = /USER_INPUT|PLANNER_RESPONSE/.test(first) ? 'agy' : /session_meta|response_item/.test(first) ? 'codex' : /"isSidechain"|"sessionId"/.test(first) ? 'claude' : 'pi'
    const decoded = decodeTranscriptLines(raw, family, { maxTurns: 400 })
    if (decoded.turns.length) {
      return {
        title: cleanTitle(decoded.turns.find((t) => t.role === 'user')?.text || '', baseTitle), cwdHint: '', family, turns: decoded.turns,
        coverage: { turnCount: decoded.turns.length, totalTurns: decoded.totalTurns, truncated: decoded.truncated, missingAttachments: [] },
      }
    }
  }
  return parseMarkdownConversation(raw, baseTitle)
}

/** Official local AGY handoff via `agy acp` stdio (reuses `AcpProcessPool` when provided; default `submitNow: false`). */
export async function sendHandoffToLocalAgy({ presets = [], pool = null, cwd = process.cwd(), handoffText = '', taskPrompt = '', submitNow = false, logger = null }) {
  const agy = (presets || []).find((p) => (p.id === 'agy-acp' || p.family === 'agy') && p.installed)
  if (!agy) throw Object.assign(new Error('本机未检测到已安装的 Antigravity (agy) CLI'), { statusCode: 400 })
  const operationId = `agy-handoff-${randomUUID().slice(0, 10)}`
  let client = null, poolKey = null, standalone = null
  try {
    if (pool) {
      const acq = await pool.acquireClient(agy, cwd, { timeoutMs: 15_000 })
      client = acq.client; poolKey = acq.key; pool.markActive(poolKey, 1)
    } else {
      standalone = new AcpClient({ command: agy.command, args: agy.args || ['acp'], cwd, env: agy.env, logger })
      await standalone.initialize({ timeoutMs: 15_000 })
      client = standalone
    }
    const created = await client.sessionNew({ cwd })
    const conversationId = String(created?.sessionId || '')
    if (!conversationId) throw new Error('AGY ACP did not return a conversationId')
    const cliCommand = `agy --conversation ${conversationId}`
    if (!submitNow) {
      return recordOperationReceipt({ operationId, target: 'agy-acp', state: 'created', conversationId, cwd, cliCommand, note: '已在本机 AGY 创建空会话；如需立刻执行请开启「发送并运行」。' })
    }
    const promptBody = [handoffText, taskPrompt ? `\n\n---\n\n${String(taskPrompt).trim()}` : '\n\n---\n\n请基于以上历史上下文待命，并简要确认当前进展与下一步计划。'].filter(Boolean).join('')
    const receipt = recordOperationReceipt({ operationId, target: 'agy-acp', state: 'submitted', conversationId, cwd, cliCommand })
    let replyPreview = ''
    const unsub = client.onSessionUpdate(conversationId, (params) => {
      const upd = params?.update || params
      if (upd?.sessionUpdate === 'agent_message_chunk' && upd.content?.text) replyPreview = `${replyPreview}${upd.content.text}`.slice(0, 800)
    })
    try {
      const res = await client.sessionPrompt({ sessionId: conversationId, prompt: [{ type: 'text', text: promptBody }] })
      return recordOperationReceipt({ ...receipt, state: 'completed', stopReason: res?.stopReason || 'end_turn', replyPreview })
    } finally { unsub() }
  } finally {
    if (pool && poolKey) pool.markActive(poolKey, -1)
    if (standalone) await standalone.close().catch(() => {})
  }
}
