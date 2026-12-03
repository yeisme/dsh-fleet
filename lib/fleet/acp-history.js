import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fleetDataPath } from '../core/fleet-paths.js'

const MAX_SESSIONS = 80
const MAX_FRAME_LIMIT = 500
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '' ? value.trim() : null
const defaultHistoryDir = () => fleetDataPath('acp-sessions')

function canonicalRawId(id) {
  const value = nonEmpty(id)
  if (!value) return null
  return value.startsWith('acp:') ? value.slice(4) : value
}

function safeId(id) {
  const raw = canonicalRawId(id)
  if (!raw) throw new TypeError('ACP session id must be a non-empty string.')
  const safe = [...raw].map((char) => {
    const code = char.charCodeAt(0)
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || '-_.'.includes(char) ? char : '_'
  }).join('')
  return safe.slice(0, 120) || 'session'
}

function sameSessionId(a, b) {
  const rawA = canonicalRawId(a)
  const rawB = canonicalRawId(b)
  if (!rawA || !rawB) return false
  if (rawA === rawB) return true
  try { return safeId(rawA) === safeId(rawB) } catch { return false }
}

function paths(historyDir) {
  const dir = resolve(historyDir ?? defaultHistoryDir())
  mkdirSync(dir, { recursive: true })
  return { dir, index: join(dir, 'index.json') }
}

function readIndex(historyDir) {
  const { index } = paths(historyDir)
  try {
    const parsed = JSON.parse(readFileSync(index, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter(object) : []
  } catch { return [] }
}

function writeIndex(historyDir, sessions) {
  const { index } = paths(historyDir)
  const sorted = [...sessions].sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0)).slice(0, MAX_SESSIONS)
  writeFileSync(index, JSON.stringify(sorted, null, 2) + '\n', { mode: 0o600 })
  return sorted
}

function metadata(input = {}, previous = null) {
  const now = Date.now()
  const id = nonEmpty(input.id) ?? nonEmpty(input.paneId) ?? nonEmpty(input.sessionId)
  if (!id) throw new TypeError('ACP session metadata requires id.')
  const incomingArgv = Array.isArray(input.argv) ? input.argv.filter((value) => typeof value === 'string' && value !== '') : []
  const prevArgv = Array.isArray(previous?.argv) ? previous.argv.filter((value) => typeof value === 'string' && value !== '') : []
  const argv = incomingArgv.length > 0 ? incomingArgv : prevArgv
  const command = nonEmpty(input.command) ?? nonEmpty(previous?.command) ?? argv[0] ?? null
  const args = Array.isArray(input.args)
    ? input.args.filter((value) => typeof value === 'string')
    : (Array.isArray(previous?.args) && previous.args.length > 0 ? previous.args : argv.slice(1))
  const prevMsgCount = Number.isFinite(previous?.messageCount) ? previous.messageCount : 0
  const messageCount = Number.isFinite(input.messageCount) ? input.messageCount : prevMsgCount
  const prevFrameCount = Number.isFinite(previous?.frameCount) ? previous.frameCount : prevMsgCount
  const frameCount = Number.isFinite(input.frameCount) ? input.frameCount : Math.max(prevFrameCount, messageCount)
  const prevTurnCount = Number.isFinite(previous?.turnCount) ? previous.turnCount : 0
  const turnCount = Number.isFinite(input.turnCount) ? input.turnCount : prevTurnCount
  const incomingSummary = typeof input.lastSummary === 'string' ? input.lastSummary.trim() : ''
  const lastSummary = incomingSummary || (typeof previous?.lastSummary === 'string' ? previous.lastSummary : '')
  const name = nonEmpty(input.name) ?? nonEmpty(previous?.name) ?? id
  const title = nonEmpty(input.title) ?? nonEmpty(previous?.title) ?? name
  const presetId = nonEmpty(input.presetId) ?? nonEmpty(previous?.presetId) ?? null
  const protocolSessionId = nonEmpty(input.acpSessionId) ?? (input.sessionId && input.sessionId !== id ? nonEmpty(input.sessionId) : null) ?? nonEmpty(previous?.acpSessionId) ?? null
  return {
    id,
    name,
    title,
    agentKind: nonEmpty(input.agentKind) ?? nonEmpty(input.kind) ?? nonEmpty(previous?.agentKind) ?? 'acp',
    ...(presetId ? { presetId } : {}),
    ...(protocolSessionId ? { acpSessionId: protocolSessionId } : {}),
    argv,
    ...(command ? { command, args } : {}),
    cwd: nonEmpty(input.cwd) ?? nonEmpty(previous?.cwd) ?? process.cwd(),
    createdAt: Number.isFinite(previous?.createdAt) ? previous.createdAt : (Number.isFinite(input.createdAt) ? input.createdAt : now),
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : now,
    status: nonEmpty(input.status) ?? nonEmpty(previous?.status) ?? 'idle',
    messageCount,
    frameCount,
    turnCount,
    lastSummary,
  }
}

