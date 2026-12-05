/**
 * M5 Portable Handoff, Export, Upload Import, and Official Local AGY Dispatch.
 *
 * Guarantees:
 * - Never writes to external CLI private directories (`~/.claude`, `~/.codex`).
 * - Never reads arbitrary filesystem paths supplied by browser uploads (operates on uploaded text only).
 * - Official send-to-AGY uses `agy acp` stdio (`session/new` -> explicit user-confirmed `session/prompt`),
 *   zero dependency on `ANTIGRAVITY_LS_ADDRESS` or undocumented credentials.
 */
import { createHash, randomUUID } from 'node:crypto'
import { AcpClient } from './client.js'
import { buildSummaryContext } from './history.js'
import { cleanTitle, decodeTranscriptLines } from './transcript-decoder.js'

export const PORTABLE_SCHEMA = 'dsh-fleet-chat.v1'
export const PORTABLE_SCHEMA_VERSION = 1
export const MAX_IMPORT_UPLOAD_BYTES = 2 * 1024 * 1024 // 2 MiB safe upload cap

const operationReceipts = new Map() // opId -> receipt

export function recordOperationReceipt(receipt) {
  const id = receipt?.operationId || `op-${randomUUID().slice(0, 10)}`
  const full = { operationId: id, updatedAt: Date.now(), ...receipt }
  operationReceipts.set(id, full)
  if (operationReceipts.size > 200) {
    const oldest = operationReceipts.keys().next().value
    operationReceipts.delete(oldest)
  }
  return full
}

export function getOperationReceipt(opId) {
  return operationReceipts.get(opId) || null
}

export function hashHandoffDigest(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)
}

function extractBlocksFromMessage(msg) {
  const content = Array.isArray(msg?.content) ? msg.content : []
  const texts = []
  const thoughts = []
  const tools = []
  const missingAttachments = []

  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
    else if (b.type === 'reasoning' && typeof b.text === 'string') thoughts.push(b.text)
    else if (b.type === 'tool-call') {
      tools.push({ id: b.id, name: b.name || 'tool', summary: String(b.arguments || '').slice(0, 80) })
    } else if (b.type === 'image') {
      missingAttachments.push(b.attachment?.filename || b.attachment?.attachmentId || 'image')
    } else if (b.type === 'file') {
      missingAttachments.push(b.attachment?.filename || b.attachment?.attachmentId || 'file')
    }
  }
  return {
    text: texts.join('\n').trim(),
    reasoning: thoughts.join('\n').trim(),
    tools,
    missingAttachments,
  }
}

