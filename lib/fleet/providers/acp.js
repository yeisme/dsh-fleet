/**
 * AcpProvider: zero-dependency ACP (Agent Client Protocol) JSON-RPC 2.0 over stdio runtime provider.
 *
 * Spawns and drives any ACP-compatible agent (`claude-code-acp`, `codex-acp`, `opencode acp`, `dsh acp`, custom ACP
 * agents) and maps its streaming `session/update` notifications and `session/request_permission` requests into
 * contract-valid Fleet Panes, Frames, and Screens.
 *
 * Security & contract invariants:
 *  - Every emitted Pane validates against lib/fleet/contract.schema.json `#/$defs/Pane`.
 *  - Every emitted Frame validates against `#/$defs/Frame`; FramesResponse against `#/$defs/FramesResponse`.
 *  - `answer` enforces `expectRevision` strictly (409 `screen-changed`, never auto-retried).
 *  - Prompt and answer text are NEVER logged or echoed in errors.
 *  - Child processes are always spawned with `shell: false`.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { expandTilde, fleetDataPath } from '../../core/fleet-paths.js'
import { ProcessScheduler } from '../../core/process-scheduler.js'
import { FleetError } from '../errors.js'
import { isStalled } from '../attention.js'
import { AGENT_NAME, clipText, deriveSummary } from '../model.js'
import { POLICIES, writability } from '../writability.js'
import { validateRequest } from '../actions.js'
import { namespacePaneId } from './registry.js'
import { probePresetCapabilities } from '../acp-capabilities.js'
import {
  appendAcpFrame,
  getPersistedAcpSession,
  getSessionFrames as readHistorySessionFrames,
  recordAcpSession,
} from '../acp-history.js'

export const ACP_PROTOCOL_VERSION = 1
export const DEFAULT_MAX_FRAMES = 200
export const DEFAULT_RPC_TIMEOUT_MS = 30_000
export const DEFAULT_LOAD_IDLE_TIMEOUT_MS = 15_000
export const DEFAULT_LOAD_MAX_TIMEOUT_MS = 180_000
export const DEFAULT_LIST_CACHE_TTL_MS = 5 * 60_000
export const DEFAULT_LIST_CACHE_SWR_MS = 30 * 60_000
export const DEFAULT_LIST_ENGINE_TIMEOUT_MS = 8_000
export const DEFAULT_LIST_MAX_PAGES = 20

const SUPPORTED_VERBS = new Set(['prompt', 'answer', 'interrupt'])
const SUMMARY_SOURCES = new Set(['transcript', 'screen', 'none'])
const ID_MAX = 64
const DEFAULT_LIMIT = 80
const MAX_LIMIT = 200
const STOP_KILL_GRACE_MS = 1_500
const MAX_STDERR_TAIL_CHARS = 2048
const MAX_STDERR_DIAG_CHARS = 240

const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const SECRET_PATTERNS = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]'],
  [/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}/g, '[REDACTED]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]'],
  [/(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[REDACTED]'],
]

const NO_CHECKS = Object.freeze({
  gate: 'none',
  startedAt: null,
  durationMs: null,
  baseRevision: null,
  headRevision: null,
  steps: Object.freeze([]),
  failure: null,
})

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const instant = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null)

function clampId(value, fallback) {
  const clean = nonEmpty(value)
  if (!clean) return fallback
  const points = [...clean]
  return points.length <= ID_MAX ? clean : points.slice(0, ID_MAX).join('')
}

function normalizeRawId(id) {
  const clean = nonEmpty(id)
  if (!clean) throw new FleetError('invalid-request', 'ACP session id must be a non-empty string.')
  return clean.startsWith('acp:') ? clean.slice(4) : clean
}

function parseCursor(cursor) {
  if (cursor === undefined || cursor === null) return null
  if (typeof cursor !== 'string' || !/^seq:\d+$/.test(cursor)) {
    throw new FleetError('invalid-request', 'Invalid frames cursor.')
  }
  return Number(cursor.slice(4))
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((item) => extractTextFromContent(item)).filter(Boolean).join('')
  }
  if (!isPlainObject(content)) return ''
  if (typeof content.text === 'string') return content.text
  if (content.content !== undefined) return extractTextFromContent(content.content)
  return ''
}

function formatDiffBlock(block) {
  const path = typeof block.path === 'string' && block.path !== '' ? block.path : 'file'
  const lines = [`**Diff: \`${path}\`**`, '```diff', `--- a/${path}`, `+++ b/${path}`]
  if (typeof block.oldText === 'string' && block.oldText !== '') {
    for (const line of block.oldText.split(/\r?\n/)) lines.push(`-${line}`)
  }
  if (typeof block.newText === 'string' && block.newText !== '') {
    for (const line of block.newText.split(/\r?\n/)) lines.push(`+${line}`)
  }
  lines.push('```')
  return lines.join('\n')
}

function extractDiffMarkdown(content) {
  const blocks = Array.isArray(content) ? content : isPlainObject(content) ? [content] : []
  const formatted = []
  for (const block of blocks) {
    if (!isPlainObject(block)) continue
    if (block.type === 'diff') {
      formatted.push(formatDiffBlock(block))
    }
  }
  return formatted.join('\n\n')
}

function formatPlanMarkdown(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return ''
  const lines = ['### Plan']
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue
    const rawText = entry.title ?? entry.content ?? entry.text
    const text = typeof rawText === 'string' ? rawText.trim() : ''
    if (!text) continue
    const status = normalizePlanStatus(entry.status)
    const mark = status === 'completed' ? 'x' : status === 'in_progress' ? '-' : ' '
    lines.push(`- [${mark}] ${text}`)
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

function mapToolOutcome(status) {
  if (status === 'completed') return 'ok'
  if (status === 'failed' || status === 'error' || status === 'cancelled') return 'error'
  return null
}

function formatPermissionScreen(toolCall, options) {
  const title = nonEmpty(toolCall?.title) ?? nonEmpty(toolCall?.kind) ?? 'Approve tool action'
  const question = /[?？]$/.test(title) ? title : `Allow ${title}?`
  const lines = [question]
  if (Array.isArray(options) && options.length > 0) {
    lines.push('')
    options.forEach((opt, index) => {
      const label = nonEmpty(opt?.name) ?? nonEmpty(opt?.optionId) ?? `Option ${index + 1}`
      const optId = nonEmpty(opt?.optionId)
      lines.push(optId ? `${index + 1}. ${label} [${optId}]` : `${index + 1}. ${label}`)
    })
  }
  return lines.join('\n')
}

function resolvePermissionOutcome(answerText, options) {
  const list = Array.isArray(options) ? options.filter((opt) => isPlainObject(opt) && typeof opt.optionId === 'string') : []
  const trimmed = typeof answerText === 'string' ? answerText.trim() : ''
  const lower = trimmed.toLowerCase()

  if (list.length === 0) {
    return { outcome: 'cancelled' }
  }

  // 1. Exact optionId match (case-insensitive)
  const byId = list.find((opt) => opt.optionId.toLowerCase() === lower)
  if (byId) return { outcome: 'selected', optionId: byId.optionId }

  // 2. 1-based numeric index ("1", "2", ...)
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed) - 1
    if (idx >= 0 && idx < list.length) {
      return { outcome: 'selected', optionId: list[idx].optionId }
    }
  }

  // 3. Exact option name match (case-insensitive)
  const byName = list.find((opt) => typeof opt.name === 'string' && opt.name.trim().toLowerCase() === lower)
  if (byName) return { outcome: 'selected', optionId: byName.optionId }

  // 4. Common affirmative / negative shorthand
  if (['y', 'yes', 'allow', 'approve', 'ok'].includes(lower)) {
    const allowOpt = list.find((opt) => typeof opt.kind === 'string' && opt.kind.startsWith('allow')) ?? list[0]
    return { outcome: 'selected', optionId: allowOpt.optionId }
  }
  if (['n', 'no', 'deny', 'reject', 'cancel'].includes(lower)) {
    const rejectOpt = list.find((opt) => typeof opt.kind === 'string' && opt.kind.startsWith('reject'))
    if (rejectOpt) return { outcome: 'selected', optionId: rejectOpt.optionId }
    return { outcome: 'cancelled' }
  }

  return { outcome: 'cancelled' }
}

function cloneChecks() {
  return { ...NO_CHECKS, steps: [] }
}

function buildUnifiedPatch(path, oldText, newText) {
  const file = nonEmpty(path) ?? 'file'
  const lines = [`--- a/${file}`, `+++ b/${file}`]
  if (typeof oldText === 'string' && oldText !== '') {
    for (const line of oldText.split(/\r?\n/)) lines.push(`-${line}`)
  }
  if (typeof newText === 'string' && newText !== '') {
    for (const line of newText.split(/\r?\n/)) lines.push(`+${line}`)
  }
  return lines.join('\n')
}

function extractStructuredDiff(source, fallbackPath = null) {
  if (typeof source === 'string' && source.trim() !== '') {
    return {
      path: nonEmpty(fallbackPath) ?? 'file',
      oldText: '',
      newText: '',
      patch: source,
    }
  }
  if (Array.isArray(source)) {
    for (const block of source) {
      if (isPlainObject(block) && (block.type === 'diff' || block.oldText !== undefined || block.newText !== undefined || typeof block.patch === 'string' || typeof block.diff === 'string')) {
        const extracted = extractStructuredDiff(block, fallbackPath)
        if (extracted) return extracted
      }
    }
    return null
  }
  if (!isPlainObject(source)) return null
  if (isPlainObject(source.diff)) return extractStructuredDiff(source.diff, source.path ?? fallbackPath)
  const hasDiffFields = source.type === 'diff'
    || source.oldText !== undefined
    || source.newText !== undefined
    || typeof source.patch === 'string'
    || typeof source.diff === 'string'
  if (!hasDiffFields) return null
  const path = nonEmpty(source.path) ?? nonEmpty(fallbackPath) ?? 'file'
  const oldText = typeof source.oldText === 'string' ? source.oldText : ''
  const newText = typeof source.newText === 'string' ? source.newText : ''
  const patch = nonEmpty(source.patch) ?? nonEmpty(source.diff) ?? buildUnifiedPatch(path, oldText, newText)
  return { path, oldText, newText, patch }
}

function normalizePlanStatus(status) {
  const clean = nonEmpty(status)?.toLowerCase().replace(/[\s-]+/g, '_') ?? 'pending'
  if (['completed', 'complete', 'done', 'finished', 'checked'].includes(clean)) return 'completed'
  if (['in_progress', 'inprogress', 'running', 'working', 'active', 'started'].includes(clean)) return 'in_progress'
  return 'pending'
}

function normalizePlanEntry(entry, index = 0) {
  if (!isPlainObject(entry)) return null
  const rawTitle = entry.title ?? entry.content ?? entry.text
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
  if (!title) return null
  const id = nonEmpty(entry.id)
    ?? nonEmpty(entry.taskId)
    ?? nonEmpty(entry.entryId)
    ?? `plan-${index + 1}`
  return {
    id,
    title,
    content: title,
    status: normalizePlanStatus(entry.status),
    priority: nonEmpty(entry.priority) ?? null,
  }
}

function normalizePlanEntries(entries) {
  if (!Array.isArray(entries)) return []
  const out = []
  for (let i = 0; i < entries.length; i += 1) {
    const normalized = normalizePlanEntry(entries[i], i)
    if (normalized) out.push(normalized)
  }
  return out
}

function applySinglePlanOp(currentEntries, opSpec) {
  const entries = currentEntries.map((item) => ({ ...item }))
  if (!isPlainObject(opSpec)) return entries

  const rawOp = nonEmpty(opSpec.op ?? opSpec.operation ?? opSpec.action)?.toLowerCase()
  const op = rawOp ?? (Array.isArray(opSpec.entries) || Array.isArray(opSpec.plan) || Array.isArray(opSpec.steps) ? 'replace' : 'update')

  if (op === 'replace' || op === 'set') {
    return normalizePlanEntries(opSpec.entries ?? opSpec.plan ?? opSpec.steps ?? [])
  }

  if (op === 'add' || op === 'append' || op === 'insert') {
    const incomingList = Array.isArray(opSpec.entries)
      ? opSpec.entries
      : [isPlainObject(opSpec.entry) ? opSpec.entry : (isPlainObject(opSpec.item) ? opSpec.item : (isPlainObject(opSpec.task) ? opSpec.task : opSpec))]
    for (const rawItem of incomingList) {
      const normalized = normalizePlanEntry(rawItem, entries.length)
      if (!normalized) continue
      const existingIdx = entries.findIndex((item) => item.id === normalized.id)
      if (existingIdx !== -1) {
        entries[existingIdx] = normalized
      } else {
        entries.push(normalized)
      }
    }
    return entries
  }

  if (op === 'complete') {
    const targetIds = new Set()
    const singleId = nonEmpty(opSpec.id ?? opSpec.entryId ?? opSpec.taskId ?? opSpec.entry?.id ?? opSpec.item?.id)
    if (singleId) targetIds.add(singleId)
    if (Array.isArray(opSpec.ids)) {
      for (const id of opSpec.ids) {
        const clean = nonEmpty(String(id ?? ''))
        if (clean) targetIds.add(clean)
      }
    }
    const targetTitle = nonEmpty(opSpec.title ?? opSpec.content ?? opSpec.entry?.title ?? opSpec.entry?.content)
    const targetIdx = Number.isInteger(opSpec.index) ? opSpec.index : null

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      if (
        (targetIds.size > 0 && targetIds.has(entry.id))
        || (targetIdx !== null && i === targetIdx)
        || (targetIds.size === 0 && targetIdx === null && targetTitle && (entry.title === targetTitle || entry.content === targetTitle))
      ) {
        entries[i] = { ...entry, status: 'completed' }
      }
    }
    return entries
  }

  if (op === 'remove' || op === 'delete') {
    const targetIds = new Set()
    const singleId = nonEmpty(opSpec.id ?? opSpec.entryId ?? opSpec.taskId ?? opSpec.entry?.id ?? opSpec.item?.id)
    if (singleId) targetIds.add(singleId)
    if (Array.isArray(opSpec.ids)) {
      for (const id of opSpec.ids) {
        const clean = nonEmpty(String(id ?? ''))
        if (clean) targetIds.add(clean)
      }
    }
    const targetIdx = Number.isInteger(opSpec.index) ? opSpec.index : null
    const targetTitle = nonEmpty(opSpec.title ?? opSpec.content)
    return entries.filter((entry, idx) => {
      if (targetIds.size > 0 && targetIds.has(entry.id)) return false
      if (targetIdx !== null && idx === targetIdx) return false
      if (targetIds.size === 0 && targetIdx === null && targetTitle && (entry.title === targetTitle || entry.content === targetTitle)) return false
      return true
    })
  }

  // 'update' | 'patch' | 'set_status'
  const incomingList = Array.isArray(opSpec.entries)
    ? opSpec.entries
    : [isPlainObject(opSpec.entry) ? opSpec.entry : (isPlainObject(opSpec.item) ? opSpec.item : (isPlainObject(opSpec.task) ? opSpec.task : opSpec))]
  for (const rawItem of incomingList) {
    if (!isPlainObject(rawItem)) continue
    const targetId = nonEmpty(rawItem.id ?? rawItem.entryId ?? rawItem.taskId ?? opSpec.id ?? opSpec.entryId ?? opSpec.taskId)
    const targetIdx = Number.isInteger(rawItem.index ?? opSpec.index) ? (rawItem.index ?? opSpec.index) : null
    const rawTitle = nonEmpty(rawItem.title ?? rawItem.content ?? rawItem.text)
    let matchedIdx = -1
    if (targetId) matchedIdx = entries.findIndex((item) => item.id === targetId)
    if (matchedIdx === -1 && targetIdx !== null && targetIdx >= 0 && targetIdx < entries.length) matchedIdx = targetIdx
    if (matchedIdx === -1 && rawTitle) matchedIdx = entries.findIndex((item) => item.title === rawTitle || item.content === rawTitle)

    if (matchedIdx !== -1) {
      const prev = entries[matchedIdx]
      const nextTitle = rawTitle ?? prev.title
      const nextStatus = rawItem.status !== undefined ? normalizePlanStatus(rawItem.status) : prev.status
      const nextPriority = rawItem.priority !== undefined ? (nonEmpty(rawItem.priority) ?? null) : prev.priority
      entries[matchedIdx] = {
        ...prev,
        id: targetId ?? prev.id,
        title: nextTitle,
        content: nextTitle,
        status: nextStatus,
        priority: nextPriority,
      }
    } else if (rawTitle) {
      entries.push({
        id: targetId ?? `plan-${entries.length + 1}`,
        title: rawTitle,
        content: rawTitle,
        status: normalizePlanStatus(rawItem.status),
        priority: nonEmpty(rawItem.priority) ?? null,
      })
    }
  }
  return entries
}

function applyPlanOperations(existingEntries, update) {
  let entries = Array.isArray(existingEntries) ? existingEntries.map((item) => ({ ...item })) : []
  if (!isPlainObject(update)) return entries
  if (Array.isArray(update.operations) && update.operations.length > 0) {
    for (const opSpec of update.operations) {
      entries = applySinglePlanOp(entries, opSpec)
    }
    return entries
  }
  return applySinglePlanOp(entries, update)
}

function normalizeAvailableCommands(commands) {
  if (!Array.isArray(commands)) return []
  const out = []
  const seen = new Set()
  for (const item of commands) {
    if (typeof item === 'string') {
      const name = item.trim().replace(/^\/+/, '')
      if (!name || seen.has(name)) continue
      seen.add(name)
      out.push({ name, description: '' })
      continue
    }
    if (!isPlainObject(item)) continue
    const rawName = nonEmpty(item.name ?? item.command ?? item.id)
    if (!rawName) continue
    const name = rawName.replace(/^\/+/, '')
    if (!name || seen.has(name)) continue
    seen.add(name)
    const entry = {
      name,
      description: nonEmpty(item.description ?? item.summary ?? item.title) ?? '',
    }
    if (item.input !== undefined && item.input !== null) {
      entry.input = structuredClone(item.input)
    }
    if (nonEmpty(item.hint)) entry.hint = nonEmpty(item.hint)
    out.push(entry)
  }
  return out
}

function normalizeAuthMethods(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item === 'string') {
      const id = nonEmpty(item)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ id, name: id, description: '' })
      continue
    }
    if (!isPlainObject(item)) continue
    const id = nonEmpty(item.id ?? item.methodId ?? item.type)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const name = nonEmpty(item.name ?? item.title ?? item.label) ?? id
    const description = nonEmpty(item.description) ?? ''
    const command = nonEmpty(item.command)
      ?? (Array.isArray(item.argv) ? nonEmpty(item.argv.filter((s) => typeof s === 'string').join(' ')) : null)
    const rawEnv = Array.isArray(item.envVars) ? item.envVars : (Array.isArray(item.env) ? item.env : null)
    const envVars = rawEnv
      ? rawEnv.filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim())
      : null
    const url = nonEmpty(item.url ?? item.loginUrl ?? item.authUrl)
    out.push({
      id,
      name,
      description,
      ...(command ? { command } : {}),
      ...(envVars && envVars.length > 0 ? { envVars } : {}),
      ...(url ? { url } : {}),
    })
  }
  return out
}

function normalizeSubagentStatus(status, fallback = 'working') {
  const clean = nonEmpty(status)?.toLowerCase().replace(/[\s-]+/g, '_')
  if (!clean) return fallback
  if (['working', 'running', 'active', 'started', 'in_progress', 'spawning', 'busy'].includes(clean)) return 'working'
  if (['blocked', 'waiting', 'paused', 'needs_input', 'approval'].includes(clean)) return 'blocked'
  if (['done', 'completed', 'complete', 'finished', 'succeeded', 'failed', 'error', 'cancelled', 'canceled', 'stopped'].includes(clean)) return 'done'
  if (['idle', 'ready'].includes(clean)) return 'idle'
  return fallback
}

function buildSubagentPaneId(parentRawId, childId) {
  const cleanChild = String(childId ?? '').trim().replace(/^acp:/i, '') || 'sub'
  const cleanParent = String(parentRawId ?? '').trim().replace(/^acp:/i, '')
  const combined = cleanParent ? `acp:${cleanParent}--sub-${cleanChild}` : `acp:${cleanChild}`
  if ([...combined].length <= ID_MAX) return combined
  const direct = `acp:${cleanChild}`
  if ([...direct].length <= ID_MAX) return direct
  const hash = createHash('sha256').update(`${cleanParent}:${cleanChild}`).digest('hex').slice(0, 8)
  const prefixMax = ID_MAX - 9 // "-" + 8 hex chars
  const head = [...direct].slice(0, prefixMax).join('')
  return `${head}-${hash}`
}

function normalizeElicitationOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return []
  const out = []
  const seen = new Set()
  for (const item of rawOptions) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      const value = String(item)
      if (!value || seen.has(value)) continue
      seen.add(value)
      out.push({ value, label: value })
      continue
    }
    if (!isPlainObject(item)) continue
    const value = item.value !== undefined && item.value !== null
      ? nonEmpty(String(item.value))
      : (nonEmpty(item.id ?? item.optionId ?? item.const ?? item.name) ?? null)
    if (!value || seen.has(value)) continue
    seen.add(value)
    const label = nonEmpty(item.label ?? item.title ?? item.name) ?? value
    const description = nonEmpty(item.description) ?? null
    out.push({ value, label, ...(description ? { description } : {}) })
  }
  return out
}

function normalizeElicitationFields(schema, rawFields) {
  if (Array.isArray(rawFields) && rawFields.length > 0) {
    const out = []
    for (const item of rawFields) {
      if (!isPlainObject(item)) continue
      const name = nonEmpty(item.name ?? item.id ?? item.key)
      if (!name) continue
      const options = normalizeElicitationOptions(item.options ?? item.enum ?? item.choices)
      const type = nonEmpty(item.type) ?? (options.length > 0 ? 'select' : 'string')
      out.push({
        name,
        label: nonEmpty(item.label ?? item.title) ?? name,
        type,
        required: item.required === true,
        description: nonEmpty(item.description) ?? null,
        options,
        default: item.default !== undefined ? item.default : null,
      })
    }
    return out
  }
  if (!isPlainObject(schema?.properties)) return []
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.map(String) : [])
  const out = []
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!isPlainObject(prop)) continue
    let options = []
    if (Array.isArray(prop.enum)) {
      options = prop.enum.map((val, idx) => ({
        value: String(val),
        label: nonEmpty(Array.isArray(prop.enumNames) ? prop.enumNames[idx] : null) ?? String(val),
      }))
    } else if (Array.isArray(prop.oneOf)) {
      options = normalizeElicitationOptions(prop.oneOf)
    } else if (Array.isArray(prop.anyOf)) {
      options = normalizeElicitationOptions(prop.anyOf)
    } else if (Array.isArray(prop.options)) {
      options = normalizeElicitationOptions(prop.options)
    }
    const rawType = Array.isArray(prop.type)
      ? nonEmpty(prop.type.find((t) => t !== 'null'))
      : nonEmpty(prop.type)
    const type = options.length > 0 ? 'select' : (rawType ?? 'string')
    out.push({
      name: key,
      label: nonEmpty(prop.title ?? prop.label) ?? key,
      type,
      required: requiredSet.has(key),
      description: nonEmpty(prop.description) ?? null,
      options,
      default: prop.default !== undefined ? prop.default : null,
    })
  }
  return out
}

function serializePendingElicitation(pending) {
  if (!isPlainObject(pending)) return null
  return {
    requestId: String(pending.requestId),
    title: pending.title ?? '',
    message: pending.message ?? '',
    schema: pending.schema ? structuredClone(pending.schema) : null,
    fields: Array.isArray(pending.fields) ? structuredClone(pending.fields) : [],
    options: Array.isArray(pending.options) ? structuredClone(pending.options) : [],
    createdAt: pending.createdAt ?? null,
  }
}

function formatElicitationScreen(pending) {
  const lines = []
  if (pending.title) lines.push(pending.title)
  if (pending.message && pending.message !== pending.title) lines.push(pending.message)
  if (Array.isArray(pending.fields) && pending.fields.length > 0) {
    lines.push('')
    pending.fields.forEach((field, idx) => {
      const reqTag = field.required ? '*' : ''
      const choices = Array.isArray(field.options) && field.options.length > 0
        ? ` (${field.options.map((o) => o.label).join(' / ')})`
        : ''
      lines.push(`${idx + 1}. ${field.label}${reqTag}${choices}`)
    })
  } else if (Array.isArray(pending.options) && pending.options.length > 0) {
    lines.push('')
    pending.options.forEach((opt, idx) => {
      lines.push(`${idx + 1}. ${opt.label}`)
    })
  }
  return lines.join('\n')
}

function normalizeElicitationAction(raw) {
  const clean = nonEmpty(raw)?.toLowerCase() ?? 'accept'
  if (['accept', 'submit', 'ok', 'approve', 'confirm'].includes(clean)) return 'accept'
  if (['decline', 'skip', 'reject', 'deny'].includes(clean)) return 'decline'
  if (['cancel', 'cancelled', 'canceled', 'dismiss', 'abort'].includes(clean)) return 'cancel'
  return null
}

function normalizePermissionOptions(options) {
  if (!Array.isArray(options)) return []
  return options
    .filter((opt) => isPlainObject(opt) && (nonEmpty(opt.optionId) || nonEmpty(opt.id)))
    .map((opt) => {
      const optionId = nonEmpty(opt.optionId) ?? nonEmpty(opt.id)
      const name = nonEmpty(opt.name) ?? nonEmpty(opt.label) ?? optionId
      return {
        optionId,
        id: optionId,
        name,
        label: name,
        kind: nonEmpty(opt.kind) ?? null,
      }
    })
}

function firstLocationPath(locations) {
  if (!Array.isArray(locations)) return null
  for (const loc of locations) {
    if (isPlainObject(loc) && nonEmpty(loc.path)) return nonEmpty(loc.path)
  }
  return null
}

const CANONICAL_DECISIONS = new Set([
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always',
  'allow',
  'approve',
  'reject',
  'deny',
  'cancel',
  'cancelled',
])

function resolveStructuredPermissionOutcome({ optionId, decision } = {}, options = []) {
  const list = normalizePermissionOptions(options)
  const cleanOptionId = nonEmpty(optionId)
  const rawDecision = nonEmpty(decision)?.toLowerCase() ?? null
  const normalizedDecision = rawDecision ? rawDecision.replace(/-/g, '_') : null

  if (!cleanOptionId && !normalizedDecision) {
    return { ok: false, reason: 'invalid-permission-decision' }
  }
  if (!cleanOptionId && normalizedDecision && !CANONICAL_DECISIONS.has(normalizedDecision)) {
    // Allow matching directly against an optionId passed inside `decision`
    const byDecisionAsId = list.find((opt) => opt.optionId.toLowerCase() === rawDecision)
    if (!byDecisionAsId) {
      return { ok: false, reason: 'invalid-permission-decision' }
    }
    return {
      ok: true,
      rpcOutcome: { outcome: 'selected', optionId: byDecisionAsId.optionId },
      optionId: byDecisionAsId.optionId,
      decision: byDecisionAsId.kind ?? normalizedDecision,
    }
  }

  if (cleanOptionId) {
    const matched = list.find((opt) => opt.optionId.toLowerCase() === cleanOptionId.toLowerCase())
    if (matched) {
      return {
        ok: true,
        rpcOutcome: { outcome: 'selected', optionId: matched.optionId },
        optionId: matched.optionId,
        decision: normalizedDecision ?? matched.kind ?? 'allow_once',
      }
    }
    if (list.length === 0) {
      return {
        ok: true,
        rpcOutcome: { outcome: 'selected', optionId: cleanOptionId },
        optionId: cleanOptionId,
        decision: normalizedDecision ?? 'allow_once',
      }
    }
    return { ok: false, reason: 'invalid-permission-decision' }
  }

  if (normalizedDecision === 'cancel' || normalizedDecision === 'cancelled') {
    return { ok: true, rpcOutcome: { outcome: 'cancelled' }, optionId: null, decision: 'cancelled' }
  }

  if (list.length === 0) {
    const cancelled = normalizedDecision.startsWith('reject') || normalizedDecision === 'deny'
    return {
      ok: true,
      rpcOutcome: cancelled ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: normalizedDecision },
      optionId: cancelled ? null : normalizedDecision,
      decision: normalizedDecision,
    }
  }

  const byExactKind = list.find((opt) => (opt.kind ?? '').toLowerCase().replace(/-/g, '_') === normalizedDecision)
  if (byExactKind) {
    return {
      ok: true,
      rpcOutcome: { outcome: 'selected', optionId: byExactKind.optionId },
      optionId: byExactKind.optionId,
      decision: normalizedDecision,
    }
  }

  const byNormalizedId = list.find((opt) => opt.optionId.toLowerCase().replace(/-/g, '_') === normalizedDecision)
  if (byNormalizedId) {
    return {
      ok: true,
      rpcOutcome: { outcome: 'selected', optionId: byNormalizedId.optionId },
      optionId: byNormalizedId.optionId,
      decision: normalizedDecision,
    }
  }

  if (normalizedDecision === 'allow_always') {
    const alwaysOpt = list.find((opt) => /always/i.test(`${opt.kind ?? ''} ${opt.optionId} ${opt.name}`))
      ?? list.find((opt) => (opt.kind ?? '').startsWith('allow'))
      ?? list[0]
    return {
      ok: true,
      rpcOutcome: { outcome: 'selected', optionId: alwaysOpt.optionId },
      optionId: alwaysOpt.optionId,
      decision: 'allow_always',
    }
  }

  if (normalizedDecision === 'allow_once' || normalizedDecision === 'allow' || normalizedDecision === 'approve') {
    const allowOpt = list.find((opt) => (opt.kind ?? '').startsWith('allow')) ?? list[0]
    return {
      ok: true,
      rpcOutcome: { outcome: 'selected', optionId: allowOpt.optionId },
      optionId: allowOpt.optionId,
      decision: normalizedDecision === 'allow' || normalizedDecision === 'approve' ? 'allow_once' : normalizedDecision,
    }
  }

  if (normalizedDecision === 'reject_once' || normalizedDecision === 'reject_always' || normalizedDecision === 'reject' || normalizedDecision === 'deny') {
    const rejectOpt = list.find((opt) => (opt.kind ?? '').startsWith('reject'))
    if (rejectOpt) {
      return {
        ok: true,
        rpcOutcome: { outcome: 'selected', optionId: rejectOpt.optionId },
        optionId: rejectOpt.optionId,
        decision: normalizedDecision === 'reject' || normalizedDecision === 'deny' ? 'reject_once' : normalizedDecision,
      }
    }
    return {
      ok: true,
      rpcOutcome: { outcome: 'cancelled' },
      optionId: null,
      decision: normalizedDecision === 'reject' || normalizedDecision === 'deny' ? 'reject_once' : normalizedDecision,
    }
  }

  return { ok: false, reason: 'invalid-permission-decision' }
}

/**
 * Pure helper converting raw ACP JSON-RPC notifications/requests (or persisted history entries)
 * into clean normalized structured frames compatible with both Fleet Stage and DSH Native Chat.
 *
 * @param {object} event
 * @param {{ id?: string, seq?: number, at?: number, toolName?: string, path?: string }} [opts]
 * @returns {object | null}
 */