export function recordAcpSession(input, { historyDir = defaultHistoryDir() } = {}) {
  const sessions = readIndex(historyDir)
  const incomingId = nonEmpty(input?.id) ?? nonEmpty(input?.paneId) ?? nonEmpty(input?.sessionId)
  const previous = incomingId ? (sessions.find((entry) => entry.id === incomingId || sameSessionId(entry.id, incomingId)) ?? null) : null
  const merged = metadata(input, previous)
  const remaining = sessions.filter((entry) => entry !== previous && entry.id !== merged.id && !sameSessionId(entry.id, merged.id))
  return writeIndex(historyDir, [...remaining, merged]).find((entry) => entry.id === merged.id)
}

export function appendAcpFrame(id, frame, { historyDir = defaultHistoryDir() } = {}) {
  const sid = safeId(id)
  const { dir } = paths(historyDir)
  const file = join(dir, sid + '.jsonl')
  const entry = object(frame) ? frame : { value: frame }
  appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 })
  const sessions = readIndex(historyDir)
  const current = sessions.find((session) => sameSessionId(session.id, id) || String(session.id ?? '').replace(/^acp:/, '') === sid)
  if (current) {
    current.updatedAt = Number.isFinite(entry.at) ? entry.at : Date.now()
    current.messageCount = Number(current.messageCount ?? 0) + 1
    current.frameCount = Math.max(Number(current.frameCount ?? 0) + 1, current.messageCount)
    if (entry.kind === 'user' || entry.role === 'user' || entry.type === 'prompt') {
      current.turnCount = Number(current.turnCount ?? 0) + 1
    }
    if (typeof entry.text === 'string' && entry.text.trim()) current.lastSummary = entry.text.trim().slice(0, 240)
    writeIndex(historyDir, sessions)
  }
  return entry
}

export function listPersistedAcpSessions({ historyDir = defaultHistoryDir() } = {}) {
  return readIndex(historyDir).sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0)).slice(0, MAX_SESSIONS)
}

export function getPersistedAcpSession(id, { historyDir = defaultHistoryDir() } = {}) {
  if (!nonEmpty(id)) return null
  return readIndex(historyDir).find((entry) => entry.id === id || sameSessionId(entry.id, id)) ?? null
}

export function readAcpHistory(id, limit = 80, { historyDir = defaultHistoryDir() } = {}) {
  const sid = safeId(id)
  const { dir } = paths(historyDir)
  const file = join(dir, sid + '.jsonl')
  if (!existsSync(file)) return []
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_FRAME_LIMIT) : 80
  return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-max).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

function frameMergeKey(frame, index, origin) {
  if (object(frame) && nonEmpty(frame.id)) return `id:${frame.id}`
  if (object(frame) && Number.isInteger(frame.seq) && frame.seq > 0 && nonEmpty(frame.kind)) {
    return `seq:${frame.seq}:${frame.kind}`
  }
  return `${origin}:${index}`
}

/**
 * Read normalized structured frames combining durable JSONL history and optional live buffer.
 * Deduplicates frames by id (preferring fresher live entries) while preserving chronological order.
 */
export function getSessionFrames(sessionId, { limit = 80, historyDir = defaultHistoryDir(), liveFrames = null, normalize = null } = {}) {
  if (!nonEmpty(sessionId)) return []
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_FRAME_LIMIT) : 80
  const readCap = Math.min(MAX_FRAME_LIMIT, Math.max(max * 2, 160))
  let persisted = []
  try {
    persisted = readAcpHistory(sessionId, readCap, { historyDir })
  } catch {
    persisted = []
  }

  const applyNormalize = (raw, fallbackSeq) => {
    if (!object(raw)) return null
    if (typeof normalize === 'function') {
      const normalized = normalize(raw, { seq: Number.isInteger(raw.seq) ? raw.seq : fallbackSeq })
      return normalized ?? null
    }
    return structuredClone(raw)
  }

  const merged = new Map()
  let seqCounter = 0

  for (let i = 0; i < persisted.length; i += 1) {
    seqCounter += 1
    const item = applyNormalize(persisted[i], seqCounter)
    if (!item) continue
    merged.set(frameMergeKey(item, i, 'history'), item)
  }

  if (Array.isArray(liveFrames)) {
    for (let i = 0; i < liveFrames.length; i += 1) {
      seqCounter += 1
      const item = applyNormalize(liveFrames[i], seqCounter)
      if (!item) continue
      merged.set(frameMergeKey(item, i, 'live'), item)
    }
  }

  const all = [...merged.values()]
  return all.slice(-max)
}

export { defaultHistoryDir, safeId, sameSessionId }