export async function readSessionExportData({ hostServices, acpBridge, sessionId }) {
  if (!sessionId) throw Object.assign(new Error('Missing sessionId'), { statusCode: 400 })
  const binding = acpBridge?.getBinding?.(sessionId) || null

  let events = []
  let header = null
  const live = hostServices?.sessions?.get?.(sessionId)
  if (live) {
    events = live.snapshotEvents()
    header = live.header || null
  } else if (hostServices?.sessionPersistence) {
    const stat = await hostServices.sessionPersistence.stat(sessionId).catch(() => null)
    if (stat) {
      const handle = await hostServices.sessionPersistence.open(sessionId, 'read')
      try {
        const cold = await handle.read(0)
        events = cold?.events || []
        header = handle.header || null
      } finally {
        await handle.close?.().catch(() => {})
      }
    }
  }

  if (!header && events.length === 0 && !binding) {
    throw Object.assign(new Error(`Session not found: ${sessionId}`), { statusCode: 404 })
  }

  let title = ''
  const turns = []
  const missingAttachments = []
  let lastSeq = 0

  for (const ev of events) {
    if (typeof ev.seq === 'number') lastSeq = Math.max(lastSeq, ev.seq)
    if (ev.type === 'session/title' && ev.data?.title) {
      title = String(ev.data.title)
    } else if (ev.type === 'user/message') {
      const ex = extractBlocksFromMessage(ev.data)
      if (ex.missingAttachments.length) missingAttachments.push(...ex.missingAttachments)
      if (ex.text) {
        turns.push({ role: 'user', text: ex.text, ts: ev.time || null })
      }
    } else if (ev.type === 'assistant/message') {
      const msg = ev.data?.message || ev.data
      const ex = extractBlocksFromMessage(msg)
      if (ex.missingAttachments.length) missingAttachments.push(...ex.missingAttachments)
      const src = msg?.source || {}
      const model = src.model ? String(src.model) : undefined
      const provider = src.provider ? String(src.provider) : undefined
      if (ex.text || ex.reasoning || ex.tools.length) {
        const prev = turns[turns.length - 1]
        if (prev && prev.role === 'assistant' && prev.model === model) {
          if (ex.text) prev.text = prev.text ? `${prev.text}\n\n${ex.text}` : ex.text
          if (ex.reasoning) prev.reasoning = prev.reasoning ? `${prev.reasoning}\n${ex.reasoning}` : ex.reasoning
          if (ex.tools.length) prev.tools = [...(prev.tools || []), ...ex.tools]
          prev.ts = ev.time || prev.ts
        } else {
          turns.push({
            role: 'assistant',
            text: ex.text,
            ...(ex.reasoning ? { reasoning: ex.reasoning } : {}),
            ...(ex.tools.length ? { tools: ex.tools } : {}),
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ts: ev.time || null,
          })
        }
      }
    }
  }

  const firstUser = turns.find((t) => t.role === 'user')?.text || ''
  return {
    sessionId,
    title: title || cleanTitle(firstUser, binding?.engineLabel || `Session ${sessionId.slice(0, 8)}`),
    cwd: header?.cwd || binding?.cwd || '',
    createdAt: header?.createdAt || binding?.createdAt || Date.now(),
    engineLabel: binding?.engineLabel || 'DSH 原生',
    family: binding?.family || 'dsh',
    presetId: binding?.presetId || 'dsh-native',
    binding,
    turns,
    missingAttachments: [...new Set(missingAttachments)],
    totalEvents: events.length,
    lastSeq,
  }
}

export function buildPortableBundle(exportData) {
  return {
    schema: PORTABLE_SCHEMA,
    schemaVersion: PORTABLE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    source: {
      app: 'dsh-fleet',
      sessionId: exportData.sessionId,
      engine: exportData.presetId || 'dsh-native',
      engineLabel: exportData.engineLabel || 'DSH 原生',
      family: exportData.family || 'dsh',
    },
    title: exportData.title,
    cwdHint: exportData.cwd || '',
    coverage: {
      turnCount: exportData.turns.length,
      totalTurns: exportData.turns.length,
      omittedTurns: 0,
      missingAttachments: exportData.missingAttachments || [],
    },
    turns: exportData.turns.map((t) => ({
      role: t.role,
      text: t.text || '',
      ...(t.reasoning ? { reasoning: t.reasoning } : {}),
      ...(Array.isArray(t.tools) && t.tools.length ? { tools: t.tools } : {}),
      ...(t.model ? { model: t.model } : {}),
      ...(t.ts ? { ts: t.ts } : {}),
    })),
  }
}

export function formatHandoffMarkdown(exportData) {
  const lines = [
    `# ${exportData.title || '对话导出'}`,
    '',
    `- 来源引擎：${exportData.engineLabel || 'DSH 原生'}`,
    `- 会话 ID：\`${exportData.sessionId}\``,
  ]
  if (exportData.cwd) lines.push(`- 工作目录：\`${exportData.cwd}\``)
  if (exportData.missingAttachments?.length) {
    lines.push(`- 未内联附件：${exportData.missingAttachments.join(', ')}`)
  }
  lines.push('', '---', '')

  for (const t of exportData.turns || []) {
    if (t.role === 'user') {
      lines.push('## 用户', '', t.text || '', '')
    } else {
      const label = t.model ? `助手（${t.model}）` : `助手（${exportData.engineLabel || 'DSH'}）`
      lines.push(`## ${label}`, '')
      if (t.reasoning) {
        lines.push('<details><summary>思考过程</summary>', '', t.reasoning, '', '</details>', '')
      }
      if (Array.isArray(t.tools) && t.tools.length > 0) {
        lines.push('**工具调用**：')
        for (const tl of t.tools) {
          lines.push(`- \`${tl.name}\`${tl.summary ? ` — ${tl.summary}` : ''}`)
        }
        lines.push('')
      }
      if (t.text) lines.push(t.text, '')
    }
  }
  return lines.join('\n').trim() + '\n'
}