export function normalizeAcpEventToFrame(event, opts = {}) {
  if (!isPlainObject(event)) return null

  const method = nonEmpty(event.method)
  const params = isPlainObject(event.params) ? event.params : null
  const update = isPlainObject(params?.update)
    ? params.update
    : (isPlainObject(event.update) ? event.update : (params ?? event))

  const seq = Number.isInteger(opts.seq) && opts.seq >= 0
    ? opts.seq
    : (Number.isInteger(event.seq) && event.seq >= 0 ? event.seq : (Number.isInteger(update.seq) && update.seq >= 0 ? update.seq : 0))
  const at = instant(opts.at) ?? instant(event.at) ?? instant(update.at) ?? Date.now()
  const isPermissionRpc = method === 'session/request_permission'
    || update.sessionUpdate === 'session/request_permission'
    || event.type === 'session/request_permission'
    || event.kind === 'session/request_permission'
    || event.kind === 'permission_request'
    || event.kind === 'approval'
    || event.type === 'approval'
    || event.type === 'permission_request'

  const baseId = nonEmpty(opts.id)
    ?? (!isPermissionRpc ? (nonEmpty(event.id) ?? nonEmpty(update.id)) : (typeof event.id === 'string' && event.id.startsWith('acp-') ? event.id : null))
    ?? (isPermissionRpc
      ? `acp-perm:${String(event.requestId ?? (method === 'session/request_permission' ? event.id : null) ?? update.requestId ?? seq)}`
      : `acp-f:${seq}`)

  const make = (fields) => ({
    id: baseId,
    seq,
    at,
    role: 'assistant',
    kind: 'text',
    text: '',
    toolName: null,
    toolStatus: null,
    path: null,
    diff: null,
    plan: null,
    permissionRequest: null,
    ...fields,
  })

  if (isPermissionRpc) {
    const existingPerm = isPlainObject(event.permissionRequest)
      ? event.permissionRequest
      : (isPlainObject(update.permissionRequest) ? update.permissionRequest : null)
    const toolCall = isPlainObject(update.toolCall)
      ? update.toolCall
      : (isPlainObject(event.toolCall) ? event.toolCall : null)
    const rawOptions = Array.isArray(update.options)
      ? update.options
      : (Array.isArray(event.options) ? event.options : (Array.isArray(existingPerm?.options) ? existingPerm.options : []))
    const options = normalizePermissionOptions(rawOptions)
    const requestId = existingPerm?.requestId
      ?? event.requestId
      ?? update.requestId
      ?? (method === 'session/request_permission' && (typeof event.id === 'string' || typeof event.id === 'number') ? event.id : null)
      ?? nonEmpty(toolCall?.toolCallId)
      ?? null
    const title = nonEmpty(existingPerm?.title)
      ?? nonEmpty(toolCall?.title)
      ?? nonEmpty(update.title)
      ?? nonEmpty(event.title)
      ?? nonEmpty(toolCall?.kind)
      ?? 'Approve tool action'
    const text = nonEmpty(update.text)
      ?? nonEmpty(event.text)
      ?? nonEmpty(existingPerm?.summary)
      ?? formatPermissionScreen(toolCall ?? { title }, options)
    const command = nonEmpty(existingPerm?.command)
      ?? nonEmpty(toolCall?.rawInput?.command)
      ?? nonEmpty(toolCall?.command)
      ?? nonEmpty(update.command)
      ?? ''
    const path = firstLocationPath(toolCall?.locations)
      ?? nonEmpty(toolCall?.path)
      ?? nonEmpty(update.path)
      ?? nonEmpty(event.path)
      ?? nonEmpty(opts.path)
      ?? null
    const toolName = nonEmpty(event.toolName)
      ?? nonEmpty(toolCall?.title)
      ?? nonEmpty(toolCall?.name)
      ?? nonEmpty(toolCall?.kind)
      ?? nonEmpty(opts.toolName)
      ?? title
    const toolStatus = nonEmpty(event.toolStatus)
      ?? nonEmpty(toolCall?.status)
      ?? (existingPerm?.resolved ? 'resolved' : 'pending')
    return make({
      role: 'system',
      kind: 'permission_request',
      text,
      toolName,
      toolStatus,
      path,
      permissionRequest: {
        requestId,
        id: requestId !== null && requestId !== undefined ? String(requestId) : baseId,
        toolCallId: nonEmpty(existingPerm?.toolCallId) ?? nonEmpty(toolCall?.toolCallId) ?? null,
        title,
        summary: text,
        command,
        kind: nonEmpty(existingPerm?.kind) ?? nonEmpty(toolCall?.kind) ?? null,
        options,
        resolved: Boolean(existingPerm?.resolved ?? event.resolved),
        decision: nonEmpty(existingPerm?.decision) ?? nonEmpty(event.decision) ?? null,
        optionId: nonEmpty(existingPerm?.optionId) ?? nonEmpty(event.optionId) ?? null,
      },
    })
  }

  const rawTag = nonEmpty(update.sessionUpdate)
    ?? nonEmpty(event.sessionUpdate)
    ?? nonEmpty(event.kind)
    ?? nonEmpty(event.type)
    ?? nonEmpty(update.kind)
    ?? nonEmpty(update.type)

  if (!rawTag) return null
  const tag = rawTag.toLowerCase()

  if (tag === 'session') return null

  if (tag === 'agent_thought_chunk' || tag === 'thinking' || tag === 'reasoning' || tag === 'thought') {
    const text = extractTextFromContent(update.content ?? update.text ?? update.thinking ?? update.delta ?? event.text)
    return make({ role: 'assistant', kind: 'thinking', text })
  }

  if (tag === 'user_message' || tag === 'user_message_chunk' || tag === 'user' || tag === 'prompt' || (tag === 'text' && (event.role === 'user' || update.role === 'user'))) {
    const text = extractTextFromContent(update.content ?? update.text ?? event.text)
    return make({ role: 'user', kind: 'user', text })
  }

  if (tag === 'agent_message_chunk' || tag === 'agent_message' || tag === 'assistant' || tag === 'text') {
    const text = extractTextFromContent(update.content ?? update.text ?? update.delta ?? event.text)
    const role = (event.role ?? update.role) === 'system' ? 'system' : 'assistant'
    const diff = extractStructuredDiff(event.diff ?? update.diff ?? update.content, event.path ?? update.path ?? opts.path)
    if (diff && role === 'system' && text.includes('```diff')) {
      return make({ role: 'tool', kind: 'diff', text, path: diff.path, diff })
    }
    return make({
      role,
      kind: 'text',
      text,
      toolName: nonEmpty(event.toolName) ?? null,
      toolStatus: nonEmpty(event.toolStatus) ?? null,
      path: nonEmpty(event.path) ?? null,
    })
  }

  if (tag === 'tool_call') {
    const path = firstLocationPath(update.locations) ?? nonEmpty(update.path) ?? nonEmpty(event.path) ?? nonEmpty(update.rawInput?.path) ?? nonEmpty(opts.path) ?? null
    const diff = extractStructuredDiff(update.diff ?? event.diff ?? update.content, path)
    const toolName = nonEmpty(event.toolName)
      ?? nonEmpty(update.toolName)
      ?? nonEmpty(update.title)
      ?? nonEmpty(update.name)
      ?? nonEmpty(update.kind)
      ?? nonEmpty(opts.toolName)
      ?? nonEmpty(update.toolCallId)
      ?? 'tool'
    const toolStatus = nonEmpty(event.toolStatus) ?? nonEmpty(update.toolStatus) ?? nonEmpty(update.status) ?? 'running'
    const text = nonEmpty(update.title) ?? (extractTextFromContent(update.content ?? update.text) || toolName)
    return make({
      role: 'assistant',
      kind: 'tool_call',
      text,
      toolName,
      toolStatus,
      path: diff?.path ?? path,
      diff,
    })
  }

  if (tag === 'tool_call_update' || tag === 'tool_result' || tag === 'work' || tag === 'tool') {
    const firstRow = Array.isArray(update.rows) && isPlainObject(update.rows[0]) ? update.rows[0] : null
    const path = firstLocationPath(update.locations) ?? nonEmpty(update.path) ?? nonEmpty(event.path) ?? nonEmpty(opts.path) ?? null
    const diff = extractStructuredDiff(update.diff ?? event.diff ?? update.content, path)
    const toolName = nonEmpty(event.toolName)
      ?? nonEmpty(update.toolName)
      ?? nonEmpty(update.title)
      ?? nonEmpty(update.name)
      ?? nonEmpty(opts.toolName)
      ?? nonEmpty(firstRow?.object)
      ?? nonEmpty(firstRow?.verb)
      ?? nonEmpty(update.kind)
      ?? nonEmpty(update.toolCallId)
      ?? 'tool'
    const toolStatus = nonEmpty(event.toolStatus)
      ?? nonEmpty(update.toolStatus)
      ?? nonEmpty(update.status)
      ?? (firstRow?.outcome === 'ok' ? 'completed' : firstRow?.outcome === 'error' ? 'failed' : 'completed')
    const contentText = extractTextFromContent(update.content ?? update.text)
    const text = nonEmpty(contentText)
      ?? nonEmpty(diff?.patch)
      ?? nonEmpty(update.title)
      ?? nonEmpty(update.summary)
      ?? `${toolName}: ${toolStatus}`
    return make({
      role: 'tool',
      kind: 'tool_result',
      text,
      toolName,
      toolStatus,
      path: diff?.path ?? path,
      diff,
    })
  }

  if (tag === 'plan' || tag === 'plan_operation' || tag === 'plan_update') {
    const entries = normalizePlanEntries(update.entries ?? update.plan ?? event.plan ?? update.steps)
    const markdown = entries.length > 0 ? formatPlanMarkdown(entries) : (nonEmpty(update.text) ?? nonEmpty(event.text) ?? '')
    return make({
      role: 'assistant',
      kind: 'plan',
      text: markdown,
      plan: entries,
    })
  }

  if (tag === 'diff') {
    const diff = extractStructuredDiff(update.diff ?? event.diff ?? update.content ?? update, update.path ?? event.path ?? opts.path)
    const path = diff?.path ?? nonEmpty(update.path) ?? nonEmpty(event.path) ?? nonEmpty(opts.path) ?? null
    const text = nonEmpty(update.text)
      ?? nonEmpty(event.text)
      ?? (diff ? formatDiffBlock({ path: diff.path, oldText: diff.oldText, newText: diff.newText }) : '')
    return make({
      role: 'tool',
      kind: 'diff',
      text: diff && !diff.oldText && !diff.newText && diff.patch ? diff.patch : text,
      path,
      diff,
    })
  }

  return null
}

/**
 * Build a bounded L3 handoff summary (6000–8000 chars default) of normalized ACP frames,
 * including touched files and tool calls, for single-shot `pendingHandoffContext` injection.
 */
export function buildResumeSummary(frames, { maxChars = 7000 } = {}) {
  if (!Array.isArray(frames) || frames.length === 0) return ''
  const cap = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 7000
  const files = new Set()
  const tools = new Set()
  const parts = []

  for (const frame of frames) {
    if (!isPlainObject(frame)) continue
    if (typeof frame.path === 'string' && frame.path.trim() !== '') {
      files.add(frame.path.trim())
    }
    if (typeof frame.diff?.path === 'string' && frame.diff.path.trim() !== '') {
      files.add(frame.diff.path.trim())
    }
    if (typeof frame.toolName === 'string' && frame.toolName.trim() !== '') {
      tools.add(frame.toolName.trim())
    }
    if (Array.isArray(frame.tools)) {
      for (const tool of frame.tools) {
        if (typeof tool?.object === 'string' && tool.object.trim() !== '') tools.add(tool.object.trim())
        else if (typeof tool?.verb === 'string' && tool.verb.trim() !== '') tools.add(tool.verb.trim())
      }
    }
  }

  const headerLines = []
  if (files.size > 0) {
    headerLines.push(`Files referenced: ${[...files].slice(0, 30).join(', ')}`)
  }
  if (tools.size > 0) {
    headerLines.push(`Tools used: ${[...tools].slice(0, 20).join(', ')}`)
  }

  for (const frame of frames.slice(-40)) {
    if (!isPlainObject(frame)) continue
    const rawText = typeof frame.text === 'string' ? frame.text.trim() : ''
    if (!rawText) continue
    const kind = String(frame.kind ?? '')
    const role = String(frame.role ?? '')
    const label = kind === 'user' || role === 'user' ? 'User'
      : kind === 'tool_call' || kind === 'tool_result' || kind === 'work' ? `Tool(${frame.toolName || 'tool'})`
        : kind === 'plan' || kind === 'reasoning' || kind === 'thinking' ? 'Plan'
          : kind === 'diff' ? `Diff(${frame.path || 'file'})`
            : kind === 'permission_request' ? 'Permission'
              : 'Assistant'
    parts.push(`${label}: ${rawText.replace(/\s+/g, ' ').slice(0, 400)}`)
  }

  if (parts.length === 0 && headerLines.length === 0) return ''
  const sections = []
  if (headerLines.length > 0) sections.push(headerLines.join('\n'))
  if (parts.length > 0) sections.push(parts.join('\n'))
  const joined = sections.join('\n\n')
  return joined.length <= cap ? joined : joined.slice(0, Math.max(0, cap - 1)) + '…'
}

function sanitizeStderr(text) {
  if (typeof text !== 'string' || text === '') return ''
  let clean = text.replace(ANSI_RE, '')
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    clean = clean.replace(pattern, replacement)
  }
  return clean
}

function appendStderrTail(session, chunk) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '')
  if (!text) return
  const combined = sanitizeStderr((session.stderrTail || '') + text)
  session.stderrTail = combined.length > MAX_STDERR_TAIL_CHARS
    ? combined.slice(-MAX_STDERR_TAIL_CHARS)
    : combined
}

function clampDiagnosticText(text, maxChars = MAX_STDERR_DIAG_CHARS) {
  const clean = sanitizeStderr(String(text ?? '')).replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > maxChars ? `${clean.slice(0, Math.max(0, maxChars - 1))}…` : clean
}

