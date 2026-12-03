/**
 * Zed-Style Native ACP History Import Pipeline & 4-Level Recovery State Machine.
 *
 * State machine:
 *   discovered -> importing -> resolving -> live | degraded | imported | needs-auth | failed
 *
 * Error classification:
 *   - `auth-required` -> `needs-auth` (no downgrade)
 *   - `cli-not-found` -> `failed` (no downgrade)
 *   - `-32601`        -> next recovery level (L1a -> L1b -> L2 -> L3)
 *   - `-32602`        -> L3 (`degraded` + single-shot `pendingHandoffContext`)
 *
 * Invariants:
 *   - Deterministic session ID: `bindingSessionId('acp', `${family}-${nativeSessionId}`)`
 *   - Repeated imports reuse the existing session and return `{ ok: true, sessionId, reused: true }`
 *   - Imported bindings carry `origin: 'import'`, `pinned: true` (protected from `active-24h` archive)
 *   - Default 200-turn backfill cap (`historyTurns`), yielding every 50 events, independent `importWatermark`
 *   - Emits SSE events on `acp-history` channel: `history-updated`, `import-progress`, `import-done`
 *
 * V26 additions:
 *   - `importHistory({ async: true })` returns at once with `{ ok, importId, status: 'running' }` and finishes in the
 *     background; the job (`getImport`) reports `{ phase, done, total }` in turns plus `resumedVia` when settled.
 *     A second async import of a key that is still running returns the same `importId`.
 *   - A read-only copy imported with `mode: 'continue'` is UPGRADED in place (same sessionId, no duplicated events or
 *     JSONL) through the same recovery ladder as a fresh import.
 *   - Imported sessions are titled agent > native title > first user message > engine label; a read-only copy also
 *     keeps `forkContext`, the handoff summary "Fork 到 DSH 原生" pre-fills into a new native chat.
 */
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import nodeFs from 'node:fs'
import os from 'node:os'
import { resolveGitProjectRoot } from '../core/fleet-paths.js'
import { bindingSessionId, buildHandoffSummary } from './dsh-workspace-sync.js'
import { SessionEventMirror, deriveTitleFromUserText, isOpaqueSessionTitle } from './session-event-mirror.js'
import { RecoveryStrategy, buildResumeSummary } from '../fleet/providers/acp.js'
import { resolvePresetById } from '../fleet/acp-discovery.js'
import { getCachedCapabilities, probePresetCapabilities, resolvePresetCommandSpec } from '../fleet/acp-capabilities.js'
import { listPersistedAcpSessions } from '../fleet/acp-history.js'
import {
  computeHistoryFingerprint,
  deduplicateHistoryEntries,
  readTranscriptFramesForImport,
  readTranscriptPreview,
  scanLocalTranscripts,
} from '../transcripts/scanner.js'
import { createHistoryIndexStore } from '../memory/history-index.js'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

const DEFAULT_HISTORY_TURNS = 200
const DEFAULT_YIELD_EVERY = 50
const MAX_RETAINED_JOBS = 200
const JOB_RETENTION_MS = 30 * 60_000
const RUNNING_PHASES = new Set(['queued', 'backfill', 'resolving'])

const ENGINE_LABELS = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'AGY',
  pi: 'Pi',
  gemini: 'Gemini CLI',
  cursor: 'Cursor Agent',
})

/** "Claude Code" for a `claude` history family: the last-resort title of an imported conversation. */
export function engineLabelForHistory(family, presetId = null) {
  const preset = resolvePresetById(presetId ?? family)
  if (preset?.name) return preset.name.replace(/\s*\(ACP\)\s*$/i, '')
  const key = String(family ?? '').trim().toLowerCase()
  if (ENGINE_LABELS[key]) return ENGINE_LABELS[key]
  return key ? `${key[0].toUpperCase()}${key.slice(1)}` : 'ACP'
}

const isUserFrame = (frame) => frame?.kind === 'prompt' || frame?.kind === 'user' || frame?.role === 'user'

function firstUserTextFromFrames(frames) {
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (isUserFrame(frame) && nonEmpty(frame?.text)) return frame.text
  }
  return ''
}

function countUserFrames(frames) {
  let n = 0
  for (const frame of Array.isArray(frames) ? frames : []) if (isUserFrame(frame)) n += 1
  return n
}

/** `claude:abc-123` -> `{ family: 'claude', nativeSessionId: 'abc-123' }` */
function splitHistoryKey(key) {
  const idx = String(key ?? '').indexOf(':')
  if (idx <= 0) return null
  const family = String(key).slice(0, idx).trim().toLowerCase()
  const nativeSessionId = String(key).slice(idx + 1).trim()
  return family && nativeSessionId ? { family, nativeSessionId } : null
}

/** A binding stands in for a history entry that the index no longer holds. */
function entryFromBinding(binding, key, derived) {
  return {
    key,
    engine: nonEmpty(binding.family) ?? nonEmpty(binding.agentKind) ?? derived.family,
    nativeSessionId: nonEmpty(binding.nativeSessionId) ?? derived.nativeSessionId,
    presetId: nonEmpty(binding.presetId),
    cwd: nonEmpty(binding.cwd) ?? nonEmpty(binding.workspacePath),
    title: nonEmpty(binding.title) ?? '',
    createdAt: binding.createdAt ?? null,
    transcriptPath: null,
    lastUser: '',
    lastAssistant: '',
  }
}

const PUBLIC_BINDING_KEYS = Object.freeze([
  'sessionId', 'runtime', 'paneId', 'origin', 'pinned', 'family', 'agentKind', 'nativeSessionId', 'presetId',
  'workspaceId', 'workspacePath', 'cwd', 'title', 'titleSource', 'mode', 'historyState', 'truncatedTurns', 'recovery', 'hidden',
  'running', 'status', 'createdAt', 'updatedAt', 'forkContext', 'disconnect',
])

