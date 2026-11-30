import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const MAX_SESSIONS = 80
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '' ? value.trim() : null
const defaultHistoryDir = () => join(homedir(), '.dsh', 'fleet', 'acp-sessions')

function safeId(id) {
  const value = nonEmpty(id)
  if (!value) throw new TypeError('ACP session id must be a non-empty string.')
  const raw = value.startsWith('acp:') ? value.slice(4) : value
  const safe = [...raw].map((char) => {
    const code = char.charCodeAt(0)
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || '-_.'.includes(char) ? char : '_'
  }).join('')
  return safe.slice(0, 120) || 'session'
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

function metadata(input = {}) {
  const now = Date.now()
  const id = nonEmpty(input.id) ?? nonEmpty(input.sessionId)
  if (!id) throw new TypeError('ACP session metadata requires id.')
  const argv = Array.isArray(input.argv) ? input.argv.filter((value) => typeof value === 'string') : []
  return {
    id,
    name: nonEmpty(input.name) ?? id,
    agentKind: nonEmpty(input.agentKind) ?? nonEmpty(input.kind) ?? 'acp',
    argv,
    cwd: nonEmpty(input.cwd) ?? process.cwd(),
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : now,
    status: nonEmpty(input.status) ?? 'idle',
    messageCount: Number.isFinite(input.messageCount) ? input.messageCount : 0,
    lastSummary: typeof input.lastSummary === 'string' ? input.lastSummary : '',
  }
}

export function recordAcpSession(input, { historyDir = defaultHistoryDir() } = {}) {
  const session = metadata(input)
  const sessions = readIndex(historyDir)
  const previous = sessions.find((entry) => entry.id === session.id)
  const merged = previous ? { ...previous, ...session, createdAt: previous.createdAt ?? session.createdAt } : session
  return writeIndex(historyDir, [...sessions.filter((entry) => entry.id !== session.id), merged]).find((entry) => entry.id === session.id)
}

export function appendAcpFrame(id, frame, { historyDir = defaultHistoryDir() } = {}) {
  const sid = safeId(id)
  const { dir } = paths(historyDir)
  const file = join(dir, sid + '.jsonl')
  const entry = object(frame) ? frame : { value: frame }
  appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 })
  const sessions = readIndex(historyDir)
  const current = sessions.find((session) => String(session.id ?? '').replace(/^acp:/, '') === sid)
  if (current) {
    current.updatedAt = Date.now()
    current.messageCount = Number(current.messageCount ?? 0) + 1
    if (typeof entry.text === 'string' && entry.text.trim()) current.lastSummary = entry.text.slice(0, 240)
    writeIndex(historyDir, sessions)
  }
  return entry
}

export function listPersistedAcpSessions({ historyDir = defaultHistoryDir() } = {}) {
  return readIndex(historyDir).sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0)).slice(0, MAX_SESSIONS)
}

export function readAcpHistory(id, limit = 80, { historyDir = defaultHistoryDir() } = {}) {
  const sid = safeId(id)
  const { dir } = paths(historyDir)
  const file = join(dir, sid + '.jsonl')
  if (!existsSync(file)) return []
  const max = Number.isInteger(limit) && limit > 0 ? limit : 80
  return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-max).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

export { defaultHistoryDir }