function lastStderrDiagnosticLine(session) {
  const tail = typeof session?.stderrTail === 'string' ? session.stderrTail : ''
  if (!tail) return ''
  const lines = tail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && /[A-Za-z0-9\u4e00-\u9fff]/.test(line))
  if (lines.length === 0) return ''
  const last = lines.at(-1)
  return last.length > MAX_STDERR_DIAG_CHARS ? `${last.slice(0, MAX_STDERR_DIAG_CHARS - 1)}…` : last
}

function findConfigOption(configOptions, target) {
  if (!Array.isArray(configOptions)) return null
  if (target === 'thought_level') {
    return configOptions.find((o) => isPlainObject(o) && o.category === 'thought_level')
      ?? configOptions.find((o) => isPlainObject(o) && ['thought_level', 'reasoning_effort', 'reasoning', 'effort'].includes(String(o.id ?? '').toLowerCase()))
      ?? null
  }
  if (target === 'speed') {
    return configOptions.find((o) => isPlainObject(o) && o.category === 'speed')
      ?? configOptions.find((o) => isPlainObject(o) && ['speed', 'speed_mode', 'execution_speed'].includes(String(o.id ?? '').toLowerCase()))
      ?? null
  }
  return configOptions.find((o) => isPlainObject(o) && o.category === target)
    ?? configOptions.find((o) => isPlainObject(o) && o.id === target)
    ?? null
}

function classifyToolCategory(verb, title, path) {
  const combined = `${String(verb ?? '')} ${String(title ?? '')}`.toLowerCase()
  if (/\b(exec|execute|bash|shell|run|command|terminal|sh|zsh|cmd)\b/.test(combined)) return 'run'
  if (/\b(edit|write|patch|replace|create|delete|remove|rename|move|apply)\b/.test(combined)) return 'edit'
  if (/\b(search|grep|glob|find|ripgrep|rg|fetch|web|browse|lookup)\b/.test(combined)) return 'search'
  if (/\b(read|view|open|cat|inspect|list|ls|stat)\b/.test(combined) || (path && !/\b(tool)\b/.test(combined))) return 'read'
  return 'other'
}

function isAuthRequiredError(error) {
  const code = String(error?.detail?.code ?? error?.code ?? '')
  const msg = String(error?.message ?? '')
  if (code === '-32000') return true
  return /(auth(?:entication)?|unauthenticated|unauthorized|not\s+logged\s+in|api[_\s-]?key|login)/i.test(msg)
}

function findOptionLabel(options, currentValue) {
  if (!Array.isArray(options) || currentValue === undefined || currentValue === null || currentValue === '') return null
  const needle = String(currentValue)
  for (const opt of options) {
    if (!isPlainObject(opt)) continue
    if (opt.value !== undefined && opt.value !== null && String(opt.value) === needle) {
      return nonEmpty(opt.name) ?? nonEmpty(opt.label) ?? null
    }
    if (Array.isArray(opt.options)) {
      const nested = findOptionLabel(opt.options, currentValue)
      if (nested) return nested
    }
  }
  return null
}

function flattenConfigSelectOptions(options, parentGroup = null) {
  if (!Array.isArray(options)) return []
  const out = []
  const seen = new Set()
  const visit = (items, groupName) => {
    for (const item of items) {
      if (!isPlainObject(item)) continue
      if (Array.isArray(item.options)) {
        const nextGroup = nonEmpty(item.name) ?? nonEmpty(item.label) ?? nonEmpty(item.group) ?? groupName
        visit(item.options, nextGroup)
        continue
      }
      const value = item.value !== undefined && item.value !== null ? nonEmpty(String(item.value)) : null
      if (!value || seen.has(value)) continue
      seen.add(value)
      const label = nonEmpty(item.name) ?? nonEmpty(item.label) ?? value
      const description = nonEmpty(item.description) ?? null
      const group = nonEmpty(item.group) ?? groupName ?? null
      out.push({ value, label, description, group })
    }
  }
  visit(options, parentGroup)
  return out
}

function normalizeAvailableModels(models) {
  const list = Array.isArray(models)
    ? models
    : (isPlainObject(models) && Array.isArray(models.availableModels) ? models.availableModels : [])
  const out = []
  const seen = new Set()
  for (const item of list) {
    if (!isPlainObject(item)) continue
    const value = nonEmpty(item.modelId) ?? nonEmpty(item.id) ?? nonEmpty(item.value)
    if (!value || seen.has(value)) continue
    seen.add(value)
    const label = nonEmpty(item.name) ?? nonEmpty(item.label) ?? value
    const description = nonEmpty(item.description) ?? null
    const group = nonEmpty(item.group) ?? nonEmpty(item.provider) ?? null
    out.push({ value, label, description, group })
  }
  return out
}

function normalizeAvailableModes(modes) {
  const list = Array.isArray(modes)
    ? modes
    : (isPlainObject(modes) && Array.isArray(modes.availableModes) ? modes.availableModes : [])
  const out = []
  const seen = new Set()
  for (const item of list) {
    if (!isPlainObject(item)) continue
    const value = nonEmpty(item.id) ?? nonEmpty(item.modeId) ?? nonEmpty(item.value)
    if (!value || seen.has(value)) continue
    seen.add(value)
    const label = nonEmpty(item.name) ?? nonEmpty(item.label) ?? value
    const description = nonEmpty(item.description) ?? null
    const group = nonEmpty(item.group) ?? null
    out.push({ value, label, description, group })
  }
  return out
}

function deriveModelAndMode({ models, modes, configOptions }) {
  const modelOpt = findConfigOption(configOptions, 'model')
  const modeOpt = findConfigOption(configOptions, 'mode')
  const speedOpt = findConfigOption(configOptions, 'speed')

  let model = null
  if (modelOpt) {
    const curVal = modelOpt.currentValue !== undefined && modelOpt.currentValue !== null
      ? nonEmpty(String(modelOpt.currentValue))
      : null
    if (curVal) {
      model = findOptionLabel(modelOpt.options, curVal)
        ?? (isPlainObject(models) && Array.isArray(models.availableModels)
          ? nonEmpty(models.availableModels.find((m) => isPlainObject(m) && (m.modelId === curVal || m.id === curVal))?.name)
          : null)
        ?? curVal
    }
  }
  if (!model && isPlainObject(models)) {
    const curId = nonEmpty(models.currentModelId) ?? nonEmpty(models.current) ?? nonEmpty(models.modelId)
    const avail = Array.isArray(models.availableModels) ? models.availableModels : []
    const matched = curId ? avail.find((m) => isPlainObject(m) && (m.modelId === curId || m.id === curId)) : null
    model = nonEmpty(matched?.name) ?? curId
  }

  let mode = null
  if (modeOpt) {
    const curVal = modeOpt.currentValue !== undefined && modeOpt.currentValue !== null
      ? nonEmpty(String(modeOpt.currentValue))
      : null
    if (curVal) {
      mode = findOptionLabel(modeOpt.options, curVal)
        ?? (isPlainObject(modes) && Array.isArray(modes.availableModes)
          ? nonEmpty(modes.availableModes.find((m) => isPlainObject(m) && (m.id === curVal || m.modeId === curVal))?.name)
          : null)
        ?? curVal
    }
  }
  if (!mode && isPlainObject(modes)) {
    const curId = nonEmpty(modes.currentModeId) ?? nonEmpty(modes.current) ?? nonEmpty(modes.modeId)
    const avail = Array.isArray(modes.availableModes) ? modes.availableModes : []
    const matched = curId ? avail.find((m) => isPlainObject(m) && (m.id === curId || m.modeId === curId)) : null
    mode = nonEmpty(matched?.name) ?? curId
  }

  let speed = null
  if (speedOpt) {
    const curVal = speedOpt.currentValue !== undefined && speedOpt.currentValue !== null
      ? nonEmpty(String(speedOpt.currentValue))
      : null
    if (curVal) {
      speed = findOptionLabel(speedOpt.options, curVal) ?? curVal
    }
  }

  return { model, mode, speed }
}

function extractSessionMeta(result) {
  if (!isPlainObject(result)) return null
  const models = isPlainObject(result.models) || Array.isArray(result.models) ? structuredClone(result.models) : null
  const modes = isPlainObject(result.modes) || Array.isArray(result.modes) ? structuredClone(result.modes) : null
  const configOptions = Array.isArray(result.configOptions) && result.configOptions.length > 0
    ? structuredClone(result.configOptions)
    : null
  if (!models && !modes && !configOptions) return null
  const { model, mode, speed } = deriveModelAndMode({ models, modes, configOptions })
  return { model, mode, speed, models, modes, configOptions }
}

export function buildRuntimePayload(sessionMeta, extras = null) {
  const hasMeta = isPlainObject(sessionMeta)
  const hasExtras = isPlainObject(extras)
  if (!hasMeta && !hasExtras) return null
  const meta = hasMeta ? sessionMeta : {}
  const ext = hasExtras ? extras : {}

  const models = meta.models ? structuredClone(meta.models) : null
  const modes = meta.modes ? structuredClone(meta.modes) : null
  const configOptions = Array.isArray(meta.configOptions)
    ? structuredClone(meta.configOptions)
    : null

  const modelOpt = findConfigOption(configOptions, 'model')
  const modeOpt = findConfigOption(configOptions, 'mode')
  const thoughtOpt = findConfigOption(configOptions, 'thought_level')
  const speedOpt = findConfigOption(configOptions, 'speed')

  const modelConfigId = nonEmpty(modelOpt?.id) ?? null
  const modeConfigId = nonEmpty(modeOpt?.id) ?? null
  const thoughtLevelConfigId = nonEmpty(thoughtOpt?.id) ?? null
  const speedConfigId = nonEmpty(speedOpt?.id) ?? null

  const configModelOptions = modelOpt ? flattenConfigSelectOptions(modelOpt.options) : []
  const legacyModelOptions = normalizeAvailableModels(models)
  const modelOptions = configModelOptions.length > 0 ? configModelOptions : legacyModelOptions

  const configModeOptions = modeOpt ? flattenConfigSelectOptions(modeOpt.options) : []
  const legacyModeOptions = normalizeAvailableModes(modes)
  const modeOptions = configModeOptions.length > 0 ? configModeOptions : legacyModeOptions

  const thoughtLevelOptions = thoughtOpt ? flattenConfigSelectOptions(thoughtOpt.options) : []
  const speedOptions = speedOpt ? flattenConfigSelectOptions(speedOpt.options) : []

  const currentModelId = (modelOpt && modelOpt.currentValue !== undefined && modelOpt.currentValue !== null
    ? nonEmpty(String(modelOpt.currentValue))
    : null)
    ?? (isPlainObject(models)
      ? (nonEmpty(models.currentModelId) ?? nonEmpty(models.current) ?? nonEmpty(models.modelId))
      : null)
    ?? null

  const currentModeId = (modeOpt && modeOpt.currentValue !== undefined && modeOpt.currentValue !== null
    ? nonEmpty(String(modeOpt.currentValue))
    : null)
    ?? (isPlainObject(modes)
      ? (nonEmpty(modes.currentModeId) ?? nonEmpty(modes.current) ?? nonEmpty(modes.modeId))
      : null)
    ?? null

  const currentThoughtLevel = (thoughtOpt && thoughtOpt.currentValue !== undefined && thoughtOpt.currentValue !== null
    ? nonEmpty(String(thoughtOpt.currentValue))
    : null)
    ?? null
  const thoughtLevel = currentThoughtLevel
    ? (findOptionLabel(thoughtOpt?.options, currentThoughtLevel) ?? currentThoughtLevel)
    : null

  const currentSpeed = (speedOpt && speedOpt.currentValue !== undefined && speedOpt.currentValue !== null
    ? nonEmpty(String(speedOpt.currentValue))
    : null)
    ?? nonEmpty(meta.currentSpeed)
    ?? null
  const speed = currentSpeed
    ? (findOptionLabel(speedOpt?.options, currentSpeed) ?? currentSpeed)
    : (nonEmpty(meta.speed) ?? null)

  const derived = deriveModelAndMode({ models, modes, configOptions })

  const payload = {
    model: meta.model ?? derived.model ?? null,
    mode: meta.mode ?? derived.mode ?? null,
    thoughtLevel,
    speed: speed ?? derived.speed ?? null,
    models,
    modes,
    configOptions,
    currentModelId,
    currentModeId,
    currentThoughtLevel,
    currentSpeed,
    modelConfigId,
    modeConfigId,
    thoughtLevelConfigId,
    speedConfigId,
    modelOptions,
    modeOptions,
    thoughtLevelOptions,
    speedOptions,
  }

  const plan = ext.plan ?? meta.plan ?? null
  if (plan !== null && plan !== undefined) {
    payload.plan = structuredClone(plan)
  }
  const availableCommands = ext.availableCommands ?? meta.availableCommands
  if (Array.isArray(availableCommands)) {
    payload.availableCommands = structuredClone(availableCommands)
  }
  const authMethods = ext.authMethods ?? meta.authMethods
  if (Array.isArray(authMethods)) {
    payload.authMethods = structuredClone(authMethods)
  }
  if (typeof ext.authRequired === 'boolean' || typeof meta.authRequired === 'boolean') {
    payload.authRequired = Boolean(ext.authRequired ?? meta.authRequired)
  }
  const pendingElicitation = ext.pendingElicitation ?? meta.pendingElicitation ?? null
  if (pendingElicitation) {
    payload.pendingElicitation = serializePendingElicitation(pendingElicitation)
  }

  return payload
}

function hasSessionCapability(agentCapabilities, name) {
  const cap = agentCapabilities?.sessionCapabilities?.[name]
  return cap === true || isPlainObject(cap)
}

function stripBase64DataUrlPrefix(value) {
  const clean = nonEmpty(value)
  if (!clean) return null
  const match = /^data:[^;]+;base64,(.+)$/i.exec(clean)
  return match ? match[1].trim() : clean
}

export function buildPromptContentBlocks(text, attachments, promptCapabilities = null) {
  const caps = isPlainObject(promptCapabilities) ? promptCapabilities : {}
  const blocks = []
  const hasText = typeof text === 'string' && text.length > 0
  if (hasText) {
    blocks.push({ type: 'text', text })
  }
  const list = Array.isArray(attachments) ? attachments : []
  for (const att of list) {
    if (!isPlainObject(att)) continue
    const kind = (nonEmpty(att.kind) ?? nonEmpty(att.type) ?? '').toLowerCase()
    if (kind === 'image') {
      const base64 = stripBase64DataUrlPrefix(att.base64 ?? att.data)
      const mimeType = nonEmpty(att.mimeType) ?? 'image/png'
      if (caps.image === true && base64) {
        blocks.push({ type: 'image', data: base64, mimeType })
      } else {
        const label = nonEmpty(att.path) ?? nonEmpty(att.name) ?? nonEmpty(att.uri) ?? 'image'
        blocks.push({ type: 'text', text: `[Attached image: ${label} (${mimeType})]` })
      }
      continue
    }
    if (kind === 'file' || kind === 'resource') {
      const rawPath = nonEmpty(att.path)
      const uri = nonEmpty(att.uri) ?? (rawPath ? (rawPath.startsWith('file://') ? rawPath : `file://${rawPath}`) : null)
      const mimeType = nonEmpty(att.mimeType) ?? 'text/plain'
      const fileText = typeof att.text === 'string'
        ? att.text
        : (typeof att.content === 'string' ? att.content : null)
      if (caps.embeddedContext === true && uri && fileText !== null) {
        blocks.push({
          type: 'resource',
          resource: {
            uri,
            mimeType,
            text: fileText,
          },
        })
      } else {
        const label = rawPath ?? uri ?? nonEmpty(att.name) ?? 'file'
        const fallback = fileText !== null
          ? `[Attached file: ${label}]\n${fileText}`
          : `[Attached file: ${label}]`
        blocks.push({ type: 'text', text: fallback })
      }
    }
  }
  if (blocks.length === 0) {
    blocks.push({ type: 'text', text: typeof text === 'string' ? text : '' })
  }
  return blocks
}

function stripCanonicalMeta(event) {
  if (!isPlainObject(event)) return null
  const out = {}
  for (const [key, value] of Object.entries(event)) {
    if (key === '_meta') continue
    out[key] = value
  }
  return structuredClone(out)
}

function projectStructuredFrames(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  const out = []
  for (const ev of events) {
    if (!ev || ev.kind === 'session') continue
    out.push(stripCanonicalMeta(ev))
  }
  return out
}

function projectContractEntries(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  const entries = []
  let openWorkEntry = null
  const rowsByToolCallId = new Map()

  for (const ev of events) {
    if (!ev) continue
    const meta = ev._meta ?? null
    if (meta?.contractHidden === true) continue

    if (ev.kind === 'session') {
      openWorkEntry = null
      entries.push({
        seq: ev.seq,
        frame: {
          kind: 'session',
          id: `f:${ev.seq}`,
          sessionId: meta?.sessionId ?? '',
          cwd: meta?.cwd ?? '',
        },
      })
      continue
    }

    if (ev.kind === 'user') {
      openWorkEntry = null
      entries.push({
        seq: ev.seq,
        frame: {
          kind: 'text',
          id: `f:${ev.seq}`,
          role: 'user',
          text: ev.text ?? '',
          at: ev.at ?? null,
        },
      })
      continue
    }

    if (ev.kind === 'thinking') {
      openWorkEntry = null
      entries.push({
        seq: ev.seq,
        frame: {
          kind: 'reasoning',
          id: `f:${ev.seq}`,
          text: ev.text ?? '',
        },
      })
      continue
    }

    if (ev.kind === 'text') {
      openWorkEntry = null
      entries.push({
        seq: ev.seq,
        frame: {
          kind: 'text',
          id: `f:${ev.seq}`,
          role: ev.role === 'user' || ev.role === 'system' ? ev.role : 'assistant',
          text: ev.text ?? '',
          at: ev.at ?? null,
        },
      })
      continue
    }

    if (ev.kind === 'plan') {
      openWorkEntry = null
      entries.push({
        seq: ev.seq,
        frame: {
          kind: 'text',
          id: `f:${ev.seq}`,
          role: 'system',
          text: ev.text ?? '',
          at: ev.at ?? null,
        },
      })
      continue
    }

    if (ev.kind === 'diff') {
      openWorkEntry = null
      entries.push({
        seq: ev.seq,
        frame: {
          kind: 'text',
          id: `f:${ev.seq}`,
          role: 'system',
          text: meta?.diffMarkdown ?? ev.text ?? '',
          at: ev.at ?? null,
        },
      })
      continue
    }

    if (ev.kind === 'tool_call' || ev.kind === 'tool_result') {
      const work = meta?.work ?? null
      const toolCallId = nonEmpty(work?.toolCallId) ?? ev.id
      const verb = nonEmpty(work?.verb) ?? 'tool'
      const object = nonEmpty(work?.object) ?? nonEmpty(ev.toolName) ?? nonEmpty(ev.path) ?? toolCallId
      const outcome = work && Object.hasOwn(work, 'outcome') ? work.outcome : mapToolOutcome(ev.toolStatus)
      const ms = work && Object.hasOwn(work, 'ms') ? work.ms : null

      const existing = rowsByToolCallId.get(toolCallId)
      if (existing) {
        existing.row.verb = verb
        existing.row.object = object
        existing.row.outcome = outcome
        existing.row.ms = ms
        existing.workEntry.frame.summary = clipText(`${verb} ${object}`)
        continue
      }

      const row = { verb, object, outcome, ms }
      if (!openWorkEntry || entries.at(-1) !== openWorkEntry) {
        const workEntry = {
          seq: ev.seq,
          frame: {
            kind: 'work',
            id: `f:${ev.seq}`,
            summary: clipText(`${verb} ${object}`),
            rows: [row],
            tokens: null,
          },
        }
        entries.push(workEntry)
        openWorkEntry = workEntry
      } else {
        openWorkEntry.frame.rows.push(row)
        openWorkEntry.frame.summary = clipText(`${verb} ${object}`)
      }
      rowsByToolCallId.set(toolCallId, { workEntry: openWorkEntry, row })
    }
  }

  return entries
}

function normalizeRemoteSessionsList(rawList) {
  if (!Array.isArray(rawList)) return []
  const out = []
  for (const item of rawList) {
    if (!isPlainObject(item)) continue
    const sessionId = nonEmpty(item.sessionId) ?? nonEmpty(item.id)
    if (!sessionId) continue
    out.push({
      sessionId,
      cwd: nonEmpty(item.cwd) ?? null,
      title: nonEmpty(item.title) ?? nonEmpty(item.name) ?? sessionId,
      updatedAt: nonEmpty(item.updatedAt) ?? instant(item.updatedAt) ?? null,
      ...(isPlainObject(item._meta) ? { meta: structuredClone(item._meta) } : {}),
    })
  }
  return out
}

export class AcpProvider {
  /**
   * @param {object} [options]
   * @param {string} [options.id='acp']
   * @param {number} [options.maxFrames=200]
   * @param {number} [options.rpcTimeoutMs=30000]
   * @param {() => number} [options.now=Date.now]
   * @param {string | (() => { write?: string, dshPanes?: Set<string> })} [options.policy='all']
   * @param {(entry: { verb: string | null, pane: string | null, ok: boolean, reason: string | null, ms: number }) => void} [options.log]
   * @param {(session: object, frame: object) => void} [options.onFrame]
   * @param {typeof spawn} [options.spawnFn=spawn]
   */
  constructor({
    id = 'acp',
    maxFrames = DEFAULT_MAX_FRAMES,
    rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS,
    now = Date.now,
    policy = 'all',
    log = () => {},
    onFrame = null,
    historyDir = null,
    spawnFn = spawn,
    scheduler = null,
    listCacheTtlMs = DEFAULT_LIST_CACHE_TTL_MS,
    listCacheSwrMs = DEFAULT_LIST_CACHE_SWR_MS,
  } = {}) {
    this.id = id
    this.kind = 'acp'
    this.idPrefix = 'acp:'
    this._maxFrames = Number.isInteger(maxFrames) && maxFrames > 0 ? maxFrames : DEFAULT_MAX_FRAMES
    this._rpcTimeoutMs = Number.isFinite(rpcTimeoutMs) && rpcTimeoutMs > 0 ? Math.floor(rpcTimeoutMs) : DEFAULT_RPC_TIMEOUT_MS
    this._now = now
    this._policy = policy
    this._log = log
    this._hasCustomOnFrame = typeof onFrame === 'function'
    this._onFrame = typeof onFrame === 'function' ? onFrame : () => {}
    this._historyDir = nonEmpty(historyDir)
    this._spawnFn = spawnFn
    this._scheduler = scheduler && typeof scheduler.schedule === 'function' ? scheduler : null
    this._listScheduler = new ProcessScheduler({
      lanes: { 'acp-list': { maxConcurrency: 1, maxQueue: 16 } },
      now,
    })
    this._listCacheTtlMs = Number.isFinite(listCacheTtlMs) && listCacheTtlMs > 0 ? listCacheTtlMs : DEFAULT_LIST_CACHE_TTL_MS
    this._listCacheSwrMs = Number.isFinite(listCacheSwrMs) && listCacheSwrMs > 0 ? listCacheSwrMs : DEFAULT_LIST_CACHE_SWR_MS
    /** @type {Map<string, { value: object, cachedAt: number, refreshing: boolean }>} */
    this._listCache = new Map()

    /** @type {Map<string, object>} keyed by public paneId (`acp:<rawId>`) */
    this._sessions = new Map()
    /** @type {Map<string, Promise<void>>} */
    this._locks = new Map()
    this._events = new EventEmitter()
    this._events.setMaxListeners(0)
  }