/** The slice of a binding a client needs to repaint a session at once (no watermarks, no pending summaries). */
function publicBinding(binding) {
  if (!isPlainObject(binding)) return null
  const out = {}
  for (const key of PUBLIC_BINDING_KEYS) if (binding[key] !== undefined) out[key] = binding[key]
  return out
}

/** Has anything of this conversation already been mirrored into the DSH session? (then a replay must not be again) */
function hasMirroredHistory(binding, dshSession) {
  if ((binding?.importWatermark?.importedCount ?? 0) > 0) return true
  try {
    const events = typeof dshSession?.snapshotEvents === 'function' ? dshSession.snapshotEvents() : []
    return events.some((ev) => ev?.type === 'user/message' || ev?.type === 'assistant/message')
  } catch {
    return false
  }
}

export function classifyImportError(error) {
  const code = String(error?.detail?.code ?? error?.code ?? '')
  const reason = nonEmpty(error?.reason) ?? ''
  const msg = String(error?.message ?? '')
  if (
    reason === 'auth-required'
    || error?.detail?.authRequired === true
    || code === '-32000'
    || /auth(?:entication)?\s+required|unauthorized|not logged in|invalid api key/i.test(msg)
  ) {
    return {
      kind: 'auth-required',
      state: 'needs-auth',
      code: code || '-32000',
      message: msg || 'Authentication required for ACP agent.',
      authMethods: Array.isArray(error?.detail?.authMethods) ? error.detail.authMethods : [],
      downgrade: false,
    }
  }
  if (
    reason === 'cli-not-found'
    || code === 'ENOENT'
    || code === 'EACCES'
    || /unavailable \(ENOENT\)|unavailable \(EACCES\)/i.test(msg)
  ) {
    return {
      kind: 'cli-not-found',
      state: 'failed',
      code: code || 'ENOENT',
      message: msg || 'ACP CLI binary not found or not executable.',
      downgrade: false,
    }
  }
  if (code === '-32601') {
    return {
      kind: 'method-not-found',
      state: 'resolving',
      code: '-32601',
      message: msg || 'Method not supported by ACP agent.',
      downgrade: 'next-level',
    }
  }
  if (code === '-32602') {
    return {
      kind: 'invalid-params',
      state: 'degraded',
      code: '-32602',
      message: msg || 'ACP session identifier not recognized; degrading to L3 summary.',
      downgrade: 'L3',
    }
  }
  return {
    kind: reason || 'import-failed',
    state: 'failed',
    code: code || 'IMPORT_FAILED',
    message: msg || 'ACP history import failed.',
    downgrade: false,
  }
}

export function deterministicImportSessionId(family, nativeSessionId) {
  const cleanFamily = String(family ?? 'acp').trim().toLowerCase() || 'acp'
  const cleanNative = String(nativeSessionId ?? '').trim()
  return bindingSessionId('acp', `${cleanFamily}-${cleanNative}`)
}

export class AcpHistoryImporter {
  #historyIndex
  #acp
  #provider
  #bindingStore
  #sessions
  #workspaceRegistry
  #eventMirror
  #home
  #fs
  #historyDir
  #capabilitiesPath
  #now
  #events = new EventEmitter()
  #imports = new Map()
  #idempotencyMap = new Map()
  #running = new Map()
  #keyLocks = new Map()
  #scannedOnce = false