export function buildHandoffPayload(exportData, { maxBytes = 12 * 1024 } = {}) {
  const text = buildSummaryContext(exportData.turns, {
    engineLabel: exportData.engineLabel,
    family: exportData.family,
    title: exportData.title,
    missingAttachments: exportData.missingAttachments,
  }, { maxBytes })
  const byteLength = Buffer.byteLength(text, 'utf8')
  const omittedMatch = text.match(/Earlier (\d+) turns omitted/)
  const omittedTurns = omittedMatch ? Number(omittedMatch[1]) : 0
  return {
    text,
    byteLength,
    digestHash: hashHandoffDigest(text),
    omittedTurns,
    missingAttachments: exportData.missingAttachments || [],
    turnCount: exportData.turns.length,
  }
}

function parseMarkdownConversation(rawText, fallbackTitle = '导入的 Markdown 对话') {
  const text = String(rawText || '').replace(/\r\n/g, '\n')
  const h1 = text.match(/^#\s+(.+)$/m)
  const title = h1 ? cleanTitle(h1[1], fallbackTitle) : fallbackTitle
  const headingRe = /^##\s+(用户|User|助手|Assistant|Model)(?:[^\n]*)$/gim
  const matches = [...text.matchAll(headingRe)]
  const turns = []

  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i]
      const start = m.index + m[0].length
      const end = i + 1 < matches.length ? matches[i + 1].index : text.length
      const body = text.slice(start, end).trim()
      if (!body) continue
      const tag = m[1].toLowerCase()
      const role = (tag === 'user' || tag === '用户') ? 'user' : 'assistant'
      turns.push({ role, text: body })
    }
  } else if (text.trim()) {
    turns.push({ role: 'user', text: text.trim() })
  }

  return {
    title,
    cwdHint: '',
    family: 'custom',
    turns,
    coverage: {
      turnCount: turns.length,
      totalTurns: turns.length,
      truncated: false,
      missingAttachments: [],
    },
  }
}

export function parseImportedUpload({ filename = 'upload.json', content = '' }) {
  const raw = String(content || '')
  const bytes = Buffer.byteLength(raw, 'utf8')
  if (bytes === 0) throw Object.assign(new Error('Empty import file'), { statusCode: 400 })
  if (bytes > MAX_IMPORT_UPLOAD_BYTES) {
    throw Object.assign(new Error(`Import file exceeds ${MAX_IMPORT_UPLOAD_BYTES / (1024 * 1024)} MiB limit`), { statusCode: 413 })
  }

  const lower = String(filename || '').toLowerCase()
  const baseTitle = cleanTitle(String(filename || '').replace(/\.(dsh-chat\.json|json|jsonl|md|txt)$/i, ''), '导入对话')

  // 1. Portable JSON bundle (`dsh-fleet-chat.v1`) or generic JSON array of turns
  if (lower.endsWith('.json') || raw.trim().startsWith('{') && !raw.trim().includes('\n{')) {
    let parsed = null
    try { parsed = JSON.parse(raw) } catch {}
    if (parsed && typeof parsed === 'object') {
      if (parsed.schema === PORTABLE_SCHEMA || Array.isArray(parsed.turns)) {
        const turns = (Array.isArray(parsed.turns) ? parsed.turns : [])
          .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && (t.text || t.reasoning))
          .map((t) => ({
            role: t.role,
            text: String(t.text || ''),
            ...(t.reasoning ? { reasoning: String(t.reasoning) } : {}),
            ...(Array.isArray(t.tools) ? { tools: t.tools } : {}),
            ...(t.model ? { model: String(t.model) } : {}),
            ...(t.ts ? { ts: t.ts } : {}),
          }))
        return {
          title: cleanTitle(parsed.title, baseTitle),
          cwdHint: typeof parsed.cwdHint === 'string' ? parsed.cwdHint : '',
          family: parsed.source?.family || 'custom',
          turns,
          coverage: {
            turnCount: turns.length,
            totalTurns: Number(parsed.coverage?.totalTurns) || turns.length,
            truncated: Boolean(parsed.coverage?.omittedTurns > 0),
            missingAttachments: Array.isArray(parsed.coverage?.missingAttachments) ? parsed.coverage.missingAttachments : [],
          },
        }
      }
    }
  }

  // 2. JSONL transcript (auto-detect Claude / Codex / AGY / Pi)
  if (lower.endsWith('.jsonl') || (raw.trim().startsWith('{') && raw.includes('\n'))) {
    const firstLines = raw.split('\n').slice(0, 6).join('\n')
    const family = firstLines.includes('USER_INPUT') || firstLines.includes('PLANNER_RESPONSE')
      ? 'agy'
      : firstLines.includes('session_meta') || firstLines.includes('response_item')
        ? 'codex'
        : firstLines.includes('"isSidechain"') || firstLines.includes('"sessionId"')
          ? 'claude'
          : 'pi'
    const decoded = decodeTranscriptLines(raw, family, { maxTurns: 400 })
    if (decoded.turns.length > 0) {
      const firstUser = decoded.turns.find((t) => t.role === 'user')?.text || ''
      return {
        title: cleanTitle(firstUser, baseTitle),
        cwdHint: '',
        family,
        turns: decoded.turns,
        coverage: {
          turnCount: decoded.turns.length,
          totalTurns: decoded.totalTurns,
          truncated: decoded.truncated,
          missingAttachments: [],
        },
      }
    }
  }

  // 3. Markdown or plain text
  return parseMarkdownConversation(raw, baseTitle)
}