  _notify() {
    for (const listener of this._events.listeners('change')) {
      try {
        listener()
      } catch { /* broken listener must not break provider */ }
    }
  }

  _emitLog(entry) {
    try {
      this._log(entry)
    } catch { /* logging must never fail an action */ }
  }

  _resolvePolicy() {
    const value = typeof this._policy === 'function' ? this._policy() : this._policy
    if (typeof value === 'string') {
      return { write: POLICIES.includes(value) ? value : 'read-only', dshPanes: new Set() }
    }
    if (isPlainObject(value)) {
      const write = POLICIES.includes(value.write) ? value.write : 'read-only'
      const dshPanes = value.dshPanes instanceof Set ? value.dshPanes : new Set(Array.isArray(value.dshPanes) ? value.dshPanes : [])
      return { write, dshPanes }
    }
    return { write: 'read-only', dshPanes: new Set() }
  }

  _findSession(id) {
    if (typeof id !== 'string' || id.trim() === '') return null
    const trimmed = id.trim()
    const direct = this._sessions.get(trimmed)
    if (direct) return direct
    const paneId = namespacePaneId(normalizeRawId(trimmed), this.idPrefix)
    return this._sessions.get(paneId) ?? null
  }

  async _withLock(paneId, task) {
    const previous = this._locks.get(paneId) ?? Promise.resolve()
    let release
    const mine = new Promise((resolve) => { release = resolve })
    const tail = previous.then(() => mine)
    this._locks.set(paneId, tail)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (this._locks.get(paneId) === tail) this._locks.delete(paneId)
    }
  }

  onChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('AcpProvider.onChange: listener must be a function')
    this._events.on('change', listener)
    return () => { this._events.off('change', listener) }
  }

  /**
   * Subscribe to normalized real-time ACP stream events for zero-copy consumers (SessionEventMirror, FleetBridgedAgent).
   * Event shape: `{ type, sessionId, rawSessionId, timestamp, data }`
   */
  onStreamEvent(listener) {
    if (typeof listener !== 'function') throw new TypeError('AcpProvider.onStreamEvent: listener must be a function')
    this._events.on('stream-event', listener)
    return () => { this._events.off('stream-event', listener) }
  }

  _emitStreamEvent(session, type, data = {}, timestamp = this._now()) {
    const listeners = this._events.listeners('stream-event')
    if (!listeners.length || !session) return
    const event = {
      type,
      sessionId: session.paneId,
      rawSessionId: session.sessionId ?? session.rawId ?? null,
      timestamp,
      data,
    }
    for (const listener of listeners) {
      try {
        listener(event)
      } catch { /* broken listener must not break provider */ }
    }
  }

  start() {
    // Sessions are attached explicitly via connectSession().
  }

  async stop() {
    const sessions = [...this._sessions.values()]
    await Promise.all(sessions.map((session) => this._terminateSession(session)))
    this._sessions.clear()
    this._notify()
  }

  /**
   * Spawn an ACP agent over stdio (`shell: false`), perform `initialize` (protocolVersion 1) and `session/new`,
   * and register the live session as a Fleet Pane.
   *
   * @param {object} config
   * @param {string} [config.id]
   * @param {string} [config.name]
   * @param {string} config.command
   * @param {string[]} [config.args=[]]
   * @param {string} [config.cwd=process.cwd()]
   * @param {Record<string, string>} [config.env]
   * @param {string} [config.kind='acp']
   * @param {string} [config.display]
   * @param {string} [config.title]
   * @param {string} [config.workspaceId]
   * @param {string} [config.workspaceLabel]
   * @param {string} [config.tabId]
   * @param {string} [config.tabLabel]
   * @returns {Promise<object>} contract-compliant Pane
   */
  async connectSession(config) {
    if (!isPlainObject(config)) {
      throw new FleetError('invalid-request', 'connectSession requires a configuration object.')
    }
    const rawId = normalizeRawId(config.id ?? config.name)
    const paneId = namespacePaneId(rawId, this.idPrefix)
    const command = nonEmpty(config.command)
    if (!command) throw new FleetError('invalid-request', 'ACP session command must be a non-empty string.')
    const args = config.args === undefined ? [] : config.args
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new FleetError('invalid-request', 'ACP session args must be an array of strings.')
    }
    const rawCwd = typeof config.cwd === 'string' && config.cwd.trim() !== '' ? config.cwd.trim() : ''
    const cwd = rawCwd ? expandTilde(rawCwd) : process.cwd()
    let cwdValid = false
    try {
      cwdValid = existsSync(cwd) && statSync(cwd).isDirectory()
    } catch {
      cwdValid = false
    }
    if (!cwdValid) {
      throw new FleetError('invalid-request', `ACP 工作目录不存在或不是有效目录: ${cwd}`)
    }
    const env = isPlainObject(config.env) ? { ...process.env, ...config.env } : process.env

    const existing = this._sessions.get(paneId)
    if (existing) {
      await this._terminateSession(existing)
      this._sessions.delete(paneId)
    }

    const at = this._now()
    const agentKind = nonEmpty(config.kind) ?? 'acp'
    const display = nonEmpty(config.display) ?? nonEmpty(config.name) ?? rawId
    const title = typeof config.title === 'string' ? config.title : display
    const name = typeof config.name === 'string' ? config.name : (AGENT_NAME.test(rawId) ? rawId : null)

    const child = this._spawnFn(command, args, {
      cwd,
      env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const session = {
      rawId,
      paneId,
      child,
      rl: null,
      connected: false,
      interactiveReady: false,
      closing: false,
      nextRpcId: 1,
      pendingRpc: new Map(),
      agentKind,
      presetId: nonEmpty(config.presetId) ?? null,
      agentInfo: null,
      agentCapabilities: null,
      sessionMeta: null,
      stderrTail: '',
      name,
      display,
      title,
      workspaceId: clampId(config.workspaceId, 'acp'),
      workspaceLabel: typeof config.workspaceLabel === 'string' ? config.workspaceLabel : 'ACP Agents',
      tabId: clampId(config.tabId, paneId),
      tabLabel: typeof config.tabLabel === 'string' ? config.tabLabel : display,
      cwd,
      command,
      args: [...args],
      sessionId: null,
      status: 'idle',
      completionSeq: 0,
      stateChangeSeq: 0,
      stateSince: at,
      outputAt: null,
      revision: 1,
      summary: '',
      summarySource: 'none',
      screenText: '',
      pendingPermission: null,
      pendingElicitation: null,
      plan: null,
      availableCommands: [],
      authMethods: [],
      authRequired: false,
      subagents: new Map(),
      activePrompt: null,
      lastSpawnError: null,
      contextSeeded: false,
      contextSummary: '',
      resumedVia: null,
      resumeFallbackReason: null,
      _replayState: null,
      capturedReplayFrames: [],
      // Single canonical normalized event list (unifying legacy `frames` & `structuredFrames`).
      events: [],
      eventSeq: 0,
      droppedFrames: false,
      openStream: null,
      toolCalls: new Map(),
      get frames() { return projectContractEntries(this.events) },
      get structuredFrames() { return projectStructuredFrames(this.events) },
    }

    this._attachProcess(session)

    try {
      const initResult = await this._sendRequest(session, 'initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'dsh-fleet',
          version: '1.0.0',
        },
      }, this._rpcTimeoutMs)

      if (isPlainObject(initResult)) {
        session.agentInfo = isPlainObject(initResult.agentInfo) ? initResult.agentInfo : null
        session.agentCapabilities = isPlainObject(initResult.agentCapabilities) ? initResult.agentCapabilities : null
        session.authMethods = normalizeAuthMethods(initResult.authMethods)
        if (!nonEmpty(config.display) && !nonEmpty(config.name)) {
          const agentLabel = nonEmpty(session.agentInfo?.title) ?? nonEmpty(session.agentInfo?.name)
          if (agentLabel) {
            session.display = agentLabel
            if (config.title === undefined) session.title = agentLabel
            if (config.tabLabel === undefined) session.tabLabel = agentLabel
          }
        }
      }

      let sessionId = null
      let sessionResult = null
      let lastResumeError = null
      const resumeSessionId = nonEmpty(config.resumeSessionId)
      const replayOption = config.replay ?? null
      const allowLoadFallback = replayOption !== 'none'
      const effectiveReplayMode = config.replayMode === 'capture' || config.replayMode === 'suppress'
        ? config.replayMode
        : (Array.isArray(config.restoredFrames) && config.restoredFrames.length > 0 ? 'suppress' : 'capture')

      if (resumeSessionId) {
        const canResume = hasSessionCapability(session.agentCapabilities, 'resume')
        const canLoad = session.agentCapabilities?.loadSession === true

        if (canResume && config.forceLoad !== true) {
          const replayFrom = isPlainObject(replayOption) && nonEmpty(replayOption.from) ? nonEmpty(replayOption.from) : null
          const resumeParams = {
            sessionId: resumeSessionId,
            cwd,
            mcpServers: [],
            ...(replayFrom ? { replayFrom } : {}),
          }
          try {
            const resumeResult = await this._sendRequest(session, 'session/resume', resumeParams, this._rpcTimeoutMs)
            sessionId = nonEmpty(resumeResult?.sessionId) ?? resumeSessionId
            sessionResult = resumeResult
            session.contextSeeded = true
            session.resumedVia = 'session/resume'
          } catch (err) {
            if (isAuthRequiredError(err)) throw err
            // If v2 `replayFrom` was rejected with -32602, retry v1 `session/resume` without `replayFrom`.
            if (replayFrom && String(err?.detail?.code ?? '') === '-32602') {
              try {
                const retryResult = await this._sendRequest(session, 'session/resume', {
                  sessionId: resumeSessionId,
                  cwd,
                  mcpServers: [],
                }, this._rpcTimeoutMs)
                sessionId = nonEmpty(retryResult?.sessionId) ?? resumeSessionId
                sessionResult = retryResult
                session.contextSeeded = true
                session.resumedVia = 'session/resume'
              } catch (retryErr) {
                if (isAuthRequiredError(retryErr)) throw retryErr
                lastResumeError = retryErr
                sessionId = null
                sessionResult = null
              }
            } else {
              lastResumeError = err
              sessionId = null
              sessionResult = null
            }
          }
        }

        if (!sessionId && canLoad && allowLoadFallback) {
          const replayState = {
            active: true,
            mode: effectiveReplayMode,
            capturedEvents: [],
            openStream: null,
            onProgress: null,
          }
          session._replayState = replayState
          try {
            const loadIdleMs = Number.isFinite(config.loadIdleTimeoutMs) && config.loadIdleTimeoutMs > 0
              ? config.loadIdleTimeoutMs
              : DEFAULT_LOAD_IDLE_TIMEOUT_MS
            const loadMaxMs = Number.isFinite(config.loadMaxTimeoutMs) && config.loadMaxTimeoutMs > 0
              ? config.loadMaxTimeoutMs
              : DEFAULT_LOAD_MAX_TIMEOUT_MS
            const loadResult = await this._sendProgressResetRequest(session, 'session/load', {
              sessionId: resumeSessionId,
              cwd,
              mcpServers: [],
            }, {
              idleTimeoutMs: loadIdleMs,
              maxTimeoutMs: loadMaxMs,
              onRegisterReset: (resetFn) => {
                replayState.onProgress = resetFn
              },
            })
            sessionId = nonEmpty(loadResult?.sessionId) ?? resumeSessionId
            sessionResult = loadResult
            session.contextSeeded = true
            session.resumedVia = 'session/load'
          } catch (err) {
            if (isAuthRequiredError(err)) throw err
            lastResumeError = err
            sessionId = null
            sessionResult = null
          } finally {
            replayState.active = false
            this._finalizeReplayCapture(session, replayState)
            session._replayState = null
          }
        }

        if (!sessionId && config.strictResume === true) {
          throw lastResumeError ?? new FleetError('herdr-error', `ACP session "${resumeSessionId}" could not be resumed or loaded.`, { code: '-32601' })
        }
      }

      if (!sessionId) {
        const newResult = await this._sendRequest(session, 'session/new', {
          cwd,
          mcpServers: [],
        }, this._rpcTimeoutMs)
        sessionId = nonEmpty(newResult?.sessionId)
        sessionResult = newResult
        if (config.adapterHookResumed === true) {
          session.resumedVia = 'adapter-hook'
        } else if (resumeSessionId) {
          session.resumeFallbackReason = nonEmpty(lastResumeError?.message) ?? 'resume-unsupported'
          const hasSummary = config.hasSummaryContext === true
            || (Array.isArray(config.restoredFrames) && config.restoredFrames.length > 0)
          session.resumedVia = hasSummary ? 'summary' : 'new'
        } else {
          session.resumedVia = 'new'
        }
      }

      if (!sessionId) {
        throw new FleetError('herdr-error', 'ACP agent did not return a valid sessionId from session/new.')
      }

      session.sessionId = sessionId
      session.sessionMeta = extractSessionMeta(sessionResult)
      session.connected = true
      session.interactiveReady = true
      session.status = 'idle'
      session.stateSince = this._now()
      this._pushSessionEvent(session, { sessionId, cwd, at: session.stateSince })

      if (Array.isArray(config.restoredFrames) && config.restoredFrames.length > 0) {
        this._hydrateSessionFrames(session, config.restoredFrames)
      }

      if (
        session.resumedVia === 'session/load'
        && effectiveReplayMode === 'capture'
        && session.capturedReplayFrames.length > 0
      ) {
        this._commitCapturedReplayFrames(session, session.capturedReplayFrames, {
          persist: config.persistCapturedReplay !== false,
        })
      }

      this._sessions.set(paneId, session)
      this._persistSessionMetadata(session)
      this._emitStreamEvent(session, 'status', {
        status: session.status,
        previousStatus: null,
        stateChangeSeq: session.stateChangeSeq,
        completionSeq: session.completionSeq,
        resumedVia: session.resumedVia,
        ...(session.resumeFallbackReason ? { resumeFallbackReason: session.resumeFallbackReason } : {}),
      }, session.stateSince)
      this._notify()
      const pane = this._toPane(session, this._now())
      Object.defineProperty(pane, 'resumedVia', { value: session.resumedVia, enumerable: false, configurable: true })
      if (session.resumeFallbackReason) {
        Object.defineProperty(pane, 'resumeFallbackReason', { value: session.resumeFallbackReason, enumerable: false, configurable: true })
      }
      return pane
    } catch (error) {
      const spawnCode = typeof session.lastSpawnError?.code === 'string' ? session.lastSpawnError.code : null
      await this._terminateSession(session)
      const diag = lastStderrDiagnosticLine(session)
      const diagSuffix = diag ? ` (${diag})` : ''
      if (spawnCode === 'ENOENT' || spawnCode === 'EACCES') {
        throw new FleetError('herdr-offline', `ACP CLI "${command}" unavailable (${spawnCode}).`, { code: spawnCode })
      }
      if (isAuthRequiredError(error)) {
        const authMethods = Array.isArray(session.authMethods) ? session.authMethods : []
        const baseMsg = nonEmpty(error?.message) ?? 'ACP agent requires authentication.'
        throw new FleetError(
          'herdr-error',
          diag && !baseMsg.includes(diag) ? `${baseMsg}${diagSuffix}` : baseMsg,
          { code: error?.detail?.code ?? '-32000', authRequired: true, authMethods },
        )
      }
      if (error instanceof FleetError) {
        if (diag && !error.message.includes(diag)) {
          throw new FleetError(error.reason, `${error.message}${diagSuffix}`, error.detail)
        }
        throw error
      }
      throw new FleetError('herdr-offline', `Failed to initialize ACP agent session.${diagSuffix}`, spawnCode ? { code: spawnCode } : undefined)
    }
  }

  /**
   * List remote ACP sessions via `session/list` when advertised (`agentCapabilities.sessionCapabilities.list`).
   * Supports `nextCursor` pagination (`paginate: true`), 5m TTL / 30m SWR cache, and concurrency-1 rate limiting
   * via `ProcessScheduler` with an 8s per-engine timeout.
   */
  async listRemoteSessions(config = {}) {
    if (!isPlainObject(config)) {
      throw new FleetError('invalid-request', 'listRemoteSessions requires a configuration object.')
    }
    const rawCwd = typeof config.cwd === 'string' && config.cwd.trim() !== '' ? config.cwd.trim() : ''
    const cwd = rawCwd ? expandTilde(rawCwd) : process.cwd()
    const initialCursor = nonEmpty(config.cursor)
    const paginate = config.paginate === true || config.allPages === true
    const maxPages = Number.isInteger(config.maxPages) && config.maxPages > 0
      ? Math.min(config.maxPages, 100)
      : DEFAULT_LIST_MAX_PAGES
    const timeoutMs = Number.isFinite(config.timeoutMs) && config.timeoutMs > 0
      ? config.timeoutMs
      : DEFAULT_LIST_ENGINE_TIMEOUT_MS
    const refresh = config.refresh === true
    const useCache = config.cache !== false && !initialCursor
    const explicitSession = nonEmpty(config.sessionId) ? this._findSession(config.sessionId) : null
    const command = nonEmpty(config.command)
    const args = Array.isArray(config.args) ? config.args.filter((a) => typeof a === 'string') : []

    const envSig = isPlainObject(config.env)
      ? createHash('sha1').update(JSON.stringify(Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b)))).digest('hex').slice(0, 12)
      : ''
    const cacheKey = `${explicitSession?.paneId ?? command ?? ''}|${JSON.stringify(args)}|${envSig}|${cwd}|${paginate ? 'all' : 'page'}`
    const now = this._now()

    const querySession = async (targetSession) => {
      if (!hasSessionCapability(targetSession.agentCapabilities, 'list')) {
        return {
          ok: true,
          supported: false,
          sessions: [],
          nextCursor: null,
          agentInfo: targetSession.agentInfo ?? null,
        }
      }
      const allSessions = []
      const seenIds = new Set()
      let cursor = initialCursor
      let nextCursor = null
      const pageLimit = paginate ? maxPages : 1
      for (let page = 0; page < pageLimit; page += 1) {
        const params = { cwd, ...(cursor ? { cursor } : {}) }
        const result = await this._sendRequest(targetSession, 'session/list', params, timeoutMs)
        const batch = normalizeRemoteSessionsList(result?.sessions ?? result?.items ?? result)
        for (const item of batch) {
          if (!item?.sessionId || seenIds.has(item.sessionId)) continue
          seenIds.add(item.sessionId)
          allSessions.push(item)
        }
        nextCursor = nonEmpty(result?.nextCursor) ?? null
        if (!paginate || !nextCursor || nextCursor === cursor) break
        cursor = nextCursor
      }
      return {
        ok: true,
        supported: true,
        sessions: allSessions,
        nextCursor: paginate ? nextCursor : nextCursor,
        agentInfo: targetSession.agentInfo ?? null,
      }
    }

    const fetchFresh = async () => {
      if (explicitSession && explicitSession.connected) {
        return await querySession(explicitSession)
      }

      if (command) {
        for (const candidate of this._sessions.values()) {
          if (!candidate.connected) continue
          if (
            candidate.command === command
            && candidate.args.length === args.length
            && candidate.args.every((a, i) => a === args[i])
            && hasSessionCapability(candidate.agentCapabilities, 'list')
          ) {
            return await querySession(candidate)
          }
        }
      }

      if (!command) {
        throw new FleetError('invalid-request', 'ACP command or connected sessionId is required for session/list.')
      }

      let cwdValid = false
      try {
        cwdValid = existsSync(cwd) && statSync(cwd).isDirectory()
      } catch {
        cwdValid = false
      }
      if (!cwdValid) {
        throw new FleetError('invalid-request', `ACP 工作目录不存在或不是有效目录: ${cwd}`)
      }
      const env = isPlainObject(config.env) ? { ...process.env, ...config.env } : process.env

      const runSpawnedList = async () => {
        const child = this._spawnFn(command, args, {
          cwd,
          env,
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
        })

        const tempSession = {
          rawId: 'list-probe',
          paneId: 'acp:list-probe',
          child,
          rl: null,
          connected: false,
          interactiveReady: false,
          closing: false,
          nextRpcId: 1,
          pendingRpc: new Map(),
          agentInfo: null,
          agentCapabilities: null,
          stderrTail: '',
          lastSpawnError: null,
          events: [],
          eventSeq: 0,
          openStream: null,
        }

        this._attachProcess(tempSession)
        try {
          const initResult = await this._sendRequest(tempSession, 'initialize', {
            protocolVersion: ACP_PROTOCOL_VERSION,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            },
            clientInfo: {
              name: 'dsh-fleet',
              version: '1.0.0',
            },
          }, timeoutMs)
          if (isPlainObject(initResult)) {
            tempSession.agentInfo = isPlainObject(initResult.agentInfo) ? initResult.agentInfo : null
            tempSession.agentCapabilities = isPlainObject(initResult.agentCapabilities) ? initResult.agentCapabilities : null
          }
          return await querySession(tempSession)
        } catch (error) {
          const spawnCode = typeof tempSession.lastSpawnError?.code === 'string' ? tempSession.lastSpawnError.code : null
          if (spawnCode === 'ENOENT' || spawnCode === 'EACCES') {
            throw new FleetError('herdr-offline', `ACP CLI "${command}" unavailable (${spawnCode}).`, { code: spawnCode })
          }
          if (error instanceof FleetError) throw error
          const diag = lastStderrDiagnosticLine(tempSession)
          throw new FleetError('herdr-offline', `Failed to list remote ACP sessions.${diag ? ` (${diag})` : ''}`, spawnCode ? { code: spawnCode } : undefined)
        } finally {
          await this._terminateSession(tempSession)
        }
      }

      // Concurrency-1 rate limit via ProcessScheduler (8s timeout per engine)
      const scheduler = this._listScheduler
      return await scheduler.schedule('acp-list', () => runSpawnedList(), {
        priority: 1,
        mutexKey: 'acp-list-global',
        timeoutMs: timeoutMs + 1000,
      })
    }

    if (useCache && !refresh) {
      const cached = this._listCache.get(cacheKey)
      if (cached) {
        const age = now - cached.cachedAt
        if (age <= this._listCacheTtlMs) {
          return { ...cached.value, cached: true, stale: false }
        }
        if (age <= this._listCacheSwrMs) {
          if (!cached.refreshing) {
            cached.refreshing = true
            void fetchFresh()
              .then((fresh) => {
                this._listCache.set(cacheKey, { value: fresh, cachedAt: this._now(), refreshing: false })
              })
              .catch(() => {
                cached.refreshing = false
              })
          }
          return { ...cached.value, cached: true, stale: true }
        }
      }
    }

    const fresh = await fetchFresh()
    if (useCache) {
      this._listCache.set(cacheKey, { value: fresh, cachedAt: this._now(), refreshing: false })
    }
    return { ...fresh, cached: false, stale: false }
  }

  /**
   * Probe an ACP preset or command specification for `initialize` capabilities and cache them.
   */
  async probePreset(presetOrSpec, opts = {}) {
    return await probePresetCapabilities(presetOrSpec, {
      spawnFn: this._spawnFn,
      scheduler: this._scheduler ?? undefined,
      now: this._now,
      ...opts,
    })
  }

  async disconnectSession(id) {
    const session = this._findSession(id)
    if (!session) return false
    this._flushOpenStream(session)
    await this._terminateSession(session)
    this._persistSessionMetadata(session, { status: 'stopped' })
    this._sessions.delete(session.paneId)
    this._notify()
    return true
  }

  _attachProcess(session) {
    const { child } = session

    // Capture a bounded, secret-redacted stderr tail for startup/handshake diagnostics.
    child.stderr?.on('data', (chunk) => {
      appendStderrTail(session, chunk)
    })
    child.stdin?.on('error', () => {})

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    session.rl = rl

    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (!isPlainObject(msg)) return
      this._handleIncomingMessage(session, msg)
    })

    const handleClose = () => {
      const wasConnected = session.connected
      this._flushOpenStream(session)
      session.connected = false
      session.interactiveReady = false
      session.pendingPermission = null
      session.pendingElicitation = null
      session.activePrompt = null
      this._rejectAllPending(session, new FleetError('herdr-offline', 'ACP agent process exited.'))
      if (wasConnected && !session.closing) {
        session.revision += 1
        this._persistSessionMetadata(session, { status: 'stopped' })
        this._emitStreamEvent(session, 'status', {
          status: 'stopped',
          previousStatus: session.status,
          stateChangeSeq: session.stateChangeSeq,
          completionSeq: session.completionSeq,
        })
        this._notify()
      }
    }

    child.on('error', (err) => {
      session.lastSpawnError = err
      handleClose()
    })
    child.on('close', () => {
      handleClose()
    })
  }

  async _terminateSession(session) {
    this._flushOpenStream(session)
    session.closing = true
    session.connected = false
    session.interactiveReady = false
    session.pendingPermission = null
    session.pendingElicitation = null
    session.activePrompt = null
    this._rejectAllPending(session, new FleetError('herdr-offline', 'ACP session stopped.'))

    try { session.rl?.close() } catch { /* ignore */ }
    try { session.child?.stdin?.end() } catch { /* ignore */ }

    const child = session.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return

    await new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        resolve()
      }
      child.once('close', done)
      child.once('exit', done)
      try { child.kill('SIGTERM') } catch { done(); return }
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        done()
      }, STOP_KILL_GRACE_MS)
      killTimer.unref?.()
    })
  }

  _rejectAllPending(session, error) {
    for (const entry of session.pendingRpc.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    session.pendingRpc.clear()
  }

  _writeJsonRpc(session, payload) {
    if (!session.child?.stdin || session.child.stdin.destroyed || !session.child.stdin.writable) {
      throw new FleetError('herdr-offline', 'ACP agent stdin is not writable.')
    }
    session.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  _sendRequest(session, method, params, timeoutMs = null) {
    const id = session.nextRpcId++
    return new Promise((resolve, reject) => {
      let timer = null
      if (timeoutMs !== null && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          session.pendingRpc.delete(id)
          reject(new FleetError('timeout', 'ACP agent did not respond in time.'))
        }, timeoutMs)
        timer.unref?.()
      }
      session.pendingRpc.set(id, { resolve, reject, timer })
      try {
        this._writeJsonRpc(session, { jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        session.pendingRpc.delete(id)
        reject(error)
      }
    })
  }

  /**
   * Send a JSON-RPC request whose idle timeout resets on every progress notification (e.g., `session/update`
   * during `session/load`), bounded by a hard maximum timeout cap.
   */
  _sendProgressResetRequest(session, method, params, {
    idleTimeoutMs = DEFAULT_LOAD_IDLE_TIMEOUT_MS,
    maxTimeoutMs = DEFAULT_LOAD_MAX_TIMEOUT_MS,
    onRegisterReset = null,
  } = {}) {
    const id = session.nextRpcId++
    const idleMs = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 ? idleTimeoutMs : DEFAULT_LOAD_IDLE_TIMEOUT_MS
    const maxMs = Number.isFinite(maxTimeoutMs) && maxTimeoutMs > 0 ? Math.max(idleMs, maxTimeoutMs) : DEFAULT_LOAD_MAX_TIMEOUT_MS
    return new Promise((resolve, reject) => {
      let idleTimer = null
      let hardTimer = null
      let settled = false

      const clearAll = () => {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null }
      }

      const failTimeout = (message) => {
        if (settled) return
        settled = true
        clearAll()
        session.pendingRpc.delete(id)
        reject(new FleetError('timeout', message))
      }

      const armIdleTimer = () => {
        if (settled) return
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          failTimeout(`ACP ${method} timed out after ${idleMs}ms without progress.`)
        }, idleMs)
        idleTimer.unref?.()
      }

      hardTimer = setTimeout(() => {
        failTimeout(`ACP ${method} exceeded hard timeout cap of ${maxMs}ms.`)
      }, maxMs)
      hardTimer.unref?.()
      armIdleTimer()

      if (typeof onRegisterReset === 'function') {
        try { onRegisterReset(armIdleTimer) } catch { /* ignore */ }
      }

      session.pendingRpc.set(id, {
        resolve: (value) => {
          if (settled) return
          settled = true
          clearAll()
          resolve(value)
        },
        reject: (err) => {
          if (settled) return
          settled = true
          clearAll()
          reject(err)
        },
        timer: idleTimer,
        clearTimers: clearAll,
      })

      try {
        this._writeJsonRpc(session, { jsonrpc: '2.0', id, method, params })
      } catch (error) {
        settled = true
        clearAll()
        session.pendingRpc.delete(id)
        reject(error)
      }
    })
  }

  _sendNotification(session, method, params) {
    this._writeJsonRpc(session, { jsonrpc: '2.0', method, params })
  }

  _sendResponse(session, id, result) {
    this._writeJsonRpc(session, { jsonrpc: '2.0', id, result })
  }

  _sendErrorResponse(session, id, code, message) {
    this._writeJsonRpc(session, { jsonrpc: '2.0', id, error: { code, message } })
  }

  _handleIncomingMessage(session, msg) {
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined && msg.id !== null
    const hasMethod = typeof msg.method === 'string'

    if (hasId && !hasMethod) {
      const pending = session.pendingRpc.get(msg.id)
      if (!pending) return
      session.pendingRpc.delete(msg.id)
      if (typeof pending.clearTimers === 'function') pending.clearTimers()
      else clearTimeout(pending.timer)
      if (msg.error !== undefined) {
        const code = typeof msg.error?.code === 'number' || typeof msg.error?.code === 'string'
          ? String(msg.error.code)
          : 'rpc_error'
        const baseMsg = typeof msg.error === 'string'
          ? msg.error
          : (typeof msg.error?.message === 'string' ? msg.error.message : '')
        const detailMsg = isPlainObject(msg.error?.data)
          ? (typeof msg.error.data.details === 'string'
            ? msg.error.data.details
            : (typeof msg.error.data.message === 'string' ? msg.error.data.message : ''))
          : (typeof msg.error?.data === 'string' ? msg.error.data : '')
        const combinedMsg = baseMsg && detailMsg && !baseMsg.includes(detailMsg)
          ? `${baseMsg} (${detailMsg})`
          : (baseMsg || detailMsg)
        const rpcMsg = clampDiagnosticText(combinedMsg, MAX_STDERR_DIAG_CHARS)
        const errorText = rpcMsg ? `ACP agent returned an error: ${rpcMsg}` : 'ACP agent returned an error.'
        pending.reject(new FleetError('herdr-error', errorText, { code }))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    if (hasMethod && !hasId) {
      if (msg.method === 'session/update') {
        this._handleSessionUpdate(session, msg.params)
      }
      return
    }

    if (hasMethod && hasId) {
      if (msg.method === 'session/request_permission') {
        this._handlePermissionRequest(session, msg.id, msg.params)
      } else if (msg.method === 'elicitation/create' || msg.method === 'session/request_elicitation') {
        this._handleElicitationRequest(session, msg.id, msg.params)
      } else {
        try {
          this._sendErrorResponse(session, msg.id, -32601, 'Method not found')
        } catch { /* ignore */ }
      }
    }
  }

  _persistSessionMetadata(session, overrides = {}) {
    if (!this._historyDir || !session) return
    try {
      recordAcpSession({
        id: session.paneId,
        name: session.display,
        title: session.title,
        agentKind: session.agentKind,
        presetId: session.presetId,
        acpSessionId: session.sessionId,
        argv: [session.command, ...(session.args ?? [])].filter(Boolean),
        command: session.command,
        args: session.args ?? [],
        cwd: session.cwd,
        status: session.status,
        lastSummary: session.summary,
        ...overrides,
      }, { historyDir: this._historyDir })
    } catch { /* persistence must never break live ACP session */ }
  }

  _persistCanonicalEvent(session, event) {
    if (!session || !event || event.kind === 'session') return
    const payload = stripCanonicalMeta(event)
    if (!payload) return
    if (this._historyDir) {
      try {
        appendAcpFrame(session.paneId, payload, { historyDir: this._historyDir })
      } catch { /* persistence must never break ACP */ }
      return
    }
    if (this._hasCustomOnFrame) {
      try {
        this._onFrame(session, payload)
      } catch { /* persistence hooks must not break ACP */ }
    }
  }

  _trimEvents(session) {
    if (session.events.length > this._maxFrames) {
      const removed = session.events.splice(0, session.events.length - this._maxFrames)
      session.droppedFrames = true
      if (session.openStream && removed.includes(session.openStream.event)) {
        session.openStream = null
      }
    }
  }

  _flushOpenStream(session) {
    const open = session?.openStream
    if (!open) return
    session.openStream = null
    if (open.persisted) return
    open.persisted = true
    this._persistCanonicalEvent(session, open.event)
  }

  _closeOpenStreams(session, { keepKind = null, keepRole = null } = {}) {
    const open = session?.openStream
    if (!open) return
    if (keepKind && open.kind === keepKind && (!keepRole || open.role === keepRole)) return
    this._flushOpenStream(session)
  }

  _pushSessionEvent(session, { sessionId, cwd, at }) {
    const seq = session.eventSeq + 1
    session.eventSeq = seq
    const event = {
      id: `acp-f:${seq}`,
      seq,
      at,
      role: 'system',
      kind: 'session',
      text: '',
      toolName: null,
      toolStatus: null,
      path: null,
      diff: null,
      plan: null,
      permissionRequest: null,
      _meta: { sessionId, cwd },
    }
    session.events.push(event)
    this._trimEvents(session)
    return event
  }

  _recordStreamingChunk(session, rawEvent, at) {
    const normalized = normalizeAcpEventToFrame(rawEvent, { seq: session.eventSeq + 1, at })
    if (!normalized || !normalized.text) return null
    const open = session.openStream
    if (
      open
      && open.kind === normalized.kind
      && open.role === normalized.role
      && session.events.at(-1) === open.event
    ) {
      open.event.text += normalized.text
      open.event.at = at
      return open.event
    }
    this._flushOpenStream(session)
    const seq = session.eventSeq + 1
    session.eventSeq = seq
    const event = { ...normalized, id: `acp-f:${seq}`, seq, at }
    session.events.push(event)
    this._trimEvents(session)
    session.openStream = { kind: event.kind, role: event.role, event, persisted: false }
    return event
  }

  _recordCanonicalEvent(session, rawEvent, opts = {}) {
    this._flushOpenStream(session)
    const seq = session.eventSeq + 1
    const at = opts.at ?? this._now()
    const normalized = normalizeAcpEventToFrame(rawEvent, { ...opts, seq, at })
    if (!normalized) return null
    session.eventSeq = seq
    const frameId = opts.id
      ?? (normalized.kind === 'permission_request' && normalized.permissionRequest?.requestId !== null
        ? `acp-perm:${String(normalized.permissionRequest.requestId)}:${seq}`
        : `acp-f:${seq}`)
    const meta = opts._meta ? { ...opts._meta } : null
    const event = {
      ...normalized,
      id: frameId,
      seq,
      at,
      ...(meta ? { _meta: meta } : {}),
    }
    session.events.push(event)
    this._trimEvents(session)
    this._persistCanonicalEvent(session, event)
    return event
  }

  _recordPermissionDecisionFrame(session, { pending, requestId, optionId, decision, outcome, at }) {
    const matchId = String(requestId ?? pending?.rpcId ?? '')
    for (let i = session.events.length - 1; i >= 0; i -= 1) {
      const candidate = session.events[i]
      if (candidate?.kind === 'permission_request' && candidate.permissionRequest) {
        const candidateReqId = String(candidate.permissionRequest.requestId ?? '')
        if (!matchId || candidateReqId === matchId || candidate.id === pending?.frameId) {
          candidate.permissionRequest.resolved = true
          candidate.permissionRequest.decision = decision
          candidate.permissionRequest.optionId = optionId
          candidate.toolStatus = outcome === 'cancelled' || String(decision).startsWith('reject') ? 'rejected' : 'approved'
          break
        }
      }
    }
    const toolTitle = nonEmpty(pending?.toolCall?.title) ?? nonEmpty(pending?.toolCall?.kind) ?? 'tool action'
    const rejected = outcome === 'cancelled' || String(decision).startsWith('reject') || decision === 'deny'
    const path = firstLocationPath(pending?.toolCall?.locations) ?? nonEmpty(pending?.toolCall?.path) ?? null
    this._flushOpenStream(session)
    const seq = session.eventSeq + 1
    session.eventSeq = seq
    const event = {
      id: `acp-f:${seq}`,
      seq,
      at,
      role: 'system',
      kind: 'text',
      text: `Permission ${decision}${optionId ? ` (${optionId})` : ''}: ${toolTitle}`,
      toolName: toolTitle,
      toolStatus: rejected ? 'rejected' : 'approved',
      path,
      diff: null,
      plan: null,
      permissionRequest: null,
      permissionDecision: {
        requestId: matchId || null,
        optionId: optionId ?? null,
        decision,
        outcome,
        resolved: true,
      },
      _meta: { contractHidden: true },
    }
    session.events.push(event)
    this._trimEvents(session)
    this._persistCanonicalEvent(session, event)
    return stripCanonicalMeta(event)
  }

  _hydrateSessionFrames(session, rawFrames) {
    if (!session || !Array.isArray(rawFrames) || rawFrames.length === 0) return []
    const existingById = new Map(session.events.map((event) => [event.id, event]))
    const combined = []
    let maxSeq = session.eventSeq
    let idx = 0
    for (const raw of rawFrames) {
      idx += 1
      const normalized = normalizeAcpEventToFrame(raw, { seq: Number.isInteger(raw?.seq) && raw.seq > 0 ? raw.seq : idx })
      if (!normalized) continue
      const seq = Math.max(normalized.seq || 0, idx)
      maxSeq = Math.max(maxSeq, seq)
      const hydrated = {
        ...normalized,
        seq,
        id: nonEmpty(normalized.id) ?? `acp-f:${seq}`,
        _meta: {
          hydrated: true,
          contractHidden: normalized.kind === 'permission_request' || Boolean(raw?.permissionDecision),
        },
      }
      if (!existingById.has(hydrated.id)) {
        combined.push(hydrated)
        existingById.set(hydrated.id, hydrated)
      }
    }
    session.events = [...combined, ...session.events].slice(-this._maxFrames)
    session.eventSeq = Math.max(maxSeq, session.events.length)
    if (!session.summary) {
      const lastText = [...session.events].reverse().find((frame) => typeof frame.text === 'string' && frame.text.trim() !== '')
      if (lastText) {
        session.summary = clipText(lastText.text)
        session.summarySource = 'transcript'
      }
    }
    return projectStructuredFrames(session.events)
  }

  _refreshSummary(session) {
    const effectiveStatus = session.status === 'idle' || session.status === 'unknown' ? 'done' : session.status
    const contractFrames = projectContractEntries(session.events).map((entry) => entry.frame)
    const derived = deriveSummary({
      status: effectiveStatus,
      frames: contractFrames,
      screenText: session.screenText,
    })
    if (derived.text !== '') {
      session.summary = derived.text
      session.summarySource = derived.source
    }
  }

  _setStatus(session, nextStatus, at) {
    if (session.status !== nextStatus) {
      const previousStatus = session.status
      session.status = nextStatus
      session.stateChangeSeq += 1
      session.stateSince = at
      if (nextStatus === 'done') session.completionSeq += 1
      this._emitStreamEvent(session, 'status', {
        status: nextStatus,
        previousStatus,
        stateChangeSeq: session.stateChangeSeq,
        completionSeq: session.completionSeq,
      }, at)
    }
  }

  _captureReplayUpdate(replayState, params, at) {
    if (!replayState || !isPlainObject(params)) return
    const update = isPlainObject(params.update) ? params.update : params
    const kind = update.sessionUpdate
    if (typeof kind !== 'string') return

    const flushReplayOpen = () => {
      if (replayState.openStream) {
        replayState.capturedEvents.push(replayState.openStream.event)
        replayState.openStream = null
      }
    }

    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const normalized = normalizeAcpEventToFrame({ method: 'session/update', params }, { seq: replayState.capturedEvents.length + 1, at })
      if (!normalized || !normalized.text) return
      const open = replayState.openStream
      if (open && open.kind === normalized.kind && open.role === normalized.role) {
        open.event.text += normalized.text
        open.event.at = at
        return
      }
      flushReplayOpen()
      replayState.openStream = {
        kind: normalized.kind,
        role: normalized.role,
        event: { ...normalized, at },
      }
      return
    }

    flushReplayOpen()
    const normalized = normalizeAcpEventToFrame({ method: 'session/update', params }, { seq: replayState.capturedEvents.length + 1, at })
    if (normalized) {
      replayState.capturedEvents.push({ ...normalized, at })
    }
  }

  _finalizeReplayCapture(session, replayState) {
    if (!replayState) return
    if (replayState.openStream) {
      replayState.capturedEvents.push(replayState.openStream.event)
      replayState.openStream = null
    }
    if (replayState.mode === 'capture' && replayState.capturedEvents.length > 0) {
      session.capturedReplayFrames = replayState.capturedEvents.map((ev, idx) => {
        const seq = idx + 1
        return {
          ...ev,
          seq,
          id: nonEmpty(ev.id) ?? `acp-replay:${seq}`,
        }
      })
    } else {
      session.capturedReplayFrames = []
    }
  }

  _commitCapturedReplayFrames(session, capturedFrames, { persist = true } = {}) {
    if (!session || !Array.isArray(capturedFrames) || capturedFrames.length === 0) return []
    const existingById = new Map(session.events.map((ev) => [ev.id, ev]))
    const committed = []
    for (const raw of capturedFrames) {
      const seq = session.eventSeq + 1
      const id = `acp-f:${seq}`
      if (existingById.has(id)) continue
      session.eventSeq = seq
      const event = {
        ...raw,
        id,
        seq,
        _meta: { ...(isPlainObject(raw._meta) ? raw._meta : {}), replayed: true },
      }
      session.events.push(event)
      existingById.set(id, event)
      committed.push(event)
      if (persist) {
        this._persistCanonicalEvent(session, event)
      }
    }
    this._trimEvents(session)
    this._refreshSummary(session)
    return committed
  }

  _handleSessionUpdate(session, params) {
    if (!isPlainObject(params)) return
    const update = isPlainObject(params.update) ? params.update : params
    const kind = update.sessionUpdate
    if (typeof kind !== 'string') return

    const at = this._now()

    // R5: Intercept `session/update` notifications emitted during `session/load` replay.
    if (session._replayState?.active) {
      try { session._replayState.onProgress?.() } catch { /* ignore */ }
      if (session._replayState.mode === 'suppress') {
        return
      }
      if (session._replayState.mode === 'capture') {
        this._captureReplayUpdate(session._replayState, params, at)
        return
      }
    }

    switch (kind) {
      case 'agent_message_chunk': {
        const chunk = extractTextFromContent(update.content ?? update.text)
        if (chunk === '') return
        this._closeOpenStreams(session, { keepKind: 'text', keepRole: 'assistant' })
        const event = this._recordStreamingChunk(session, { method: 'session/update', params }, at)
        session.outputAt = at
        session.revision += 1
        this._refreshSummary(session)
        this._emitStreamEvent(session, 'text-delta', {
          text: chunk,
          delta: chunk,
          fullText: event?.text ?? chunk,
          frameId: event?.id ?? null,
          seq: event?.seq ?? null,
        }, at)
        this._notify()
        return
      }

      case 'agent_thought_chunk': {
        const chunk = extractTextFromContent(update.content ?? update.text)
        if (chunk === '') return
        this._closeOpenStreams(session, { keepKind: 'thinking' })
        const event = this._recordStreamingChunk(session, { method: 'session/update', params }, at)
        session.outputAt = at
        session.revision += 1
        this._emitStreamEvent(session, 'reasoning-delta', {
          text: chunk,
          delta: chunk,
          fullText: event?.text ?? chunk,
          frameId: event?.id ?? null,
          seq: event?.seq ?? null,
        }, at)
        this._notify()
        return
      }

      case 'user_message':
      case 'user_message_chunk': {
        const text = extractTextFromContent(update.content ?? update.text)
        if (text === '') return
        this._closeOpenStreams(session)
        const event = this._recordCanonicalEvent(session, { method: 'session/update', params }, { at })
        session.outputAt = at
        session.revision += 1
        this._emitStreamEvent(session, 'user-message', {
          id: event?.id ?? null,
          text,
          frameId: event?.id ?? null,
          seq: event?.seq ?? null,
        }, at)
        this._notify()
        return
      }

      case 'tool_call':
      case 'tool_call_update': {
        this._closeOpenStreams(session)
        const toolCallId = nonEmpty(update.toolCallId) ?? `tool-${session.eventSeq + 1}`
        const existing = session.toolCalls.get(toolCallId)
        const verb = nonEmpty(update.kind) ?? existing?.verb ?? 'tool'
        const locationPath = Array.isArray(update.locations) && isPlainObject(update.locations[0])
          ? nonEmpty(update.locations[0].path)
          : null
        const object = nonEmpty(update.title) ?? locationPath ?? existing?.object ?? toolCallId
        const outcome = update.status !== undefined ? mapToolOutcome(update.status) : (existing?.outcome ?? null)

        let tracked
        if (existing) {
          existing.verb = verb
          existing.object = object
          existing.outcome = outcome
          if (locationPath && !existing.path) existing.path = locationPath
          if (outcome !== null && existing.ms === null) {
            existing.ms = Math.max(0, at - existing.startedAt)
          }
          tracked = existing
        } else {
          tracked = {
            toolCallId,
            verb,
            object,
            path: locationPath,
            outcome,
            startedAt: at,
            ms: outcome !== null ? 0 : null,
          }
          session.toolCalls.set(toolCallId, tracked)
        }

        const toolCategory = classifyToolCategory(tracked.verb, tracked.object, tracked.path ?? locationPath)
        tracked.toolCategory = toolCategory

        const event = this._recordCanonicalEvent(session, { method: 'session/update', params }, {
          at,
          toolName: tracked.object ?? object,
          path: tracked.path ?? locationPath,
          durationMs: tracked.ms,
          toolCategory,
          _meta: {
            work: {
              toolCallId: tracked.toolCallId,
              verb: tracked.verb,
              object: tracked.object,
              outcome: tracked.outcome,
              ms: tracked.ms,
              toolCategory,
            },
          },
        })

        const diffMarkdown = extractDiffMarkdown(update.content)
        let structuredDiff = null
        if (diffMarkdown !== '') {
          structuredDiff = extractStructuredDiff(update.content, tracked.path ?? locationPath)
          if (structuredDiff) {
            this._recordCanonicalEvent(session, {
              sessionUpdate: 'diff',
              path: structuredDiff.path,
              oldText: structuredDiff.oldText,
              newText: structuredDiff.newText,
              patch: structuredDiff.patch,
            }, {
              at,
              _meta: { diffMarkdown },
            })
          }
        }

        session.outputAt = at
        session.revision += 1
        this._refreshSummary(session)
        this._emitStreamEvent(
          session,
          kind === 'tool_call' ? 'tool-call' : 'tool-result',
          {
            toolCallId: tracked.toolCallId,
            toolName: tracked.object ?? object,
            kind: tracked.verb,
            status: event?.toolStatus ?? update.status ?? null,
            toolStatus: event?.toolStatus ?? update.status ?? null,
            outcome: tracked.outcome,
            ms: tracked.ms,
            durationMs: tracked.ms,
            toolCategory,
            path: tracked.path ?? locationPath,
            rawInput: update.rawInput ?? null,
            text: event?.text ?? null,
            diff: structuredDiff,
            frameId: event?.id ?? null,
            seq: event?.seq ?? null,
          },
          at,
        )
        this._notify()
        return
      }

      case 'diff': {
        const structuredDiff = extractStructuredDiff(update.diff ?? update.content ?? update, update.path)
        if (!structuredDiff) return
        this._closeOpenStreams(session)
        const markdown = structuredDiff.oldText || structuredDiff.newText
          ? formatDiffBlock(structuredDiff)
          : structuredDiff.patch
        const event = this._recordCanonicalEvent(session, { method: 'session/update', params }, {
          at,
          _meta: { diffMarkdown: markdown },
        })
        session.outputAt = at
        session.revision += 1
        this._emitStreamEvent(session, 'tool-result', {
          toolCallId: null,
          toolName: structuredDiff.path ?? 'diff',
          status: 'completed',
          outcome: 'ok',
          path: structuredDiff.path,
          diff: structuredDiff,
          frameId: event?.id ?? null,
          seq: event?.seq ?? null,
        }, at)
        this._notify()
        return
      }

      case 'plan':
      case 'plan_operation':
      case 'plan_update': {
        const prevEntries = Array.isArray(session.plan?.entries) ? session.plan.entries : []
        const explicitOp = nonEmpty(update.op ?? update.operation ?? update.action)?.toLowerCase() ?? null
        const effectiveUpdate = kind === 'plan' && !explicitOp
          ? { ...update, op: 'replace' }
          : update
        const entries = applyPlanOperations(prevEntries, effectiveUpdate)
        const op = kind === 'plan' && !explicitOp ? 'replace' : (explicitOp ?? 'update')
        if (entries.length === 0 && prevEntries.length === 0 && op !== 'remove' && op !== 'replace') return
        session.plan = { entries, updatedAt: at }
        const markdown = formatPlanMarkdown(entries)
        this._closeOpenStreams(session)
        const event = markdown !== ''
          ? this._recordCanonicalEvent(
            session,
            {
              method: 'session/update',
              params: { ...params, update: { ...update, sessionUpdate: 'plan', entries } },
            },
            { at },
          )
          : null
        session.outputAt = at
        session.revision += 1
        this._emitStreamEvent(session, 'plan-update', {
          plan: structuredClone(session.plan),
          entries: structuredClone(entries),
          op,
          text: markdown,
          frameId: event?.id ?? null,
          seq: event?.seq ?? null,
        }, at)
        this._notify()
        return
      }

      case 'subagent_spawn':
      case 'subagent_update':
      case 'subagent_complete':
      case 'subagents_update': {
        this._handleSubagentUpdate(session, kind, update, at)
        return
      }

      case 'current_mode_update': {
        const currentModeId = nonEmpty(update.currentModeId) ?? nonEmpty(update.modeId)
        if (!currentModeId) return
        const prev = session.sessionMeta ?? { model: null, mode: null, speed: null, models: null, modes: null, configOptions: null }
        const nextModes = isPlainObject(prev.modes) ? { ...prev.modes, currentModeId } : { currentModeId, availableModes: [] }
        const nextConfigOptions = Array.isArray(prev.configOptions) ? structuredClone(prev.configOptions) : null
        const modeOpt = findConfigOption(nextConfigOptions, 'mode')
        if (modeOpt) modeOpt.currentValue = currentModeId
        const derived = deriveModelAndMode({ models: prev.models, modes: nextModes, configOptions: nextConfigOptions })
        session.sessionMeta = {
          ...prev,
          modes: nextModes,
          configOptions: nextConfigOptions,
          mode: derived.mode ?? currentModeId,
          speed: derived.speed ?? prev.speed ?? null,
        }
        session.revision += 1
        this._emitStreamEvent(session, 'mode-update', {
          modeId: currentModeId,
          mode: session.sessionMeta.mode,
          runtime: this._buildSessionRuntime(session),
        }, at)
        this._notify()
        return
      }

      case 'config_option_update': {
        const configOptions = Array.isArray(update.configOptions) ? structuredClone(update.configOptions) : null
        if (!configOptions) return
        const prev = session.sessionMeta ?? { model: null, mode: null, speed: null, models: null, modes: null, configOptions: null }
        const nextModels = isPlainObject(prev.models) ? structuredClone(prev.models) : prev.models
        const nextModes = isPlainObject(prev.modes) ? structuredClone(prev.modes) : prev.modes
        const modelOpt = findConfigOption(configOptions, 'model')
        if (modelOpt && modelOpt.currentValue !== undefined && modelOpt.currentValue !== null && isPlainObject(nextModels)) {
          const val = nonEmpty(String(modelOpt.currentValue))
          if (val) nextModels.currentModelId = val
        }
        const modeOpt = findConfigOption(configOptions, 'mode')
        if (modeOpt && modeOpt.currentValue !== undefined && modeOpt.currentValue !== null && isPlainObject(nextModes)) {
          const val = nonEmpty(String(modeOpt.currentValue))
          if (val) nextModes.currentModeId = val
        }
        const derived = deriveModelAndMode({ models: nextModels, modes: nextModes, configOptions })
        session.sessionMeta = {
          ...prev,
          models: nextModels,
          modes: nextModes,
          configOptions,
          model: derived.model ?? prev.model,
          mode: derived.mode ?? prev.mode,
          speed: derived.speed ?? prev.speed ?? null,
        }
        session.revision += 1
        this._emitStreamEvent(session, 'config-update', {
          configOptions,
          runtime: this._buildSessionRuntime(session),
        }, at)
        this._notify()
        return
      }

      case 'session_info_update': {
        const nextTitle = nonEmpty(update.title)
        if (nextTitle && nextTitle !== session.title) {
          session.title = nextTitle
          session.revision += 1
          this._persistSessionMetadata(session, { title: nextTitle })
          this._emitStreamEvent(session, 'session-info', { title: nextTitle }, at)
          this._notify()
        }
        return
      }

      case 'available_commands_update': {
        const commands = normalizeAvailableCommands(update.availableCommands ?? update.commands)
        session.availableCommands = commands
        session.revision += 1
        this._emitStreamEvent(session, 'commands-update', { availableCommands: structuredClone(commands) }, at)
        this._notify()
        return
      }

      case 'usage_update': {
        const usage = isPlainObject(update.usage) ? structuredClone(update.usage) : structuredClone(update)
        session.usage = usage
        this._emitStreamEvent(session, 'usage-update', { usage }, at)
        return
      }

      default:
        return
    }
  }

  _handlePermissionRequest(session, rpcId, params) {
    const at = this._now()
    const toolCall = isPlainObject(params?.toolCall) ? params.toolCall : null
    const options = Array.isArray(params?.options) ? params.options : []
    const screenText = formatPermissionScreen(toolCall, options)

    this._closeOpenStreams(session)
    const permFrame = this._recordCanonicalEvent(session, {
      jsonrpc: '2.0',
      id: rpcId,
      method: 'session/request_permission',
      params,
    }, { at, _meta: { contractHidden: true } })
    session.pendingPermission = {
      rpcId,
      requestId: String(rpcId),
      toolCall,
      options,
      screenText,
      frameId: permFrame?.id ?? null,
      at,
    }
    session.screenText = screenText
    this._setStatus(session, 'blocked', at)
    session.outputAt = at
    session.revision += 1

    const derived = deriveSummary({ status: 'blocked', screenText })
    if (derived.text !== '') {
      session.summary = derived.text
      session.summarySource = derived.source
    }
    this._persistSessionMetadata(session)
    this._emitStreamEvent(session, 'permission-request', {
      requestId: String(rpcId),
      toolCall: toolCall ? structuredClone(toolCall) : null,
      options: normalizePermissionOptions(options),
      screenText,
      frameId: permFrame?.id ?? null,
      seq: permFrame?.seq ?? null,
    }, at)
    this._notify()
  }

  _handleSubagentUpdate(session, kind, update, at) {
    if (!(session.subagents instanceof Map)) {
      session.subagents = new Map()
    }

    const upsertOne = (raw, mode) => {
      if (!isPlainObject(raw)) return null
      const childId = nonEmpty(raw.subagentId ?? raw.childId ?? raw.id ?? raw.sessionId)
        ?? `sub-${session.subagents.size + 1}`
      const existing = session.subagents.get(childId) ?? null
      const paneId = existing?.paneId ?? buildSubagentPaneId(session.rawId, childId)

      const rawParentChildId = nonEmpty(raw.parentSubagentId ?? raw.parentId)
      const parentSub = rawParentChildId ? session.subagents.get(rawParentChildId) : null
      const parentSessionId = parentSub?.paneId
        ?? nonEmpty(raw.parentSessionId)
        ?? existing?.parentSessionId
        ?? session.paneId
      const rootSessionId = nonEmpty(raw.rootSessionId) ?? existing?.rootSessionId ?? session.paneId
      const subagentPath = Array.isArray(raw.subagentPath) && raw.subagentPath.length > 0
        ? raw.subagentPath.map((seg) => String(seg))
        : (existing?.subagentPath
          ? [...existing.subagentPath]
          : (parentSub?.subagentPath
            ? [...parentSub.subagentPath, paneId]
            : [session.paneId, paneId]))

      const defaultStatus = mode === 'subagent_complete' ? 'done' : (existing?.status ?? 'working')
      const nextStatus = mode === 'subagent_complete'
        ? normalizeSubagentStatus(raw.status, 'done')
        : normalizeSubagentStatus(raw.status, defaultStatus)
      const finalStatus = mode === 'subagent_complete' && nextStatus === 'working' ? 'done' : nextStatus

      const title = nonEmpty(raw.title ?? raw.name ?? raw.display) ?? existing?.title ?? childId
      const agentKind = nonEmpty(raw.agentKind ?? raw.kind) ?? existing?.agentKind ?? session.agentKind
      const rawSummary = nonEmpty(raw.summary ?? raw.result ?? raw.output ?? raw.task ?? raw.description ?? raw.error)
      const summary = rawSummary ? clipText(rawSummary) : (existing?.summary ?? '')
      const cwd = nonEmpty(raw.cwd) ?? existing?.cwd ?? session.cwd
      const createdAt = existing?.createdAt ?? instant(raw.createdAt) ?? at
      const statusChanged = !existing || existing.status !== finalStatus
      const stateChangeSeq = existing
        ? (statusChanged ? existing.stateChangeSeq + 1 : existing.stateChangeSeq)
        : 1
      const completionSeq = finalStatus === 'done' && existing?.status !== 'done'
        ? (existing?.completionSeq ?? 0) + 1
        : (existing?.completionSeq ?? 0)
      const stateSince = statusChanged ? at : (existing?.stateSince ?? createdAt)

      const record = {
        id: childId,
        paneId,
        title,
        status: finalStatus,
        agentKind,
        summary,
        parentSessionId,
        rootSessionId,
        subagentPath,
        cwd,
        createdAt,
        updatedAt: at,
        stateSince,
        stateChangeSeq,
        completionSeq,
        revision: (existing?.revision ?? 0) + 1,
      }
      session.subagents.set(childId, record)
      return record
    }

    let lastSubagent = null
    if (kind === 'subagents_update') {
      const list = Array.isArray(update.subagents)
        ? update.subagents
        : (Array.isArray(update.items)
          ? update.items
          : (Array.isArray(update.children) ? update.children : []))
      const keptIds = new Set()
      for (const item of list) {
        const rec = upsertOne(item, 'subagent_update')
        if (rec) {
          keptIds.add(rec.id)
          lastSubagent = rec
        }
      }
      if (update.replace === true) {
        for (const existingId of [...session.subagents.keys()]) {
          if (!keptIds.has(existingId)) session.subagents.delete(existingId)
        }
      }
    } else {
      const payload = isPlainObject(update.subagent) ? { ...update, ...update.subagent } : update
      lastSubagent = upsertOne(payload, kind)
    }

    const subagents = [...session.subagents.values()].map((item) => ({
      id: item.id,
      paneId: item.paneId,
      title: item.title,
      status: item.status,
      agentKind: item.agentKind,
      summary: item.summary,
      parentSessionId: item.parentSessionId,
      rootSessionId: item.rootSessionId,
      subagentPath: [...item.subagentPath],
      cwd: item.cwd,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }))
    const serializedLast = lastSubagent ? subagents.find((s) => s.id === lastSubagent.id) ?? null : null

    session.outputAt = at
    session.revision += 1
    this._emitStreamEvent(session, 'subagent-update', {
      event: kind,
      subagent: serializedLast,
      subagents,
    }, at)
    this._notify()
  }

  _handleElicitationRequest(session, rpcId, params) {
    const at = this._now()
    const rawParams = isPlainObject(params) ? params : {}
    const schema = isPlainObject(rawParams.requestedSchema)
      ? rawParams.requestedSchema
      : (isPlainObject(rawParams.schema) ? rawParams.schema : null)
    const fields = normalizeElicitationFields(schema, rawParams.fields)
    const options = normalizeElicitationOptions(
      rawParams.options ?? rawParams.choices ?? (fields.length === 1 ? fields[0].options : []),
    )
    const requestId = nonEmpty(
      rawParams.requestId !== undefined && rawParams.requestId !== null ? String(rawParams.requestId) : null,
    ) ?? String(rpcId)
    const message = nonEmpty(rawParams.message ?? rawParams.prompt ?? rawParams.question) ?? ''
    const title = nonEmpty(rawParams.title ?? schema?.title) ?? (message || 'Input requested')

    this._closeOpenStreams(session)
    session.pendingElicitation = {
      requestId,
      rpcId,
      title,
      message,
      schema: schema ? structuredClone(schema) : null,
      fields,
      options,
      createdAt: at,
    }
    const serialized = serializePendingElicitation(session.pendingElicitation)
    const screenText = formatElicitationScreen(serialized)

    session.screenText = screenText
    this._setStatus(session, 'blocked', at)
    session.outputAt = at
    session.revision += 1

    const derived = deriveSummary({ status: 'blocked', screenText })
    if (derived.text !== '') {
      session.summary = derived.text
      session.summarySource = derived.source
    }
    this._persistSessionMetadata(session)
    this._emitStreamEvent(session, 'elicitation-request', serialized, at)
    this._notify()
  }

  _buildSessionRuntime(session) {
    const hasMeta = isPlainObject(session.sessionMeta)
    const hasPlan = Boolean(session.plan)
    const hasCommands = Array.isArray(session.availableCommands) && session.availableCommands.length > 0
    const hasAuthMethods = Array.isArray(session.authMethods) && session.authMethods.length > 0
    const hasAuthRequired = session.authRequired === true
    const hasElicitation = Boolean(session.pendingElicitation)
    if (!hasMeta && !hasPlan && !hasCommands && !hasAuthMethods && !hasAuthRequired && !hasElicitation) {
      return null
    }
    return buildRuntimePayload(session.sessionMeta ?? {}, {
      plan: session.plan ?? null,
      availableCommands: session.availableCommands ?? [],
      authMethods: session.authMethods ?? [],
      authRequired: Boolean(session.authRequired),
      pendingElicitation: session.pendingElicitation ?? null,
    })
  }

  _toSubagentPane(session, child, at) {
    const paneId = child.paneId ?? buildSubagentPaneId(session.rawId, child.id)
    const validName = typeof child.id === 'string' && AGENT_NAME.test(child.id) ? child.id : null
    const summaryText = typeof child.summary === 'string' && child.summary.trim() !== '' ? clipText(child.summary) : ''
    const parentSessionId = child.parentSessionId ?? session.paneId
    const rootSessionId = child.rootSessionId ?? session.paneId
    const subagentPath = Array.isArray(child.subagentPath) && child.subagentPath.length > 0
      ? [...child.subagentPath]
      : [session.paneId, paneId]

    return {
      id: paneId,
      sessionId: paneId,
      runtime: 'acp-subagent',
      parentSessionId,
      rootSessionId,
      subagentPath,
      teamId: session.paneId,
      teamRole: 'teammate',
      workspaceId: session.workspaceId,
      tabId: clampId(paneId, session.tabId),
      workspaceLabel: session.workspaceLabel,
      tabLabel: child.title,
      title: child.title,
      cwd: child.cwd || session.cwd,
      focused: false,
      agent: {
        kind: child.agentKind || session.agentKind,
        name: validName,
        display: child.title,
        session: { kind: 'acp', source: 'acp', parentSessionId },
        interactiveReady: false,
      },
      status: child.status,
      stalled: isStalled({ status: child.status, outputAt: child.updatedAt }, at),
      completionSeq: child.completionSeq ?? 0,
      stateChangeSeq: child.stateChangeSeq ?? 0,
      stateSince: child.stateSince ?? child.createdAt ?? at,
      outputAt: child.updatedAt ?? null,
      revision: child.revision ?? 1,
      summary: summaryText,
      summarySource: summaryText !== '' ? 'transcript' : 'none',
      writable: false,
      writableReason: 'policy-read-only',
      checks: cloneChecks(),
    }
  }

  _toPane(session, at) {
    const { write, dshPanes } = this._resolvePolicy()
    const decision = writability(
      { id: session.paneId, isAgent: true },
      { policy: write, dshPanes, connected: session.connected, stale: !session.connected },
    )
    const validName = typeof session.name === 'string' && AGENT_NAME.test(session.name) ? session.name : null
    const summaryText = typeof session.summary === 'string' && session.summary.trim() !== '' ? clipText(session.summary) : ''
    const summarySource = summaryText !== '' && SUMMARY_SOURCES.has(session.summarySource) && session.summarySource !== 'none'
      ? session.summarySource
      : 'none'

    const runtime = this._buildSessionRuntime(session)

    const pane = {
      id: session.paneId,
      workspaceId: session.workspaceId,
      tabId: session.tabId,
      workspaceLabel: session.workspaceLabel,
      tabLabel: session.tabLabel,
      title: session.title,
      cwd: session.cwd,
      focused: false,
      agent: {
        kind: session.agentKind,
        name: validName,
        display: session.display,
        session: { kind: session.agentKind, source: 'acp' },
        interactiveReady: session.connected ? session.interactiveReady : false,
      },
      status: session.status,
      stalled: isStalled({ status: session.status, outputAt: session.outputAt }, at),
      completionSeq: session.completionSeq,
      stateChangeSeq: session.stateChangeSeq,
      stateSince: session.stateSince,
      outputAt: session.outputAt,
      revision: session.revision,
      summary: summaryText,
      summarySource,
      writable: decision.writable,
      writableReason: decision.reason,
      checks: cloneChecks(),
    }
    if (runtime) pane.runtime = runtime
    if (session.plan) pane.plan = structuredClone(session.plan)
    if (Array.isArray(session.availableCommands) && session.availableCommands.length > 0) {
      pane.availableCommands = structuredClone(session.availableCommands)
    }
    if (session.pendingElicitation) {
      pane.pendingElicitation = serializePendingElicitation(session.pendingElicitation)
    }
    if (Array.isArray(session.authMethods) && session.authMethods.length > 0) {
      pane.authMethods = structuredClone(session.authMethods)
      pane.authRequired = Boolean(session.authRequired)
    } else if (session.authRequired === true) {
      pane.authRequired = true
    }
    return pane
  }

  listPanes({ now } = {}) {
    const at = instant(now) ?? this._now()
    const panes = []
    for (const session of this._sessions.values()) {
      panes.push(this._toPane(session, at))
      if (session.subagents instanceof Map && session.subagents.size > 0) {
        for (const child of session.subagents.values()) {
          panes.push(this._toSubagentPane(session, child, at))
        }
      }
    }
    return panes
  }

  async frames(id, { before, after, limit = DEFAULT_LIMIT } = {}) {
    const session = this._findSession(id)
    if (!session) throw new FleetError('unknown-pane', 'There is no ACP session with this id.')
    if (before !== undefined && after !== undefined) {
      throw new FleetError('invalid-request', 'before and after are mutually exclusive.')
    }
    const clampedLimit = Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT ? limit : DEFAULT_LIMIT
    const beforeSeq = parseCursor(before)
    const afterSeq = parseCursor(after)
    const contractEntries = projectContractEntries(session.events)

    if (contractEntries.length === 0) {
      return {
        ok: true,
        paneId: session.paneId,
        source: afterSeq !== null ? 'transcript' : 'none',
        reason: afterSeq !== null ? null : 'not-yet',
        agentKind: session.agentKind,
        sessionId: session.sessionId,
        frames: [],
        hasEarlier: false,
        partial: session.droppedFrames,
        reset: false,
        unknownFrames: 0,
        cursor: { start: null, end: null },
      }
    }

    const oldestSeq = contractEntries[0].seq
    let slice
    let hasEarlier = false
    let reset = false

    if (afterSeq !== null) {
      if (afterSeq < oldestSeq - 1) {
        reset = true
        slice = contractEntries.slice(-clampedLimit)
        hasEarlier = contractEntries.length > slice.length || session.droppedFrames
      } else {
        const newer = contractEntries.filter((entry) => entry.seq > afterSeq)
        slice = newer.slice(-clampedLimit)
        hasEarlier = false
      }
    } else if (beforeSeq !== null) {
      const earlier = contractEntries.filter((entry) => entry.seq < beforeSeq)
      slice = earlier.slice(-clampedLimit)
      hasEarlier = earlier.length > slice.length || (slice.length > 0 && slice[0].seq === oldestSeq && session.droppedFrames)
    } else {
      slice = contractEntries.slice(-clampedLimit)
      hasEarlier = contractEntries.length > slice.length || session.droppedFrames
    }

    return {
      ok: true,
      paneId: session.paneId,
      source: 'transcript',
      reason: null,
      agentKind: session.agentKind,
      sessionId: session.sessionId,
      frames: slice.map((entry) => structuredClone(entry.frame)),
      hasEarlier,
      partial: session.droppedFrames,
      reset,
      unknownFrames: 0,
      cursor: slice.length > 0
        ? { start: `seq:${slice[0].seq}`, end: `seq:${slice.at(-1).seq}` }
        : { start: null, end: null },
    }
  }

  async screen(id) {
    const session = this._findSession(id)
    if (!session) throw new FleetError('unknown-pane', 'There is no ACP session with this id.')
    if (!session.connected) {
      throw new FleetError('herdr-offline', 'ACP agent session is offline.')
    }
    return {
      ok: true,
      paneId: session.paneId,
      revision: session.revision,
      format: 'ansi',
      text: session.screenText || session.summary || '',
      cols: null,
      rows: null,
      at: this._now(),
    }
  }

  async act(request, _ctx) {
    const started = this._now()
    let verb = null
    let paneId = null
    try {
      let attachments = []
      let rawTextEmptyWithAttachments = false
      let normalized = request
      if (isPlainObject(request)) {
        if (request.verb === 'answer' && request.enter === undefined) {
          normalized = { ...request, enter: true }
        } else if (request.verb === 'prompt' && request.attachments !== undefined) {
          if (request.attachments !== null && !Array.isArray(request.attachments)) {
            throw new FleetError('invalid-request', 'Invalid prompt request: attachments must be an array.')
          }
          attachments = Array.isArray(request.attachments) ? request.attachments : []
          const { attachments: _ignored, ...rest } = request
          if (typeof rest.text === 'string' && rest.text.length === 0 && attachments.length > 0) {
            rawTextEmptyWithAttachments = true
            normalized = { ...rest, text: ' ' }
          } else {
            normalized = rest
          }
        }
      }
      const valid = validateRequest(normalized)
      verb = valid.verb
      paneId = valid.pane

      if (!SUPPORTED_VERBS.has(verb)) {
        throw new FleetError('invalid-request', `ACP sessions only support ${[...SUPPORTED_VERBS].join(', ')}.`)
      }

      const session = this._findSession(paneId)
      if (!session) throw new FleetError('unknown-pane', 'There is no ACP session with this id.')
      paneId = session.paneId

      const revision = await this._withLock(paneId, async () => {
        const at = this._now()
        const { write, dshPanes } = this._resolvePolicy()

        if (write === 'read-only') {
          throw new FleetError('policy-denied', 'The write policy (read-only) does not allow this.', { policy: 'read-only' })
        }
        if (write === 'dsh-only' && !dshPanes.has(paneId)) {
          throw new FleetError('policy-denied', 'The write policy (dsh-only) does not allow writing to this session.', { policy: 'dsh-only' })
        }
        if (!session.connected) {
          throw new FleetError('herdr-offline', 'ACP agent session is offline; nothing was sent.')
        }

        if (verb === 'prompt') {
          if (session.status === 'blocked') {
            throw new FleetError('agent-blocked', 'The agent is waiting on a permission decision. Use answer instead of prompt.', { status: 'blocked' })
          }
          const promptText = rawTextEmptyWithAttachments ? '' : valid.text
          const promptBlocks = buildPromptContentBlocks(promptText, attachments, session.agentCapabilities?.promptCapabilities)
          const displayPromptText = promptText || promptBlocks.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join(' ').trim()

          this._closeOpenStreams(session)
          const userEvent = this._recordCanonicalEvent(
            session,
            { sessionUpdate: 'user_message', content: { type: 'text', text: displayPromptText } },
            { at },
          )
          this._setStatus(session, 'working', at)
          session.outputAt = at
          session.revision += 1

          this._emitStreamEvent(session, 'turn-start', {
            revision: session.revision,
            attachmentsCount: attachments.length,
          }, at)
          this._emitStreamEvent(session, 'user-message', {
            id: userEvent?.id ?? null,
            text: displayPromptText,
            attachmentsCount: attachments.length,
            frameId: userEvent?.id ?? null,
            seq: userEvent?.seq ?? null,
          }, at)

          const promptStartedAt = at
          const rpcPromise = this._sendRequest(session, 'session/prompt', {
            sessionId: session.sessionId,
            prompt: promptBlocks,
          })
          session.activePrompt = rpcPromise

          rpcPromise.then((result) => {
            if (session.activePrompt === rpcPromise) session.activePrompt = null
            if (!session.connected || session.closing) return
            const doneAt = this._now()
            this._closeOpenStreams(session)
            if (session.authRequired) session.authRequired = false
            const stopReason = nonEmpty(result?.stopReason) ?? 'end_turn'
            const nextStatus = stopReason === 'cancelled' ? 'idle' : 'done'
            this._setStatus(session, nextStatus, doneAt)
            session.outputAt = doneAt
            session.revision += 1
            this._refreshSummary(session)
            this._persistSessionMetadata(session)
            this._emitStreamEvent(session, 'turn-end', {
              stopReason,
              status: nextStatus,
              revision: session.revision,
            }, doneAt)
            this._notify()
          }, (error) => {
            if (session.activePrompt === rpcPromise) session.activePrompt = null
            if (session.closing) return
            const doneAt = this._now()
            this._closeOpenStreams(session)
            const authRequired = isAuthRequiredError(error)
            if (authRequired) {
              session.authRequired = true
            }
            const rawReason = nonEmpty(error?.message) ?? ''
            const stripped = rawReason.replace(/^ACP agent returned an error:\s*/i, '').trim()
            const stderrDiag = lastStderrDiagnosticLine(session)
            const candidate = stripped && stripped !== 'ACP agent returned an error.'
              ? stripped
              : (stderrDiag || stripped || '未知错误')
            const cleanDiag = clampDiagnosticText(candidate, MAX_STDERR_DIAG_CHARS) || '未知错误'
            const errorText = `ACP 执行失败：${cleanDiag}`
            const errEvent = this._recordCanonicalEvent(session, {
              kind: 'text',
              role: 'system',
              text: errorText,
            }, { at: doneAt })
            session.summary = clipText(errorText)
            session.summarySource = 'transcript'
            session.outputAt = doneAt
            session.revision += 1
            if (session.connected) {
              this._setStatus(session, 'done', doneAt)
              this._persistSessionMetadata(session)
            } else {
              this._persistSessionMetadata(session, { status: 'stopped' })
            }
            this._emitStreamEvent(session, 'error', {
              message: errorText,
              reason: authRequired ? 'auth-required' : (nonEmpty(error?.reason) ?? 'herdr-error'),
              ...(authRequired ? { authRequired: true, authMethods: structuredClone(session.authMethods ?? []) } : {}),
              frameId: errEvent?.id ?? null,
              seq: errEvent?.seq ?? null,
            }, doneAt)
            this._notify()
          })

          // Keep promptStartedAt referenced only if needed for future telemetry; no prompt text retained.
          void promptStartedAt
          this._persistSessionMetadata(session)
          this._notify()
          return session.revision
        }

        if (verb === 'answer') {
          if (session.status !== 'blocked' || !session.pendingPermission) {
            throw new FleetError('not-blocked', 'The agent is not waiting on a permission request. Use prompt instead.')
          }
          if (session.revision !== valid.expectRevision) {
            throw new FleetError(
              'screen-changed',
              'The session state changed after you looked at it, so nothing was sent. Refresh and decide again.',
              { revision: session.revision },
            )
          }

          const pending = session.pendingPermission
          const outcome = resolvePermissionOutcome(valid.text, pending.options)
          this._sendResponse(session, pending.rpcId, { outcome })

          session.pendingPermission = null
          session.screenText = ''
          this._setStatus(session, 'working', at)
          session.outputAt = at
          session.revision += 1
          const matchedOpt = outcome.outcome === 'selected'
            ? normalizePermissionOptions(pending.options).find((opt) => opt.optionId === outcome.optionId)
            : null
          this._recordPermissionDecisionFrame(session, {
            pending,
            requestId: pending.rpcId,
            optionId: outcome.outcome === 'selected' ? outcome.optionId : null,
            decision: matchedOpt?.kind ?? (outcome.outcome === 'cancelled' ? 'cancelled' : 'allow_once'),
            outcome: outcome.outcome,
            at,
          })
          this._refreshSummary(session)
          this._persistSessionMetadata(session)
          this._notify()
          return session.revision
        }

        if (verb === 'interrupt') {
          this._sendNotification(session, 'session/cancel', { sessionId: session.sessionId })
          if (session.pendingPermission) {
            const pending = session.pendingPermission
            session.pendingPermission = null
            session.screenText = ''
            try {
              this._sendResponse(session, pending.rpcId, { outcome: { outcome: 'cancelled' } })
            } catch { /* ignore */ }
            this._recordPermissionDecisionFrame(session, {
              pending,
              requestId: pending.rpcId,
              optionId: null,
              decision: 'cancelled',
              outcome: 'cancelled',
              at,
            })
          }
          if (session.pendingElicitation) {
            const pending = session.pendingElicitation
            session.pendingElicitation = null
            session.screenText = ''
            try {
              this._sendResponse(session, pending.rpcId, { action: 'cancel', content: {} })
            } catch { /* ignore */ }
            this._emitStreamEvent(session, 'elicitation-resolved', {
              requestId: pending.requestId,
              action: 'cancel',
            }, at)
          }
          this._flushOpenStream(session)
          session.outputAt = at
          session.revision += 1
          this._persistSessionMetadata(session)
          this._notify()
          return session.revision
        }

        throw new FleetError('invalid-request', 'Unsupported verb.')
      })

      this._emitLog({ verb, pane: paneId, ok: true, reason: null, ms: Math.max(0, this._now() - started) })
      return { ok: true, verb, pane: paneId, revision }
    } catch (error) {
      const failure = error instanceof FleetError ? error : new FleetError('internal', 'Internal error.')
      this._emitLog({ verb, pane: paneId, ok: false, reason: failure.reason, ms: Math.max(0, this._now() - started) })
      throw failure
    }
  }

  /**
   * Read normalized structured frames for an ACP session from live buffer + durable JSONL history.
   *
   * @param {string} sessionId
   * @param {{ limit?: number, historyDir?: string }} [opts]
   * @returns {object[]}
   */
  getSessionFrames(sessionId, { limit = DEFAULT_LIMIT, historyDir } = {}) {
    if (!nonEmpty(sessionId)) return []
    const session = this._findSession(sessionId)
    const liveFrames = session ? projectStructuredFrames(session.events) : null
    const effectiveHistoryDir = nonEmpty(historyDir)
      ?? this._historyDir
      ?? (session && !this._hasCustomOnFrame ? null : fleetDataPath('acp-sessions'))

    if (!effectiveHistoryDir) {
      const clamped = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_LIMIT) : DEFAULT_LIMIT
      return Array.isArray(liveFrames) ? liveFrames.slice(-clamped) : []
    }

    return readHistorySessionFrames(session?.paneId ?? sessionId, {
      limit,
      historyDir: effectiveHistoryDir,
      liveFrames,
      normalize: normalizeAcpEventToFrame,
    })
  }

  hydrateSessionFrames(sessionId, frames) {
    const session = this._findSession(sessionId)
    if (!session) return []
    return this._hydrateSessionFrames(session, frames)
  }

  getPendingPermission(sessionId) {
    const session = this._findSession(sessionId)
    const pending = session?.pendingPermission
    if (!pending) return null
    return {
      requestId: String(pending.rpcId),
      toolCallId: nonEmpty(pending.toolCall?.toolCallId) ?? null,
      title: nonEmpty(pending.toolCall?.title) ?? nonEmpty(pending.toolCall?.kind) ?? 'Approve tool action',
      toolCall: pending.toolCall ? structuredClone(pending.toolCall) : null,
      options: normalizePermissionOptions(pending.options),
      screenText: pending.screenText,
      at: pending.at,
    }
  }

  getPendingElicitation(sessionId) {
    const session = this._findSession(sessionId)
    const pending = session?.pendingElicitation
    if (!pending) return null
    return serializePendingElicitation(pending)
  }

  /**
   * Resolve a pending ACP elicitation request (`accept` / `decline` / `cancel`),
   * validate `requestId`, send the JSON-RPC response `{ action, content }` to the subprocess,
   * clear `session.pendingElicitation`, and transition status back to `'working'`.
   */
  async respondElicitation(sessionId, { requestId = null, action = 'accept', content = {} } = {}) {
    const started = this._now()
    const session = this._findSession(sessionId)
    if (!session) {
      this._emitLog({ verb: 'elicitation', pane: nonEmpty(sessionId), ok: false, reason: 'unknown-session', ms: 0 })
      return { ok: false, resolved: false, reason: 'unknown-session', message: '未找到对应的 ACP 实时会话。' }
    }

    const normalizedAction = normalizeElicitationAction(action)
    if (!normalizedAction) {
      this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'invalid-request', ms: 0 })
      return { ok: false, resolved: false, reason: 'invalid-request', message: '无效的 elicitation action（仅支持 accept / decline / cancel）。' }
    }

    const normalizedContent = isPlainObject(content) ? structuredClone(content) : {}

    return await this._withLock(session.paneId, async () => {
      const at = this._now()
      const { write, dshPanes } = this._resolvePolicy()
      if (write === 'read-only') {
        this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'policy-denied', message: '只读策略下禁止回复 ACP 问答请求。' }
      }
      if (write === 'dsh-only' && !dshPanes.has(session.paneId)) {
        this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'policy-denied', message: '当前写策略不允许操作该 ACP 会话。' }
      }
      if (!session.connected) {
        this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'session-offline', message: 'ACP 会话已离线。' }
      }

      const pending = session.pendingElicitation
      if (!pending) {
        this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'no-pending-elicitation', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'no-pending-elicitation', message: '当前没有待回复的 ACP 问答请求，或该请求已过期。' }
      }

      const requestedId = requestId !== null && requestId !== undefined && String(requestId).trim() !== ''
        ? String(requestId).trim()
        : null
      if (requestedId !== null) {
        const matchesReq = requestedId === String(pending.requestId) || requestedId === String(pending.rpcId)
        if (!matchesReq) {
          this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'elicitation-expired', ms: Math.max(0, this._now() - started) })
          return { ok: false, resolved: false, reason: 'elicitation-expired', message: '该问答请求已过期或与当前待回复请求不匹配。' }
        }
      }

      try {
        this._sendResponse(session, pending.rpcId, {
          action: normalizedAction,
          content: normalizedContent,
        })
      } catch {
        this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'session-offline', message: '无法写入 ACP 进程标准输入，问答响应未发送。' }
      }

      session.pendingElicitation = null
      session.screenText = ''
      this._setStatus(session, 'working', at)
      session.outputAt = at
      session.revision += 1

      this._refreshSummary(session)
      this._persistSessionMetadata(session)
      this._emitStreamEvent(session, 'elicitation-resolved', {
        requestId: String(pending.requestId),
        action: normalizedAction,
        content: normalizedContent,
      }, at)
      this._notify()
      this._emitLog({ verb: 'elicitation', pane: session.paneId, ok: true, reason: null, ms: Math.max(0, this._now() - started) })

      return {
        ok: true,
        resolved: true,
        sessionId: session.paneId,
        requestId: String(pending.requestId),
        action: normalizedAction,
        content: normalizedContent,
        revision: session.revision,
      }
    })
  }

  /**
   * Resolve a pending ACP permission request (`allow_once` / `allow_always` / `reject_once` or explicit `optionId`),
   * send the JSON-RPC response, log the decision frame to durable history, and return `{ ok: true, resolved: true }`
   * or a clean `{ ok: false, reason, resolved: false }` when expired/unknown/denied.
   */
  async respondPermission(sessionId, { requestId = null, optionId = null, decision = null } = {}) {
    const started = this._now()
    const session = this._findSession(sessionId)
    if (!session) {
      this._emitLog({ verb: 'permission', pane: nonEmpty(sessionId), ok: false, reason: 'unknown-session', ms: 0 })
      return { ok: false, resolved: false, reason: 'unknown-session', message: '未找到对应的 ACP 实时会话。' }
    }

    return await this._withLock(session.paneId, async () => {
      const at = this._now()
      const { write, dshPanes } = this._resolvePolicy()
      if (write === 'read-only') {
        this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'policy-denied', message: '只读策略下禁止审批 ACP 权限请求。' }
      }
      if (write === 'dsh-only' && !dshPanes.has(session.paneId)) {
        this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'policy-denied', message: '当前写策略不允许操作该 ACP 会话。' }
      }
      if (!session.connected) {
        this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'session-offline', message: 'ACP 会话已离线。' }
      }

      const pending = session.pendingPermission
      if (!pending) {
        this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: 'no-pending-permission', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'no-pending-permission', message: '当前没有待处理的权限请求，或该请求已过期。' }
      }

      const requestedId = requestId !== null && requestId !== undefined && String(requestId).trim() !== ''
        ? String(requestId).trim()
        : null
      if (requestedId !== null) {
        const matchesRpc = requestedId === String(pending.rpcId) || requestedId === String(pending.requestId)
        const matchesTool = pending.toolCall?.toolCallId && requestedId === String(pending.toolCall.toolCallId)
        const matchesFrame = pending.frameId && requestedId === String(pending.frameId)
        if (!matchesRpc && !matchesTool && !matchesFrame) {
          this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: 'permission-expired', ms: Math.max(0, this._now() - started) })
          return { ok: false, resolved: false, reason: 'permission-expired', message: '该权限请求已过期或与当前待审批请求不匹配。' }
        }
      }

      const resolution = resolveStructuredPermissionOutcome({ optionId, decision }, pending.options)
      if (!resolution.ok) {
        this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: resolution.reason, ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: resolution.reason, message: '无效的权限决定或 optionId。' }
      }

      try {
        this._sendResponse(session, pending.rpcId, { outcome: resolution.rpcOutcome })
      } catch {
        this._emitLog({ verb: 'permission', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, resolved: false, reason: 'session-offline', message: '无法写入 ACP 进程标准输入，权限响应未发送。' }
      }

      session.pendingPermission = null
      session.screenText = ''
      this._setStatus(session, 'working', at)
      session.outputAt = at
      session.revision += 1

      const decisionFrame = this._recordPermissionDecisionFrame(session, {
        pending,
        requestId: String(pending.rpcId),
        optionId: resolution.optionId,
        decision: resolution.decision,
        outcome: resolution.rpcOutcome.outcome,
        at,
      })

      this._refreshSummary(session)
      this._persistSessionMetadata(session)
      this._notify()
      this._emitLog({ verb: 'permission', pane: session.paneId, ok: true, reason: null, ms: Math.max(0, this._now() - started) })

      return {
        ok: true,
        resolved: true,
        sessionId: session.paneId,
        requestId: String(pending.rpcId),
        optionId: resolution.optionId,
        decision: resolution.decision,
        outcome: resolution.rpcOutcome.outcome,
        revision: session.revision,
        frame: decisionFrame,
      }
    })
  }

  /**
   * Switch live ACP session model, mode, thought_level, speed, or config option using dual-protocol routing:
   * - `session/set_config_option` for explicit `configId`+`value` or when `configOptions` defines model/mode/thought_level/speed
   * - `session/set_model` / `session/set_mode` fallback for legacy ACP CLIs without `configOptions`
   */
  async setSessionConfig(id, opts = {}) {
    const started = this._now()
    const payload = isPlainObject(opts) ? opts : {}
    const cleanConfigId = nonEmpty(payload.configId)
    const cleanValue = typeof payload.value === 'string'
      ? nonEmpty(payload.value)
      : (typeof payload.value === 'number' || typeof payload.value === 'boolean' ? String(payload.value) : null)
    const cleanModelId = nonEmpty(payload.modelId)
    const cleanModeId = nonEmpty(payload.modeId)
    const cleanThoughtLevel = nonEmpty(payload.thoughtLevel)
    const cleanSpeed = nonEmpty(payload.speed)

    const session = this._findSession(id)
    if (!session) {
      this._emitLog({ verb: 'config', pane: nonEmpty(id), ok: false, reason: 'unknown-session', ms: 0 })
      return { ok: false, reason: 'unknown-session', message: '未找到对应的 ACP 实时会话。' }
    }

    return await this._withLock(session.paneId, async () => {
      const { write, dshPanes } = this._resolvePolicy()
      if (write === 'read-only') {
        this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, reason: 'policy-denied', message: '只读策略下禁止修改 ACP 会话配置。' }
      }
      if (write === 'dsh-only' && !dshPanes.has(session.paneId)) {
        this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, reason: 'policy-denied', message: '当前写策略不允许修改该 ACP 会话配置。' }
      }
      if (!session.connected) {
        this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, reason: 'session-offline', message: 'ACP 会话已离线。' }
      }

      const currentConfigOptions = Array.isArray(session.sessionMeta?.configOptions)
        ? session.sessionMeta.configOptions
        : null

      let rpcMethod = null
      let rpcParams = null
      let applied = null

      if (cleanConfigId && cleanValue) {
        rpcMethod = 'session/set_config_option'
        rpcParams = { sessionId: session.sessionId, configId: cleanConfigId, value: cleanValue }
        applied = { kind: 'config', configId: cleanConfigId, value: cleanValue }
      } else if (cleanModelId) {
        const modelOpt = findConfigOption(currentConfigOptions, 'model')
        if (modelOpt && nonEmpty(modelOpt.id)) {
          rpcMethod = 'session/set_config_option'
          rpcParams = { sessionId: session.sessionId, configId: modelOpt.id, value: cleanModelId }
          applied = { kind: 'model', configId: modelOpt.id, value: cleanModelId }
        } else {
          rpcMethod = 'session/set_model'
          rpcParams = { sessionId: session.sessionId, modelId: cleanModelId }
          applied = { kind: 'model', configId: null, value: cleanModelId }
        }
      } else if (cleanModeId) {
        const modeOpt = findConfigOption(currentConfigOptions, 'mode')
        if (modeOpt && nonEmpty(modeOpt.id)) {
          rpcMethod = 'session/set_config_option'
          rpcParams = { sessionId: session.sessionId, configId: modeOpt.id, value: cleanModeId }
          applied = { kind: 'mode', configId: modeOpt.id, value: cleanModeId }
        } else {
          rpcMethod = 'session/set_mode'
          rpcParams = { sessionId: session.sessionId, modeId: cleanModeId }
          applied = { kind: 'mode', configId: null, value: cleanModeId }
        }
      } else if (cleanThoughtLevel) {
        const thoughtOpt = findConfigOption(currentConfigOptions, 'thought_level')
        if (thoughtOpt && nonEmpty(thoughtOpt.id)) {
          rpcMethod = 'session/set_config_option'
          rpcParams = { sessionId: session.sessionId, configId: thoughtOpt.id, value: cleanThoughtLevel }
          applied = { kind: 'thought_level', configId: thoughtOpt.id, value: cleanThoughtLevel }
        } else {
          this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'unsupported', ms: Math.max(0, this._now() - started) })
          return { ok: false, reason: 'unsupported', message: '当前 ACP 会话不支持推理强度配置。' }
        }
      } else if (cleanSpeed) {
        const speedOpt = findConfigOption(currentConfigOptions, 'speed')
        if (speedOpt && nonEmpty(speedOpt.id)) {
          rpcMethod = 'session/set_config_option'
          rpcParams = { sessionId: session.sessionId, configId: speedOpt.id, value: cleanSpeed }
          applied = { kind: 'speed', configId: speedOpt.id, value: cleanSpeed }
        } else if (!currentConfigOptions) {
          rpcMethod = 'session/set_config_option'
          rpcParams = { sessionId: session.sessionId, configId: 'speed', value: cleanSpeed }
          applied = { kind: 'speed', configId: 'speed', value: cleanSpeed }
        } else {
          this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'unsupported', ms: Math.max(0, this._now() - started) })
          return { ok: false, reason: 'unsupported', message: '当前 ACP 会话不支持速度模式配置。' }
        }
      } else {
        this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'invalid-request', ms: Math.max(0, this._now() - started) })
        return { ok: false, reason: 'invalid-request', message: '必须提供 configId+value、modelId、modeId、thoughtLevel 或 speed。' }
      }

      let rpcResult
      try {
        rpcResult = await this._sendRequest(session, rpcMethod, rpcParams, this._rpcTimeoutMs)
      } catch (error) {
        const reason = nonEmpty(error?.reason) ?? 'herdr-error'
        const message = nonEmpty(error?.message) ?? '修改 ACP 会话配置失败。'
        this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason, ms: Math.max(0, this._now() - started) })
        return { ok: false, reason, message }
      }

      if (!session.connected || session.closing) {
        this._emitLog({ verb: 'config', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, reason: 'session-offline', message: 'ACP 会话已离线。' }
      }

      const prev = isPlainObject(session.sessionMeta)
        ? structuredClone(session.sessionMeta)
        : { model: null, mode: null, speed: null, models: null, modes: null, configOptions: null }

      const hasReturnedConfigOptions = isPlainObject(rpcResult) && Array.isArray(rpcResult.configOptions)
      const hasReturnedModels = isPlainObject(rpcResult) && (isPlainObject(rpcResult.models) || Array.isArray(rpcResult.models))
      const hasReturnedModes = isPlainObject(rpcResult) && (isPlainObject(rpcResult.modes) || Array.isArray(rpcResult.modes))

      let nextConfigOptions = hasReturnedConfigOptions ? structuredClone(rpcResult.configOptions) : prev.configOptions
      let nextModels = hasReturnedModels ? structuredClone(rpcResult.models) : prev.models
      let nextModes = hasReturnedModes ? structuredClone(rpcResult.modes) : prev.modes

      if (applied.configId) {
        if (Array.isArray(nextConfigOptions)) {
          const targetOpt = nextConfigOptions.find((o) => isPlainObject(o) && o.id === applied.configId)
          if (targetOpt) {
            const serverVal = targetOpt.currentValue !== undefined && targetOpt.currentValue !== null
              ? nonEmpty(String(targetOpt.currentValue))
              : null
            if (!hasReturnedConfigOptions || !serverVal) {
              targetOpt.currentValue = applied.value
            }
            const resolvedVal = (targetOpt.currentValue !== undefined && targetOpt.currentValue !== null
              ? nonEmpty(String(targetOpt.currentValue))
              : null) ?? applied.value
            if (!hasReturnedModels && (targetOpt.category === 'model' || targetOpt.id === 'model') && isPlainObject(nextModels)) {
              nextModels = { ...nextModels, currentModelId: resolvedVal }
            }
            if (!hasReturnedModes && (targetOpt.category === 'mode' || targetOpt.id === 'mode') && isPlainObject(nextModes)) {
              nextModes = { ...nextModes, currentModeId: resolvedVal }
            }
          }
        } else if (!hasReturnedConfigOptions) {
          nextConfigOptions = [{
            id: applied.configId,
            ...(applied.configId === 'model' || applied.configId === 'mode' || applied.configId === 'speed' ? { category: applied.configId } : {}),
            currentValue: applied.value,
            options: [],
          }]
        }
      }

      if (applied.kind === 'model') {
        if (!hasReturnedModels) {
          const optVal = applied.configId && Array.isArray(nextConfigOptions)
            ? nonEmpty(String(findConfigOption(nextConfigOptions, 'model')?.currentValue ?? ''))
            : null
          const resolvedModelId = optVal ?? applied.value
          if (isPlainObject(nextModels)) {
            nextModels = { ...nextModels, currentModelId: resolvedModelId }
          } else if (!applied.configId) {
            nextModels = { currentModelId: resolvedModelId, availableModels: [] }
          }
        }
        if (!hasReturnedConfigOptions && Array.isArray(nextConfigOptions)) {
          const modelOpt = findConfigOption(nextConfigOptions, 'model')
          if (modelOpt) modelOpt.currentValue = applied.value
        }
      } else if (applied.kind === 'mode') {
        if (!hasReturnedModes) {
          const optVal = applied.configId && Array.isArray(nextConfigOptions)
            ? nonEmpty(String(findConfigOption(nextConfigOptions, 'mode')?.currentValue ?? ''))
            : null
          const resolvedModeId = optVal ?? applied.value
          if (isPlainObject(nextModes)) {
            nextModes = { ...nextModes, currentModeId: resolvedModeId }
          } else if (!applied.configId) {
            nextModes = { currentModeId: resolvedModeId, availableModes: [] }
          }
        }
        if (!hasReturnedConfigOptions && Array.isArray(nextConfigOptions)) {
          const modeOpt = findConfigOption(nextConfigOptions, 'mode')
          if (modeOpt) modeOpt.currentValue = applied.value
        }
      } else if (applied.kind === 'speed') {
        if (!hasReturnedConfigOptions && Array.isArray(nextConfigOptions)) {
          const speedOpt = findConfigOption(nextConfigOptions, 'speed')
          if (speedOpt) speedOpt.currentValue = applied.value
        }
      }

      const derived = deriveModelAndMode({
        models: nextModels,
        modes: nextModes,
        configOptions: nextConfigOptions,
      })

      session.sessionMeta = {
        model: derived.model ?? (applied.kind === 'model' ? applied.value : prev.model ?? null),
        mode: derived.mode ?? (applied.kind === 'mode' ? applied.value : prev.mode ?? null),
        speed: derived.speed ?? (applied.kind === 'speed' ? applied.value : prev.speed ?? null),
        models: nextModels,
        modes: nextModes,
        configOptions: nextConfigOptions,
      }
      session.revision += 1
      const runtime = this._buildSessionRuntime(session)
      this._persistSessionMetadata(session)
      const configAt = this._now()
      if (applied.kind === 'mode') {
        this._emitStreamEvent(session, 'mode-update', {
          modeId: runtime?.currentModeId ?? applied.value,
          mode: session.sessionMeta.mode,
          runtime,
        }, configAt)
      }
      this._emitStreamEvent(session, 'config-update', {
        applied,
        configOptions: nextConfigOptions,
        runtime,
      }, configAt)
      this._notify()
      this._emitLog({ verb: 'config', pane: session.paneId, ok: true, reason: null, ms: Math.max(0, this._now() - started) })

      return {
        ok: true,
        sessionId: session.paneId,
        runtime,
        revision: session.revision,
      }
    })
  }

  /**
   * Invoke ACP `authenticate` JSON-RPC method on a live session with `{ methodId }`,
   * clearing `session.authRequired` on success and returning `{ ok, authenticated, methodId, hint? }`.
   */
  async authenticateSession(sessionId, { methodId = null } = {}) {
    const started = this._now()
    const session = this._findSession(sessionId)
    if (!session) {
      this._emitLog({ verb: 'authenticate', pane: nonEmpty(sessionId), ok: false, reason: 'unknown-session', ms: 0 })
      return { ok: false, authenticated: false, reason: 'unknown-session', message: '未找到对应的 ACP 实时会话。' }
    }

    return await this._withLock(session.paneId, async () => {
      const { write, dshPanes } = this._resolvePolicy()
      if (write === 'read-only') {
        this._emitLog({ verb: 'authenticate', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, authenticated: false, reason: 'policy-denied', message: '只读策略下禁止执行 ACP 鉴权操作。' }
      }
      if (write === 'dsh-only' && !dshPanes.has(session.paneId)) {
        this._emitLog({ verb: 'authenticate', pane: session.paneId, ok: false, reason: 'policy-denied', ms: Math.max(0, this._now() - started) })
        return { ok: false, authenticated: false, reason: 'policy-denied', message: '当前写策略不允许操作该 ACP 会话。' }
      }
      if (!session.connected) {
        this._emitLog({ verb: 'authenticate', pane: session.paneId, ok: false, reason: 'session-offline', ms: Math.max(0, this._now() - started) })
        return { ok: false, authenticated: false, reason: 'session-offline', message: 'ACP 会话已离线。' }
      }

      const authMethods = Array.isArray(session.authMethods) ? session.authMethods : []
      const targetMethodId = nonEmpty(methodId) ?? nonEmpty(authMethods[0]?.id) ?? null
      if (!targetMethodId) {
        this._emitLog({ verb: 'authenticate', pane: session.paneId, ok: false, reason: 'invalid-request', ms: Math.max(0, this._now() - started) })
        return { ok: false, authenticated: false, reason: 'invalid-request', message: '未指定鉴权方式 (methodId)。' }
      }

      const matchedMethod = authMethods.find((m) => m.id === targetMethodId) ?? null
      const methodHint = nonEmpty(matchedMethod?.command)
        ?? nonEmpty(matchedMethod?.url)
        ?? nonEmpty(matchedMethod?.description)
        ?? null

      let rpcResult
      try {
        rpcResult = await this._sendRequest(session, 'authenticate', { methodId: targetMethodId }, this._rpcTimeoutMs)
      } catch (error) {
        session.authRequired = true
        const reason = isAuthRequiredError(error) ? 'auth-failed' : (nonEmpty(error?.reason) ?? 'auth-failed')
        const message = nonEmpty(error?.message) ?? 'ACP 鉴权失败。'
        this._emitLog({ verb: 'authenticate', pane: session.paneId, ok: false, reason, ms: Math.max(0, this._now() - started) })
        return {
          ok: false,
          authenticated: false,
          reason,
          methodId: targetMethodId,
          message,
          ...(methodHint ? { hint: methodHint } : {}),
        }
      }

      session.authRequired = false
      session.revision += 1
      this._persistSessionMetadata(session)
      const hint = nonEmpty(rpcResult?.hint ?? rpcResult?.message) ?? methodHint
      const url = nonEmpty(rpcResult?.url) ?? nonEmpty(matchedMethod?.url) ?? null
      this._emitStreamEvent(session, 'auth-update', {
        authenticated: true,
        authRequired: false,
        methodId: targetMethodId,
        ...(hint ? { hint } : {}),
        ...(url ? { url } : {}),
      }, this._now())
      this._notify()
      this._emitLog({ verb: 'authenticate', pane: session.paneId, ok: true, reason: null, ms: Math.max(0, this._now() - started) })

      return {
        ok: true,
        authenticated: true,
        sessionId: session.paneId,
        methodId: targetMethodId,
        revision: session.revision,
        ...(hint ? { hint } : {}),
        ...(url ? { url } : {}),
      }
    })
  }

  /**
   * Load persisted session metadata + prior JSONL frames from acp-history, restart the ACP CLI
   * in its original cwd (re-seeding summary context when supported), and return `{ ok: true, session, frames, resumed: true }`.
   */
  async resumeSession(sessionId, opts = {}) {
    const cleanId = nonEmpty(sessionId)
    if (!cleanId) {
      return { ok: false, resumed: false, reason: 'invalid-request', message: 'ACP sessionId 不能为空。', frames: [] }
    }
    const { write } = this._resolvePolicy()
    if (write === 'read-only') {
      return { ok: false, resumed: false, reason: 'policy-denied', message: '只读策略下禁止恢复 ACP 会话。', frames: [] }
    }

    const effectiveHistoryDir = nonEmpty(opts.historyDir) ?? this._historyDir ?? fleetDataPath('acp-sessions')
    const persisted = getPersistedAcpSession(cleanId, { historyDir: effectiveHistoryDir })
    const existingLive = this._findSession(cleanId)

    const incomingArgv = Array.isArray(opts.argv) ? opts.argv.filter((item) => typeof item === 'string' && item !== '') : []
    const persistedArgv = Array.isArray(persisted?.argv) ? persisted.argv.filter((item) => typeof item === 'string' && item !== '') : []
    const liveArgv = existingLive ? [existingLive.command, ...(existingLive.args ?? [])].filter(Boolean) : []
    const argv = incomingArgv.length > 0 ? incomingArgv : (persistedArgv.length > 0 ? persistedArgv : liveArgv)

    if (!persisted && !existingLive && argv.length === 0 && !nonEmpty(opts.command)) {
      return { ok: false, resumed: false, reason: 'session-not-found', message: '未找到可恢复的 ACP 会话记录。', frames: [] }
    }

    const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? Math.min(opts.limit, MAX_LIMIT) : DEFAULT_LIMIT
    const priorFrames = readHistorySessionFrames(persisted?.id ?? cleanId, {
      limit,
      historyDir: effectiveHistoryDir,
      liveFrames: existingLive ? projectStructuredFrames(existingLive.events) : null,
      normalize: normalizeAcpEventToFrame,
    })

    const command = nonEmpty(opts.command) ?? nonEmpty(persisted?.command) ?? nonEmpty(argv[0]) ?? existingLive?.command ?? null
    const args = Array.isArray(opts.args)
      ? opts.args.filter((item) => typeof item === 'string')
      : (Array.isArray(persisted?.args) && persisted.args.length > 0
        ? persisted.args
        : (argv.length > 1 ? argv.slice(1) : (existingLive?.args ?? [])))

    if (!command) {
      return { ok: false, resumed: false, reason: 'missing-command', message: '历史会话缺少启动命令 (argv)，无法恢复。', frames: priorFrames }
    }

    const rawCwd = nonEmpty(opts.cwd) ?? nonEmpty(persisted?.cwd) ?? existingLive?.cwd ?? ''
    const cwd = rawCwd ? expandTilde(rawCwd) : process.cwd()
    const kind = nonEmpty(opts.kind) ?? nonEmpty(persisted?.agentKind) ?? existingLive?.agentKind ?? 'acp'
    const title = nonEmpty(opts.title) ?? nonEmpty(persisted?.title) ?? nonEmpty(persisted?.name) ?? existingLive?.title ?? normalizeRawId(cleanId)
    const display = nonEmpty(opts.display) ?? nonEmpty(persisted?.name) ?? existingLive?.display ?? title
    const presetId = nonEmpty(opts.presetId) ?? nonEmpty(persisted?.presetId) ?? existingLive?.presetId ?? null

    const effectiveReplayMode = opts.replayMode === 'capture' || opts.replayMode === 'suppress'
      ? opts.replayMode
      : (priorFrames.length > 0 ? 'suppress' : 'capture')
    const contextSummary = buildResumeSummary(priorFrames)

    try {
      const pane = await this.connectSession({
        id: persisted?.id ?? existingLive?.paneId ?? cleanId,
        name: nonEmpty(opts.name) ?? (AGENT_NAME.test(normalizeRawId(persisted?.id ?? cleanId)) ? normalizeRawId(persisted?.id ?? cleanId) : undefined),
        command,
        args,
        cwd,
        env: isPlainObject(opts.env) ? opts.env : undefined,
        kind,
        display,
        title,
        presetId,
        resumeSessionId: nonEmpty(opts.resumeSessionId) ?? persisted?.acpSessionId ?? existingLive?.sessionId ?? null,
        replayMode: effectiveReplayMode,
        replay: opts.replay ?? undefined,
        forceLoad: opts.forceLoad === true,
        strictResume: opts.strictResume === true,
        loadIdleTimeoutMs: opts.loadIdleTimeoutMs,
        loadMaxTimeoutMs: opts.loadMaxTimeoutMs,
        hasSummaryContext: Boolean(contextSummary),
        restoredFrames: priorFrames,
      })

      const live = this._findSession(pane.id)
      const needsHandoffSummary = Boolean(
        live
        && !live.contextSeeded
        && contextSummary
        && opts.skipContextSeed !== true
        && (live.resumedVia === 'summary' || live.resumedVia === 'new'),
      )
      if (live) {
        live.contextSummary = contextSummary
      }

      try {
        recordAcpSession({
          id: pane.id,
          name: display,
          title,
          agentKind: kind,
          presetId,
          acpSessionId: live?.sessionId ?? null,
          argv: [command, ...args],
          command,
          args,
          cwd,
          status: pane.status,
          lastSummary: pane.summary || persisted?.lastSummary || '',
        }, { historyDir: effectiveHistoryDir })
      } catch { /* history update must not fail resume */ }

      return {
        ok: true,
        resumed: true,
        resumedVia: live?.resumedVia ?? 'new',
        ...(live?.resumeFallbackReason ? { resumeFallbackReason: live.resumeFallbackReason } : {}),
        session: pane,
        frames: priorFrames,
        capturedReplayFrames: Array.isArray(live?.capturedReplayFrames) ? live.capturedReplayFrames : [],
        contextSeeded: Boolean(live?.contextSeeded),
        contextSummary,
        pendingHandoffContext: needsHandoffSummary ? contextSummary : null,
      }
    } catch (error) {
      const code = error?.detail?.code ?? error?.code ?? null
      const missingCli = code === 'ENOENT' || code === 'EACCES'
      const authRequired = error?.detail?.authRequired === true || isAuthRequiredError(error)
      const reason = authRequired
        ? 'auth-required'
        : (missingCli ? 'cli-not-found' : (nonEmpty(error?.reason) ?? 'resume-failed'))
      const message = missingCli
        ? `ACP CLI "${command}" 未安装或不可执行 (${code})，无法恢复会话。`
        : (nonEmpty(error?.message) ?? `恢复 ACP 会话失败 (${command})。`)
      return {
        ok: false,
        resumed: false,
        reason,
        message,
        command,
        cwd,
        frames: priorFrames,
        ...(authRequired ? { authRequired: true, authMethods: error?.detail?.authMethods ?? [] } : {}),
      }
    }
  }
}