  constructor({
    historyIndex = null,
    dbFile = null,
    disableSqlite = false,
    acp = null,
    provider = null,
    bindingStore = null,
    sessions = null,
    workspaceRegistry = null,
    eventMirror = null,
    home = os.homedir(),
    fs = nodeFs,
    historyDir = null,
    capabilitiesPath = null,
    now = Date.now,
  } = {}) {
    this.#historyIndex = historyIndex ?? createHistoryIndexStore({
      ...(dbFile ? { file: dbFile } : {}),
      disableSqlite,
    })
    this.#acp = acp
    this.#provider = provider ?? acp?.provider ?? null
    this.#bindingStore = bindingStore
    this.#sessions = sessions
    this.#workspaceRegistry = workspaceRegistry
    this.#eventMirror = eventMirror ?? (bindingStore ? new SessionEventMirror({ bindingStore, sessions }) : null)
    this.#home = home
    this.#fs = fs
    this.#historyDir = historyDir
    this.#capabilitiesPath = capabilitiesPath
    this.#now = typeof now === 'function' ? now : Date.now
    this.#events.setMaxListeners(0)
  }

  setHostServices({ sessions, workspaceRegistry } = {}) {
    if (sessions !== undefined) this.#sessions = sessions
    if (workspaceRegistry !== undefined) this.#workspaceRegistry = workspaceRegistry
  }

  get historyIndex() {
    return this.#historyIndex
  }

  onEvent(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function')
    this.#events.on('acp-history', listener)
    return () => { this.#events.off('acp-history', listener) }
  }

  #emit(event, data = {}) {
    this.#events.emit('acp-history', {
      channel: 'acp-history',
      event,
      data,
      timestamp: this.#now(),
    })
  }

  /**
   * Scan local transcript stores incrementally (zero subprocess spawns) and merge persisted fleet history.
   */
  scanLocal({ engines = ['claude', 'codex', 'agy', 'pi'] } = {}) {
    const localRes = scanLocalTranscripts({
      home: this.#home,
      fs: this.#fs,
      engines,
      historyIndex: this.#historyIndex,
    })

    // Also merge persisted fleet ACP sessions if historyDir is configured
    if (this.#historyDir) {
      try {
        const persisted = listPersistedAcpSessions({ historyDir: this.#historyDir })
        const fleetEntries = []
        for (const item of persisted) {
          const nativeId = nonEmpty(item.acpSessionId) ?? nonEmpty(item.id)?.replace(/^acp:/i, '')
          const family = nonEmpty(item.agentKind)?.toLowerCase() ?? 'acp'
          if (!nativeId) continue
          const cwd = nonEmpty(item.cwd)
          const projectRoot = cwd ? (nonEmpty(resolveGitProjectRoot(cwd)?.projectPath) ?? cwd) : null
          fleetEntries.push({
            key: `${family}:${nativeId}`,
            engine: family,
            presetId: nonEmpty(item.presetId),
            nativeSessionId: nativeId,
            cwd,
            projectRoot,
            title: item.title || item.name || nativeId,
            createdAt: item.createdAt ?? item.updatedAt ?? this.#now(),
            updatedAt: item.updatedAt ?? item.createdAt ?? this.#now(),
            messageCount: item.messageCount ?? item.frameCount ?? 0,
            lastUser: '',
            lastAssistant: item.lastSummary ?? '',
            sources: ['fleet-history'],
            capabilities: { resume: 'summary' },
            fingerprint: computeHistoryFingerprint({
              family,
              cwd,
              firstUser: item.title || '',
              createdAt: item.createdAt ?? 0,
              fs: this.#fs,
            }),
          })
        }
        if (fleetEntries.length > 0) {
          this.#historyIndex.upsertBatch(fleetEntries)
        }
      } catch { /* best-effort persisted merge */ }
    }

    this.#scannedOnce = true
    return localRes
  }

  /**
   * Merge remote `session/list` results into `history_index` (deduplicated) and broadcast `history-updated`.
   */
  mergeRemoteSessions({ engine, presetId = null, sessions = [], capabilities = null } = {}) {
    const cleanEngine = nonEmpty(engine)?.toLowerCase() ?? 'acp'
    const normalized = []
    for (const item of Array.isArray(sessions) ? sessions : []) {
      const nativeId = nonEmpty(item?.sessionId ?? item?.id)
      if (!nativeId) continue
      const cwd = nonEmpty(item?.cwd)
      const projectRoot = cwd ? (nonEmpty(resolveGitProjectRoot(cwd)?.projectPath) ?? cwd) : null
      const updatedAt = item?.updatedAt ? (Date.parse(item.updatedAt) || this.#now()) : this.#now()
      const createdAt = item?.createdAt ? (Date.parse(item.createdAt) || updatedAt) : updatedAt
      const title = nonEmpty(item?.title) ?? nativeId
      const resumeCap = capabilities?.resume
        ? 'acp-resume'
        : (capabilities?.loadSession ? 'acp-load' : 'summary')
      normalized.push({
        key: `${cleanEngine}:${nativeId}`,
        engine: cleanEngine,
        presetId: nonEmpty(presetId),
        nativeSessionId: nativeId,
        cwd,
        projectRoot,
        title,
        createdAt,
        updatedAt,
        messageCount: Number.isFinite(item?.messageCount) ? item.messageCount : 0,
        lastUser: '',
        lastAssistant: '',
        sources: ['acp-list'],
        capabilities: { resume: resumeCap },
        fingerprint: computeHistoryFingerprint({
          family: cleanEngine,
          cwd,
          firstUser: title,
          createdAt,
          fs: this.#fs,
        }),
      })
    }
    const deduped = deduplicateHistoryEntries(normalized)
    const upserted = this.#historyIndex.upsertBatch(deduped)
    if (upserted.length > 0) {
      this.#emit('history-updated', {
        engine: cleanEngine,
        count: upserted.length,
        keys: upserted.map((u) => u.key),
      })
    }
    return upserted
  }

  /**
   * List indexed ACP history (`GET /plugin/fleet/acp/history`).
   * Cold open performs 0 subprocess spawns; remote `session/list` is only triggered when `refresh: true`
   * AND the engine's cached capability advertises `list: true` (or explicit `remoteSpec` is passed).
   */
  async listHistory({
    workspacePath = null,
    engine = null,
    q = null,
    cursor = null,
    limit = 50,
    refresh = false,
    remoteSpec = null,
  } = {}) {
    if (!this.#scannedOnce || refresh) {
      this.scanLocal()
    }

    // Optional remote enrichment only when explicitly refreshing or remoteSpec provided
    if (refresh && this.#provider && typeof this.#provider.listRemoteSessions === 'function') {
      const targetSpec = isPlainObject(remoteSpec) ? remoteSpec : null
      if (targetSpec) {
        try {
          const listRes = await this.#provider.listRemoteSessions({
            ...targetSpec,
            cwd: targetSpec.cwd ?? workspacePath ?? process.cwd(),
            paginate: true,
            refresh: true,
          })
          if (listRes?.ok && listRes.supported && Array.isArray(listRes.sessions)) {
            this.mergeRemoteSessions({
              engine: targetSpec.engine ?? engine ?? 'acp',
              presetId: targetSpec.presetId ?? null,
              sessions: listRes.sessions,
              capabilities: targetSpec.capabilities ?? null,
            })
          }
        } catch { /* remote enrichment failure never breaks local list */ }
      } else if (engine && engine !== 'all') {
        const spec = resolvePresetCommandSpec(engine)
        if (spec?.command) {
          const cached = getCachedCapabilities(
            { binPath: spec.command, argv: spec.args },
            this.#capabilitiesPath ? { filePath: this.#capabilitiesPath } : {},
          )
          if (cached?.capabilities?.list === true) {
            void this.#provider.listRemoteSessions({
              command: spec.command,
              args: spec.args,
              cwd: workspacePath ?? process.cwd(),
              paginate: true,
              refresh: true,
            }).then((listRes) => {
              if (listRes?.ok && listRes.supported && Array.isArray(listRes.sessions)) {
                this.mergeRemoteSessions({
                  engine,
                  presetId: spec.presetId,
                  sessions: listRes.sessions,
                  capabilities: cached.capabilities,
                })
              }
            }).catch(() => {})
          }
        }
      }
    }

    const res = this.#historyIndex.query({
      workspacePath,
      engine,
      q,
      cursor,
      limit,
    })

    return {
      ok: true,
      items: res.items,
      nextCursor: res.nextCursor,
      total: res.total,
      storageMode: this.#historyIndex.mode,
    }
  }

  /**
   * Preview recent turns for an indexed history entry (`GET /plugin/fleet/acp/history/:key/preview`).
   */
  async previewHistory(key, { turns = 1 } = {}) {
    const entry = this.#historyIndex.get(key)
    if (!entry) {
      return { ok: false, reason: 'not-found', message: `History entry not found: ${key}` }
    }
    const preview = await readTranscriptPreview(entry, {
      turns,
      home: this.#home,
      fs: this.#fs,
    })
    return {
      ok: true,
      key: entry.key,
      entry,
      ...preview,
    }
  }

  getImport(importId) {
    const rec = this.#imports.get(String(importId ?? ''))
    return rec ? { ...rec } : null
  }

  async #getBinding(sessionId) {
    return typeof this.#bindingStore?.get === 'function'
      ? await Promise.resolve(this.#bindingStore.get(sessionId)).catch(() => null)
      : null
  }

  async #getSession(sessionId) {
    return typeof this.#sessions?.get === 'function'
      ? await Promise.resolve(this.#sessions.get(sessionId)).catch(() => null)
      : null
  }

  /** Serialise the check-then-launch of one key, so two requests can never both decide "nothing is running". */
  #withKeyLock(key, fn) {
    const prev = this.#keyLocks.get(key) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    this.#keyLocks.set(key, next)
    void next.catch(() => {}).finally(() => {
      if (this.#keyLocks.get(key) === next) this.#keyLocks.delete(key)
    })
    return next
  }

  #createRecord({ cleanKey, sessionId, normalizedMode }, { upgrade = false } = {}) {
    return {
      importId: `imp-${randomBytes(4).toString('hex')}`,
      key: cleanKey,
      sessionId,
      reused: upgrade,
      ...(upgrade ? { upgraded: true } : {}),
      state: 'importing',
      mode: normalizedMode,
      recovery: null,
      historyState: 'full',
      truncatedTurns: 0,
      importedEvents: 0,
      pendingHandoffContext: null,
      error: null,
      createdAt: this.#now(),
      completedAt: null,
      // V26 job view: what `GET .../imports/:importId` reports while the work runs
      status: 'running',
      phase: 'queued',
      done: 0,
      total: 0,
      unit: 'turn',
      resumedVia: null,
      binding: null,
    }
  }

  #jobView(record) {
    return {
      importId: record.importId,
      key: record.key,
      sessionId: record.sessionId,
      status: record.status,
      phase: record.phase,
      done: record.done,
      total: record.total,
      unit: record.unit,
      mode: record.mode,
      state: record.state,
      ...(record.reused ? { reused: true } : {}),
      ...(record.upgraded ? { upgraded: true } : {}),
    }
  }

  #setPhase(record, phase, state = record.state) {
    record.phase = phase
    record.state = state
    this.#emit('import-progress', {
      importId: record.importId,
      key: record.key,
      sessionId: record.sessionId,
      state,
      phase,
      done: record.done,
      total: record.total,
      unit: record.unit,
      processed: record.done,
    })
  }

  #setProgress(record, done, total) {
    record.done = done
    record.total = total
    this.#emit('import-progress', {
      importId: record.importId,
      key: record.key,
      sessionId: record.sessionId,
      state: record.state,
      phase: record.phase,
      done,
      total,
      unit: record.unit,
      processed: done,
    })
  }

  /** Close a job: terminal `phase`, a `status` a poller can stop on, and the binding a client can repaint from. */
  #settle(record, phase, binding = null) {
    record.phase = phase
    record.status = phase === 'done' ? 'done' : 'failed'
    record.completedAt = record.completedAt ?? this.#now()
    record.resumedVia = record.recovery?.resumedVia ?? null
    if (phase === 'done' && record.total > 0) record.done = record.total
    if (binding) record.binding = publicBinding(binding)
    this.#pruneJobs()
  }

  #failRecord(record, error) {
    const classified = classifyImportError(error)
    record.state = classified.state
    record.error = {
      reason: classified.kind,
      code: classified.code,
      message: classified.message,
      ...(classified.authMethods?.length ? { authMethods: classified.authMethods } : {}),
    }
    record.completedAt = this.#now()
    this.#settle(record, classified.state === 'needs-auth' ? 'needs-auth' : 'failed')
    this.#emit('import-done', { ...record })
    return classified
  }

  /** Finished jobs are kept for a while so a slow poller still sees its result, then dropped (bounded memory). */
  #pruneJobs() {
    const now = this.#now()
    const finished = []
    for (const [id, rec] of this.#imports) {
      if (rec.completedAt === null || rec.completedAt === undefined) continue
      if (now - rec.completedAt > JOB_RETENTION_MS) this.#imports.delete(id)
      else finished.push([id, rec])
    }
    if (this.#imports.size > MAX_RETAINED_JOBS) {
      finished.sort((a, b) => a[1].completedAt - b[1].completedAt)
      for (const [id] of finished) {
        if (this.#imports.size <= MAX_RETAINED_JOBS) break
        this.#imports.delete(id)
      }
    }
    for (const [idem, id] of this.#idempotencyMap) {
      if (!this.#imports.has(id)) this.#idempotencyMap.delete(idem)
    }
  }

  /**
   * Import a discovered history entry into DSH (`POST /plugin/fleet/acp/history/import`).
   * Deterministic session ID ensures repeated imports reuse the existing session with 0 duplicate events.
   *
   * `async: true` returns `{ ok: true, importId, status: 'running', ... }` straight away and finishes in the
   * background (follow it with `getImport`). Without it the call resolves with the finished result, as always.
   * Importing a key that is already a read-only copy with `mode: 'continue'` upgrades that same session in place.
   */
  async importHistory({
    key,
    mode = 'continue',
    workspacePath = null,
    presetId = null,
    strategy = null,
    historyTurns = DEFAULT_HISTORY_TURNS,
    idempotencyKey = null,
    command = null,
    args = null,
    env = null,
    strictResume = false,
    forceLoad = false,
    async: runAsync = false,
  } = {}) {
    const cleanKey = nonEmpty(key)
    if (!cleanKey) {
      return { ok: false, reason: 'invalid-request', message: 'key is required for history import.' }
    }
    const params = {
      cleanKey,
      normalizedMode: mode === 'readonly' ? 'readonly' : 'continue',
      cleanIdem: nonEmpty(idempotencyKey),
      wantsAsync: runAsync === true || runAsync === 'true' || runAsync === 1 || runAsync === '1',
      workspacePath,
      presetId,
      strategy,
      historyTurns,
      command,
      args,
      env,
      strictResume,
      forceLoad,
    }
    return await this.#withKeyLock(cleanKey, () => this.#importLocked(params))
  }

  async #importLocked(params) {
    const { cleanKey, normalizedMode, cleanIdem, wantsAsync } = params

    if (cleanIdem && this.#idempotencyMap.has(cleanIdem)) {
      const priorImportId = this.#idempotencyMap.get(cleanIdem)
      const priorRecord = this.#imports.get(priorImportId)
      if (priorRecord && priorRecord.sessionId) {
        return {
          ok: true,
          importId: priorRecord.importId,
          sessionId: priorRecord.sessionId,
          reused: true,
          state: priorRecord.state,
          mode: priorRecord.mode,
          recovery: priorRecord.recovery,
          historyState: priorRecord.historyState,
          status: priorRecord.status,
          phase: priorRecord.phase,
          done: priorRecord.done,
          total: priorRecord.total,
        }
      }
    }

    // The same key may only run once at a time. An async caller joins the running job; a sync caller waits for it
    // and then lands on the ordinary "already imported" path below.
    const running = this.#running.get(cleanKey)
    if (running) {
      if (wantsAsync) {
        const rec = this.#imports.get(running.importId)
        return { ok: true, joined: true, ...this.#jobView(rec), status: 'running' }
      }
      await running.promise.catch(() => {})
    }

    const target = await this.#resolveTarget(cleanKey)
    if (!target) {
      return { ok: false, reason: 'not-found', message: `History entry not found: ${cleanKey}` }
    }
    const { existingBinding, sessionId } = target
    const usable = Boolean(existingBinding && !existingBinding.purgedAt && existingBinding.hidden !== true)

    // Idempotent reuse if the binding already exists and is not purged. The one exception is the upgrade of a
    // read-only copy: asking to continue a read-only copy must actually make it continuable.
    if (usable && !(existingBinding.mode === 'archive' && normalizedMode === 'continue')) {
      const importId = `imp-${randomBytes(4).toString('hex')}`
      const reusedRecord = {
        importId,
        key: cleanKey,
        sessionId,
        reused: true,
        state: existingBinding.mode === 'archive' ? 'imported' : 'live',
        mode: existingBinding.mode === 'archive' ? 'readonly' : 'continue',
        recovery: existingBinding.recovery ?? null,
        historyState: existingBinding.historyState ?? 'full',
        importedEvents: 0,
        createdAt: this.#now(),
        completedAt: this.#now(),
        status: 'done',
        phase: 'done',
        done: 0,
        total: 0,
        unit: 'turn',
        resumedVia: existingBinding.recovery?.resumedVia ?? null,
        binding: publicBinding(existingBinding),
      }
      this.#imports.set(importId, reusedRecord)
      if (cleanIdem) this.#idempotencyMap.set(cleanIdem, importId)
      this.#pruneJobs()
      return { ok: true, ...reusedRecord }
    }

    const upgrade = usable
    const record = this.#createRecord({ cleanKey, sessionId, normalizedMode }, { upgrade })
    this.#imports.set(record.importId, record)
    if (cleanIdem) this.#idempotencyMap.set(cleanIdem, record.importId)
    const full = { ...params, ...target }
    const run = () => (upgrade ? this.#runUpgrade(record, full) : this.#runImport(record, full))

    if (!wantsAsync) {
      return await this.#track(cleanKey, record, (async () => {
        try {
          return await run()
        } catch (error) {
          this.#failRecord(record, error)
          throw error
        }
      })())
    }

    // Background: hand control back first (a macrotask, so the caller sees `running` before any work happens).
    const work = new Promise((resolve) => setImmediate(resolve)).then(async () => {
      try {
        return await run()
      } catch (error) {
        const classified = this.#failRecord(record, error)
        return { ok: false, reason: classified.kind, message: classified.message, ...record }
      }
    })
    void this.#track(cleanKey, record, work)
    return { ok: true, ...this.#jobView(record), status: 'running' }
  }

  #track(key, record, work) {
    const entry = { importId: record.importId, promise: null }
    entry.promise = Promise.resolve(work).finally(() => {
      if (this.#running.get(key) === entry) this.#running.delete(key)
    })
    this.#running.set(key, entry)
    return entry.promise
  }

  /** Find the history entry (or, failing that, the binding that stands in for it) and the session it maps to. */
  async #resolveTarget(cleanKey) {
    let entry = this.#historyIndex.get(cleanKey)
    if (!entry) {
      const derived = splitHistoryKey(cleanKey)
      if (derived) {
        const stored = await this.#getBinding(deterministicImportSessionId(derived.family, derived.nativeSessionId))
        if (stored && !stored.purgedAt && stored.hidden !== true) entry = entryFromBinding(stored, cleanKey, derived)
      }
    }
    if (!entry) return null
    const family = entry.engine || 'acp'
    const sessionId = deterministicImportSessionId(family, entry.nativeSessionId)
    return {
      entry,
      family,
      sessionId,
      paneId: `acp:${family}-${entry.nativeSessionId}`,
      existingBinding: await this.#getBinding(sessionId),
    }
  }

  /** Native title > first user message > engine label, as `{ title, source }`. */
  #resolveImportTitle(entry, family, presetId, frames) {
    const native = nonEmpty(entry.title)?.replace(/\s+/g, ' ')
    if (native && !isOpaqueSessionTitle(native, entry.nativeSessionId)) {
      return { title: native.slice(0, 120), source: 'import' }
    }
    const first = deriveTitleFromUserText(firstUserTextFromFrames(frames) || entry.lastUser || '')
    if (first) return { title: first, source: 'first-message' }
    return { title: engineLabelForHistory(family, presetId ?? entry.presetId), source: 'engine' }
  }

  /** An imported conversation has no live agent to seed its title, so the importer writes the `session/title` itself. */
  async #seedTitleEvent(session, title) {
    if (!title || typeof session?.append !== 'function') return
    try {
      const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      if (events.some((ev) => ev?.type === 'session/title')) return
      await session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
    } catch { /* a title is cosmetic */ }
  }

  async #runImport(record, p) {
    const { cleanKey, entry, family, sessionId, paneId } = p
    const effectiveCwd = nonEmpty(p.workspacePath) ?? nonEmpty(entry.cwd) ?? process.cwd()
    const effectiveRoot = nonEmpty(resolveGitProjectRoot(effectiveCwd)?.projectPath) ?? effectiveCwd
    this.#setPhase(record, 'backfill', 'importing')

    // Step 1: read the transcript first, so a failure here leaves no half-created session behind.
    let localBackfill = { frames: [], historyState: 'full', truncatedTurns: 0, cursorEnd: null }
    if (entry.transcriptPath) {
      localBackfill = await readTranscriptFramesForImport(entry, {
        historyTurns: p.historyTurns,
        home: this.#home,
        fs: this.#fs,
      })
    }
    record.historyState = localBackfill.historyState
    record.truncatedTurns = localBackfill.truncatedTurns
    record.total = countUserFrames(localBackfill.frames)
    this.#setProgress(record, 0, record.total)

    const title = this.#resolveImportTitle(entry, family, p.presetId, localBackfill.frames)
    const importedTitle = title.title

    // Step 2: ensure DSH session & workspace attachment
    let dshSession = await this.#getSession(sessionId)
    if (!dshSession && typeof this.#sessions?.create === 'function') {
      dshSession = await Promise.resolve(this.#sessions.create(sessionId, {
        meta: {
          title: importedTitle,
          cwd: effectiveCwd,
          originalCwd: effectiveCwd,
          fleetBridge: true,
          engine: 'acp',
          agentKind: family,
          paneId,
          origin: 'import',
          nativeSessionId: entry.nativeSessionId,
        },
      }))
    }

    let workspaceId = null
    if (this.#workspaceRegistry && typeof this.#workspaceRegistry.create === 'function') {
      try {
        const ws = await Promise.resolve(this.#workspaceRegistry.create(effectiveRoot))
        workspaceId = ws?.id ?? null
        if (ws && typeof ws.attachSession === 'function') {
          await Promise.resolve(ws.attachSession(sessionId))
        }
      } catch { /* best-effort workspace attach */ }
    }

    const forkContext = p.normalizedMode === 'readonly'
      ? buildHandoffSummary({
        frames: localBackfill.frames,
        fromLabel: engineLabelForHistory(family, p.presetId ?? entry.presetId),
      }).contextText
      : ''
    const initialBinding = {
      sessionId,
      runtime: 'acp',
      paneId,
      origin: 'import',
      pinned: true,
      family,
      agentKind: family,
      nativeSessionId: entry.nativeSessionId,
      presetId: nonEmpty(p.presetId) ?? entry.presetId ?? null,
      workspaceId,
      workspacePath: effectiveRoot,
      cwd: effectiveCwd,
      title: importedTitle,
      titleSource: title.source,
      mode: p.normalizedMode === 'readonly' ? 'archive' : 'live',
      historyState: record.historyState,
      truncatedTurns: record.truncatedTurns,
      ...(forkContext ? { forkContext } : {}),
      hidden: false,
      createdAt: entry.createdAt ?? this.#now(),
      updatedAt: this.#now(),
    }

    if (typeof this.#bindingStore?.set === 'function') {
      await Promise.resolve(this.#bindingStore.set(initialBinding))
    }

    // Step 3: backfill the local transcript (200-turn cap, yielding every 50 events); progress is in turns.
    let importWatermark = null
    if (this.#eventMirror && dshSession && localBackfill.frames.length > 0) {
      const imported = await this.#eventMirror.importTranscriptFrames(sessionId, localBackfill.frames, {
        session: dshSession,
        binding: initialBinding,
        cursorEnd: localBackfill.cursorEnd,
        persistWatermark: true,
        useImportWatermark: true,
        yieldEvery: DEFAULT_YIELD_EVERY,
        onProgress: ({ turnsDone, turnsTotal }) => {
          this.#setProgress(record, turnsDone, turnsTotal)
        },
      })
      record.importedEvents += imported.mirroredCount
      importWatermark = imported.importWatermark
    }
    await this.#seedTitleEvent(dshSession, importedTitle)

    // Readonly import finishes here without spawning an ACP process
    if (record.mode === 'readonly') {
      record.state = 'imported'
      record.recovery = { level: 'readonly', resumedVia: 'readonly', at: this.#now() }
      record.completedAt = this.#now()
      if (typeof this.#bindingStore?.update === 'function') {
        await Promise.resolve(this.#bindingStore.update(sessionId, {
          mode: 'archive',
          recovery: record.recovery,
          ...(importWatermark ? { importWatermark } : {}),
        }))
      }
      this.#historyIndex.markImported(cleanKey, { importedSessionId: sessionId, importMode: 'readonly' })
      this.#settle(record, 'done', await this.#getBinding(sessionId))
      this.#emit('import-done', { ...record })
      return { ok: true, ...record }
    }

    return await this.#recoverLive(record, p, {
      effectiveCwd,
      frames: localBackfill.frames,
      replayMode: localBackfill.frames.length > 0 ? 'suppress' : 'capture',
      allowCapture: localBackfill.frames.length === 0,
      dshSession,
      binding: initialBinding,
      importWatermark,
    })
  }

  /**
   * Upgrade a read-only copy to a continuable session. Same sessionId, same DSH events: the transcript was mirrored when
   * the copy was made, so a replay is suppressed unless nothing was ever mirrored (then it is captured once).
   */
  async #runUpgrade(record, p) {
    const { entry, existingBinding, sessionId } = p
    this.#setPhase(record, 'resolving', 'resolving')
    const dshSession = await this.#getSession(sessionId)
    const effectiveCwd = nonEmpty(p.workspacePath)
      ?? nonEmpty(existingBinding.cwd)
      ?? nonEmpty(existingBinding.workspacePath)
      ?? nonEmpty(entry.cwd)
      ?? process.cwd()
    record.historyState = existingBinding.historyState ?? 'full'

    let localBackfill = { frames: [], historyState: record.historyState, truncatedTurns: 0, cursorEnd: null }
    if (entry.transcriptPath) {
      localBackfill = await readTranscriptFramesForImport(entry, {
        historyTurns: p.historyTurns,
        home: this.#home,
        fs: this.#fs,
      })
    }
    const alreadyMirrored = hasMirroredHistory(existingBinding, dshSession)
    const hasLocalFrames = localBackfill.frames.length > 0
    const binding = { ...existingBinding, mode: 'live' }

    let importWatermark = null
    if (!alreadyMirrored && hasLocalFrames && this.#eventMirror && dshSession) {
      record.historyState = localBackfill.historyState
      record.truncatedTurns = localBackfill.truncatedTurns
      this.#setPhase(record, 'backfill', 'importing')
      this.#setProgress(record, 0, countUserFrames(localBackfill.frames))
      const imported = await this.#eventMirror.importTranscriptFrames(sessionId, localBackfill.frames, {
        session: dshSession,
        binding,
        cursorEnd: localBackfill.cursorEnd,
        persistWatermark: true,
        useImportWatermark: true,
        yieldEvery: DEFAULT_YIELD_EVERY,
        onProgress: ({ turnsDone, turnsTotal }) => {
          this.#setProgress(record, turnsDone, turnsTotal)
        },
      })
      record.importedEvents += imported.mirroredCount
      importWatermark = imported.importWatermark
    }

    return await this.#recoverLive(record, p, {
      effectiveCwd,
      frames: localBackfill.frames,
      replayMode: alreadyMirrored || hasLocalFrames ? 'suppress' : 'capture',
      allowCapture: !alreadyMirrored && !hasLocalFrames,
      dshSession,
      binding,
      importWatermark,
      // With no transcript to summarise, an L3 fallback still has what was mirrored into the DSH session.
      eventsSummary: () => {
        try {
          const events = typeof dshSession?.snapshotEvents === 'function' ? dshSession.snapshotEvents() : []
          return buildHandoffSummary({ events, fromLabel: engineLabelForHistory(p.family, p.presetId ?? entry.presetId) }).contextText
        } catch {
          return ''
        }
      },
    })
  }

  /**
   * Resolve a live ACP connection through the recovery ladder (L1a resume, L1b load, L2 hook, L3 summary) and make the
   * binding continuable. Shared by a fresh `continue` import and by the upgrade of a read-only copy.
   */
  async #recoverLive(record, p, ctx) {
    const { cleanKey, entry, family, paneId, sessionId } = p
    const { effectiveCwd, frames, replayMode, allowCapture, dshSession, binding } = ctx
    let importWatermark = ctx.importWatermark ?? null
    this.#setPhase(record, 'resolving', 'resolving')

    const commit = async ({ state, recovery, pendingHandoffContext }) => {
      record.state = state
      record.recovery = recovery
      record.pendingHandoffContext = pendingHandoffContext ?? null
      record.completedAt = this.#now()
      const patch = {
        mode: 'live',
        recovery,
        pendingHandoffContext: record.pendingHandoffContext,
        disconnect: null,
        ...(importWatermark ? { importWatermark } : {}),
        updatedAt: this.#now(),
      }
      if (typeof this.#bindingStore?.update === 'function') {
        await Promise.resolve(this.#bindingStore.update(sessionId, patch))
      }
      this.#historyIndex.markImported(cleanKey, { importedSessionId: sessionId, importMode: 'continue' })
      const stored = await this.#getBinding(sessionId)
      // The agent (if one is already registered) and the live stream router must see a live session NOW, not at the
      // next reconcile: that is the whole difference between an upgrade that works and one that "needs a restart".
      if (this.#eventMirror && dshSession) {
        await this.#eventMirror.bindSession?.(sessionId, { session: dshSession, binding: stored ?? { ...binding, ...patch } })
        this.#eventMirror.refreshAgentBinding?.(sessionId, patch)
      }
      this.#settle(record, 'done', stored)
      this.#emit('import-done', { ...record })
      return { ok: true, ...record }
    }

    const resolvedPreset = p.command
      ? { command: p.command, args: Array.isArray(p.args) ? p.args : [], env: isPlainObject(p.env) ? p.env : undefined, presetId: nonEmpty(p.presetId) ?? entry.presetId }
      : resolvePresetCommandSpec(nonEmpty(p.presetId) ?? entry.presetId ?? family)

    if (!this.#provider || !resolvedPreset?.command) {
      const summary = buildResumeSummary(frames) || (ctx.eventsSummary ? ctx.eventsSummary() : '')
      return await commit({
        state: 'degraded',
        recovery: { level: 'L3', resumedVia: 'summary', at: this.#now() },
        pendingHandoffContext: summary || null,
      })
    }

    const recoveryStrategy = new RecoveryStrategy({ provider: this.#provider })
    try {
      const recovered = await recoveryStrategy.recover({
        id: paneId,
        nativeSessionId: nonEmpty(binding?.nativeSessionId) ?? entry.nativeSessionId,
        cwd: effectiveCwd,
        command: resolvedPreset.command,
        args: resolvedPreset.args ?? [],
        env: resolvedPreset.env,
        kind: family,
        display: engineLabelForHistory(family, resolvedPreset.presetId ?? entry.presetId),
        title: nonEmpty(binding?.title) ?? entry.title ?? `${family} (${entry.nativeSessionId})`,
        presetId: resolvedPreset.presetId ?? undefined,
        replay: p.strategy === 'resume' ? 'none' : 'full',
        replayMode,
        restoredFrames: frames,
        strictResume: p.strictResume,
        forceLoad: p.forceLoad || p.strategy === 'load',
        persistCapturedReplay: true,
      })

      // If nothing was ever mirrored and `session/load` captured replay frames, import them once!
      if (allowCapture && recovered.capturedReplayFrames.length > 0 && this.#eventMirror && dshSession) {
        const imported = await this.#eventMirror.importTranscriptFrames(sessionId, recovered.capturedReplayFrames, {
          session: dshSession,
          binding,
          persistWatermark: true,
          useImportWatermark: true,
          yieldEvery: DEFAULT_YIELD_EVERY,
        })
        record.importedEvents += imported.mirroredCount
        importWatermark = imported.importWatermark
      }

      const isDegraded = recovered.level === 'L3'
      let pending = recovered.pendingHandoffContext ?? null
      if (!pending && isDegraded && ctx.eventsSummary) pending = ctx.eventsSummary() || null
      return await commit({
        state: isDegraded ? 'degraded' : 'live',
        recovery: { level: recovered.level, resumedVia: recovered.resumedVia, at: this.#now() },
        pendingHandoffContext: pending,
      })
    } catch (error) {
      const classified = this.#failRecord(record, error)
      return {
        ok: false,
        reason: classified.kind,
        message: classified.message,
        ...record,
      }
    }
  }

  /**
   * Reconnect an existing bridged/imported ACP session (`POST /plugin/fleet/acp/sessions/:sessionId/reconnect`).
   * Always uses `replayMode: 'suppress'` so `session/load` never duplicates JSONL or DSH events.
   */
  async reconnectSession(sessionId, opts = {}) {
    const cleanId = nonEmpty(sessionId)
    if (!cleanId) {
      return { ok: false, reason: 'invalid-request', message: 'sessionId is required.' }
    }
    const binding = typeof this.#bindingStore?.get === 'function'
      ? await Promise.resolve(this.#bindingStore.get(cleanId)).catch(() => null)
      : null
    if (!binding && !opts.command) {
      return { ok: false, reason: 'session-not-found', message: `ACP session binding not found: ${cleanId}` }
    }
    if (!this.#provider) {
      return { ok: false, reason: 'acp-disabled', message: 'ACP provider is unavailable.' }
    }

    const family = binding?.family ?? binding?.agentKind ?? opts.kind ?? 'acp'
    const paneId = binding?.paneId ?? `acp:${cleanId.replace(/^fleet-acp-/i, '')}`
    const nativeSessionId = nonEmpty(opts.nativeSessionId) ?? nonEmpty(binding?.nativeSessionId) ?? null
    const cwd = nonEmpty(opts.cwd) ?? nonEmpty(binding?.cwd) ?? nonEmpty(binding?.workspacePath) ?? process.cwd()

    const resolvedSpec = opts.command
      ? { command: opts.command, args: Array.isArray(opts.args) ? opts.args : [], env: opts.env }
      : resolvePresetCommandSpec(opts.presetId ?? binding?.presetId ?? family)

    if (!resolvedSpec?.command) {
      return { ok: false, reason: 'cli-not-found', message: `Cannot resolve ACP CLI for session ${cleanId}.` }
    }

    // Disconnect existing live process cleanly before reconnecting
    try {
      await this.#provider.disconnectSession(paneId)
    } catch { /* ignore */ }

    const recoveryStrategy = new RecoveryStrategy({ provider: this.#provider })
    try {
      const recovered = await recoveryStrategy.recover({
        id: paneId,
        nativeSessionId,
        cwd,
        command: resolvedSpec.command,
        args: resolvedSpec.args ?? [],
        env: resolvedSpec.env,
        kind: family,
        title: binding?.title ?? cleanId,
        presetId: binding?.presetId ?? opts.presetId ?? undefined,
        replay: opts.replay ?? 'full',
        replayMode: 'suppress',
        forceLoad: opts.forceLoad === true,
        strictResume: opts.strictResume === true,
        persistCapturedReplay: false,
      })

      const recovery = {
        level: recovered.level,
        resumedVia: recovered.resumedVia,
        at: this.#now(),
      }
      const nextState = recovered.level === 'L3' ? 'degraded' : 'live'
      if (binding && typeof this.#bindingStore?.update === 'function') {
        // A successful reconnect is what clears the 已断开 bar: the process is back.
        const patch = {
          mode: 'live',
          recovery,
          disconnect: null,
          ...(recovered.pendingHandoffContext ? { pendingHandoffContext: recovered.pendingHandoffContext } : {}),
        }
        await Promise.resolve(this.#bindingStore.update(cleanId, patch))
        this.#eventMirror?.refreshAgentBinding?.(cleanId, patch)
      }
      return {
        ok: true,
        sessionId: cleanId,
        state: nextState,
        level: recovered.level,
        resumedVia: recovered.resumedVia,
        recovery,
        pendingHandoffContext: recovered.pendingHandoffContext ?? null,
      }
    } catch (error) {
      const classified = classifyImportError(error)
      return {
        ok: false,
        sessionId: cleanId,
        state: classified.state,
        reason: classified.kind,
        message: classified.message,
      }
    }
  }

  /**
   * Probe an ACP preset (`POST /plugin/fleet/acp/presets/:id/probe`).
   */
  async probePreset(presetId, opts = {}) {
    return await probePresetCapabilities(presetId, {
      ...(this.#capabilitiesPath ? { filePath: this.#capabilitiesPath } : {}),
      now: this.#now,
      ...opts,
    })
  }

  dispose() {
    this.#historyIndex?.close?.()
  }
}

export function createAcpHistoryImporter(options = {}) {
  return new AcpHistoryImporter(options)
}