/**
 * Official local AGY handoff via `agy acp` stdio.
 * Step 1: creates a real local AGY conversation (`session/new`) and records its ID.
 * Step 2: ONLY submits `session/prompt` when `submitNow === true` (explicit user action).
 */
export async function sendHandoffToLocalAgy({
  presets = [],
  cwd = process.cwd(),
  handoffText = '',
  taskPrompt = '',
  submitNow = false,
  logger = null,
}) {
  const agy = (presets || []).find((p) => (p.id === 'agy-acp' || p.family === 'agy') && p.installed)
  if (!agy) {
    throw Object.assign(new Error('本机未检测到已安装的 Antigravity (agy) CLI'), { statusCode: 400 })
  }

  const operationId = `agy-handoff-${randomUUID().slice(0, 10)}`
  const client = new AcpClient({
    command: agy.command,
    args: agy.args || ['acp'],
    cwd,
    env: agy.env,
    logger,
  })

  try {
    await client.initialize({ timeoutMs: 15_000 })
    const created = await client.sessionNew({ cwd })
    const conversationId = String(created?.sessionId || '')
    if (!conversationId) throw new Error('AGY ACP did not return a conversationId')

    const cliCommand = `agy --conversation ${conversationId}`
    if (!submitNow) {
      return recordOperationReceipt({
        operationId,
        target: 'agy-acp',
        state: 'created',
        conversationId,
        cwd,
        cliCommand,
        note: '已在本机 AGY 创建空会话；如需立刻执行请在上方勾选「发送并运行」。',
      })
    }

    const promptBody = [
      handoffText,
      taskPrompt ? `\n\n---\n\n${String(taskPrompt).trim()}` : '\n\n---\n\n请基于以上历史上下文待命，并简要确认当前进展与下一步计划。',
    ].filter(Boolean).join('')

    const receipt = recordOperationReceipt({
      operationId,
      target: 'agy-acp',
      state: 'submitted',
      conversationId,
      cwd,
      cliCommand,
    })

    let replyPreview = ''
    client.onUpdate = (params) => {
      const upd = params?.update || params
      if (upd?.sessionUpdate === 'agent_message_chunk' && upd.content?.text) {
        replyPreview = `${replyPreview}${upd.content.text}`.slice(0, 800)
      }
    }

    const promptRes = await client.sessionPrompt({
      sessionId: conversationId,
      prompt: [{ type: 'text', text: promptBody }],
    })

    return recordOperationReceipt({
      ...receipt,
      state: 'completed',
      stopReason: promptRes?.stopReason || 'end_turn',
      replyPreview,
    })
  } finally {
    await client.close().catch(() => {})
  }
}