/**
 * Unified ACP RecoveryStrategy abstraction (R4/R5), ready for ACP v1 and v2 `replayFrom`.
 *
 * `replay`:
 *  - `'none'` -> `session/resume` only (L1a)
 *  - `'full'` -> `session/resume` -> `session/load` with `replayMode` (`'capture' | 'suppress'`) (L1a -> L1b)
 *  - `{ from }` -> ACP v2 `session/resume { replayFrom: from }` with v1 fallback
 */
export class RecoveryStrategy {
  /**
   * @param {{ provider: AcpProvider }} opts
   */
  constructor({ provider } = {}) {
    if (!provider || typeof provider.connectSession !== 'function') {
      throw new TypeError('RecoveryStrategy requires an AcpProvider instance.')
    }
    this._provider = provider
  }

  async recover({
    id,
    nativeSessionId,
    cwd,
    command,
    args = [],
    env,
    kind = 'acp',
    display,
    title,
    presetId,
    replay = 'full',
    replayMode,
    restoredFrames = [],
    strictResume = false,
    forceLoad = false,
    loadIdleTimeoutMs,
    loadMaxTimeoutMs,
    persistCapturedReplay = true,
  } = {}) {
    const effectiveReplayMode = replayMode === 'capture' || replayMode === 'suppress'
      ? replayMode
      : (restoredFrames.length > 0 ? 'suppress' : 'capture')
    const summary = buildResumeSummary(restoredFrames)

    const pane = await this._provider.connectSession({
      id,
      command,
      args,
      cwd,
      env,
      kind,
      display,
      title,
      presetId,
      resumeSessionId: nonEmpty(nativeSessionId),
      replay,
      replayMode: effectiveReplayMode,
      restoredFrames,
      strictResume,
      forceLoad,
      loadIdleTimeoutMs,
      loadMaxTimeoutMs,
      persistCapturedReplay,
      hasSummaryContext: Boolean(summary),
    })

    const live = this._provider._findSession(pane.id)
    const resumedVia = live?.resumedVia ?? pane.resumedVia ?? 'new'
    const level = resumedVia === 'session/resume'
      ? 'L1a'
      : (resumedVia === 'session/load'
        ? 'L1b'
        : (resumedVia === 'adapter-hook' ? 'L2' : 'L3'))
    const pendingHandoffContext = (level === 'L3' && summary) ? summary : null

    return {
      ok: true,
      level,
      resumedVia,
      ...(live?.resumeFallbackReason ? { resumeFallbackReason: live.resumeFallbackReason } : {}),
      pane,
      acpSessionId: live?.sessionId ?? nativeSessionId ?? null,
      capturedReplayFrames: Array.isArray(live?.capturedReplayFrames) ? live.capturedReplayFrames : [],
      pendingHandoffContext,
    }
  }
}
