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
 */
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import nodeFs from 'node:fs'
import os from 'node:os'
import { resolveGitProjectRoot } from '../core/fleet-paths.js'
import { bindingSessionId } from './dsh-workspace-sync.js'
import { SessionEventMirror } from './session-event-mirror.js'
import { RecoveryStrategy, buildResumeSummary } from '../fleet/providers/acp.js'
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

  /**
   * Import a discovered history entry into DSH (`POST /plugin/fleet/acp/history/import`).
   * Deterministic session ID ensures repeated imports reuse the existing session with 0 duplicate events.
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
  } = {}) {
    const cleanKey = nonEmpty(key)
    if (!cleanKey) {
      return { ok: false, reason: 'invalid-request', message: 'key is required for history import.' }
    }
    const normalizedMode = mode === 'readonly' ? 'readonly' : 'continue'
    const cleanIdem = nonEmpty(idempotencyKey)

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
        }
      }
    }

    const entry = this.#historyIndex.get(cleanKey)
    if (!entry) {
      return { ok: false, reason: 'not-found', message: `History entry not found: ${cleanKey}` }
    }

    const family = entry.engine || 'acp'
    const sessionId = deterministicImportSessionId(family, entry.nativeSessionId)
    const paneId = `acp:${family}-${entry.nativeSessionId}`

    // Idempotent reuse if binding already exists and is not purged
    const existingBinding = typeof this.#bindingStore?.get === 'function'
      ? await Promise.resolve(this.#bindingStore.get(sessionId)).catch(() => null)
      : null
    if (existingBinding && !existingBinding.purgedAt && existingBinding.hidden !== true) {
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
      }
      this.#imports.set(importId, reusedRecord)
      if (cleanIdem) this.#idempotencyMap.set(cleanIdem, importId)
      return { ok: true, ...reusedRecord }
    }

    const importId = `imp-${randomBytes(4).toString('hex')}`
    const effectiveCwd = nonEmpty(workspacePath) ?? nonEmpty(entry.cwd) ?? process.cwd()
    const effectiveRoot = nonEmpty(resolveGitProjectRoot(effectiveCwd)?.projectPath) ?? effectiveCwd
    const record = {
      importId,
      key: cleanKey,
      sessionId,
      reused: false,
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
    }
    this.#imports.set(importId, record)
    if (cleanIdem) this.#idempotencyMap.set(cleanIdem, importId)

    this.#emit('import-progress', {
      importId,
      key: cleanKey,
      sessionId,
      state: 'importing',
      processed: 0,
      total: 0,
    })

    // Step 1: Ensure DSH session & workspace attachment
    let dshSession = typeof this.#sessions?.get === 'function'
      ? await Promise.resolve(this.#sessions.get(sessionId)).catch(() => null)
      : null
    if (!dshSession && typeof this.#sessions?.create === 'function') {
      dshSession = await Promise.resolve(this.#sessions.create(sessionId, {
        meta: {
          title: entry.title || `${family} (${entry.nativeSessionId})`,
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

    // Step 2: Backfill local transcript frames (if available) with 200-turn cap & yield every 50 events
    let localBackfill = { frames: [], historyState: 'full', truncatedTurns: 0, cursorEnd: null }
    if (entry.transcriptPath) {
      localBackfill = await readTranscriptFramesForImport(entry, {
        historyTurns,
        home: this.#home,
        fs: this.#fs,
      })
    }
    record.historyState = localBackfill.historyState
    record.truncatedTurns = localBackfill.truncatedTurns

    const initialBinding = {
      sessionId,
      runtime: 'acp',
      paneId,
      origin: 'import',
      pinned: true,
      family,
      agentKind: family,
      nativeSessionId: entry.nativeSessionId,
      presetId: nonEmpty(presetId) ?? entry.presetId ?? null,
      workspaceId,
      workspacePath: effectiveRoot,
      cwd: effectiveCwd,
      title: entry.title || `${family} (${entry.nativeSessionId})`,
      mode: normalizedMode === 'readonly' ? 'archive' : 'live',
      historyState: record.historyState,
      hidden: false,
      createdAt: entry.createdAt ?? this.#now(),
      updatedAt: this.#now(),
    }

    if (typeof this.#bindingStore?.set === 'function') {
      await Promise.resolve(this.#bindingStore.set(initialBinding))
    }

    let importWatermark = null
    if (this.#eventMirror && dshSession && localBackfill.frames.length > 0) {
      const imported = await this.#eventMirror.importTranscriptFrames(sessionId, localBackfill.frames, {
        session: dshSession,
        binding: initialBinding,
        cursorEnd: localBackfill.cursorEnd,
        persistWatermark: true,
        useImportWatermark: true,
        yieldEvery: DEFAULT_YIELD_EVERY,
        onProgress: ({ processed, total }) => {
          this.#emit('import-progress', {
            importId,
            key: cleanKey,
            sessionId,
            state: 'importing',
            processed,
            total,
          })
        },
      })
      record.importedEvents += imported.mirroredCount
      importWatermark = imported.importWatermark
    }

    // Readonly import finishes here without spawning an ACP process
    if (normalizedMode === 'readonly') {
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
      this.#emit('import-done', { ...record })
      return { ok: true, ...record }
    }

    // Step 3: Resolve live ACP connection (4-level state machine)
    record.state = 'resolving'
    this.#emit('import-progress', {
      importId,
      key: cleanKey,
      sessionId,
      state: 'resolving',
      processed: record.importedEvents,
      total: record.importedEvents,
    })

    const resolvedPreset = command
      ? { command, args: Array.isArray(args) ? args : [], env: isPlainObject(env) ? env : undefined, presetId: nonEmpty(presetId) ?? entry.presetId }
      : resolvePresetCommandSpec(nonEmpty(presetId) ?? entry.presetId ?? family)

    if (!this.#provider || !resolvedPreset?.command) {
      const summary = buildResumeSummary(localBackfill.frames)
      record.state = 'degraded'
      record.recovery = { level: 'L3', resumedVia: 'summary', at: this.#now() }
      record.pendingHandoffContext = summary || null
      record.completedAt = this.#now()
      if (typeof this.#bindingStore?.update === 'function') {
        await Promise.resolve(this.#bindingStore.update(sessionId, {
          recovery: record.recovery,
          pendingHandoffContext: record.pendingHandoffContext,
        }))
      }
      this.#historyIndex.markImported(cleanKey, { importedSessionId: sessionId, importMode: 'continue' })
      this.#emit('import-done', { ...record })
      return { ok: true, ...record }
    }

    const recoveryStrategy = new RecoveryStrategy({ provider: this.#provider })
    const hasLocalFrames = localBackfill.frames.length > 0
    const replayMode = hasLocalFrames ? 'suppress' : 'capture'

    try {
      const recovered = await recoveryStrategy.recover({
        id: paneId,
        nativeSessionId: entry.nativeSessionId,
        cwd: effectiveCwd,
        command: resolvedPreset.command,
        args: resolvedPreset.args ?? [],
        env: resolvedPreset.env,
        kind: family,
        title: entry.title || `${family} (${entry.nativeSessionId})`,
        presetId: resolvedPreset.presetId ?? undefined,
        replay: strategy === 'resume' ? 'none' : 'full',
        replayMode,
        restoredFrames: localBackfill.frames,
        strictResume,
        forceLoad: forceLoad || strategy === 'load',
        persistCapturedReplay: true,
      })

      // If no local transcript existed and `session/load` captured replay frames, import them once!
      if (!hasLocalFrames && recovered.capturedReplayFrames.length > 0 && this.#eventMirror && dshSession) {
        const imported = await this.#eventMirror.importTranscriptFrames(sessionId, recovered.capturedReplayFrames, {
          session: dshSession,
          binding: initialBinding,
          persistWatermark: true,
          useImportWatermark: true,
          yieldEvery: DEFAULT_YIELD_EVERY,
        })
        record.importedEvents += imported.mirroredCount
        importWatermark = imported.importWatermark
      }

      const isDegraded = recovered.level === 'L3'
      record.state = isDegraded ? 'degraded' : 'live'
      record.recovery = {
        level: recovered.level,
        resumedVia: recovered.resumedVia,
        at: this.#now(),
      }
      record.pendingHandoffContext = recovered.pendingHandoffContext ?? null
      record.completedAt = this.#now()

      if (typeof this.#bindingStore?.update === 'function') {
        await Promise.resolve(this.#bindingStore.update(sessionId, {
          mode: 'live',
          recovery: record.recovery,
          pendingHandoffContext: record.pendingHandoffContext,
          ...(importWatermark ? { importWatermark } : {}),
        }))
      }

      this.#historyIndex.markImported(cleanKey, { importedSessionId: sessionId, importMode: 'continue' })
      this.#emit('import-done', { ...record })
      return { ok: true, ...record }
    } catch (error) {
      const classified = classifyImportError(error)
      record.state = classified.state
      record.error = {
        reason: classified.kind,
        code: classified.code,
        message: classified.message,
        ...(classified.authMethods?.length ? { authMethods: classified.authMethods } : {}),
      }
      record.completedAt = this.#now()
      this.#emit('import-done', { ...record })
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
        await Promise.resolve(this.#bindingStore.update(cleanId, {
          mode: 'live',
          recovery,
          ...(recovered.pendingHandoffContext ? { pendingHandoffContext: recovered.pendingHandoffContext } : {}),
        }))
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
