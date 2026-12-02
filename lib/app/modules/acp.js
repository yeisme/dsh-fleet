import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import { AcpProvider } from '../../fleet/providers/acp.js'
import {
  deleteAcpProfile,
  deletePresetEnv,
  getAcpCatalog,
  getAcpCatalogCacheStats,
  invalidateAcpCatalogCache,
  loadAcpProfiles,
  loadPresetEnv,
  resolveAcpBinary,
  resolvePresetById,
  saveAcpProfile,
  savePresetEnv,
} from '../../fleet/acp-discovery.js'
import { appendAcpFrame, listPersistedAcpSessions, readAcpHistory, recordAcpSession } from '../../fleet/acp-history.js'
import { expandTilde, fleetDataPath } from '../../core/fleet-paths.js'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function definedEntries(obj) {
  if (!isPlainObject(obj)) return {}
  const out = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

function slugifyBase(value) {
  const raw = nonEmpty(value)?.replace(/^acp:/, '') ?? ''
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug || 'acp'
}

function generateUniqueSessionId(base) {
  return `${slugifyBase(base)}-${randomBytes(3).toString('hex')}`
}

export function createAcpModule(options = {}) {
  const config = options.acp ?? {}
  const configuredProfilesPath = config.profilesPath ?? options.profilesPath
  const configuredHistoryDir = config.historyDir ?? options.historyDir
  const resolveProfilesPath = () => configuredProfilesPath ?? fleetDataPath('acp-agents.json')
  const resolveHistoryDir = () => configuredHistoryDir ?? fleetDataPath('acp-sessions')
  const registry = config.registry ?? options.registry ?? null
  const cacheHub = config.cacheHub ?? options.cacheHub ?? null
  const onProviderChange = typeof (config.onProviderChange ?? options.onProviderChange) === 'function'
    ? (config.onProviderChange ?? options.onProviderChange)
    : null
  const policy = config.policy ?? options.policy ?? 'all'
  let enabled = config.enabled !== false && options.enabled !== false
  let provider = null
  const streamEventListeners = new Set()

  const dispatchStreamEvent = (event) => {
    for (const listener of [...streamEventListeners]) {
      try {
        listener(event)
      } catch { /* broken listener must not break ACP module */ }
    }
  }

  const unregisterProvider = (target) => {
    if (!target || !registry || typeof registry.unregister !== 'function') return
    try {
      if (typeof registry.get !== 'function' || registry.get(target.id) === target) {
        registry.unregister(target.id)
      }
    } catch { /* ignore registry detach error */ }
  }

  const registerProvider = (target) => {
    if (!target || !registry || typeof registry.register !== 'function') return
    try {
      const existing = typeof registry.get === 'function' ? registry.get(target.id) : null
      if (existing === target) return
      if (existing && typeof registry.unregister === 'function') {
        registry.unregister(target.id)
      }
      registry.register(target)
    } catch { /* ignore duplicate registration */ }
  }

  const persistPane = (pane) => {
    if (!pane || pane.runtime === 'acp-subagent') return
    const id = nonEmpty(pane.id) ?? nonEmpty(pane.paneId)
    if (!id) return
    const argv = Array.isArray(pane.argv) && pane.argv.length > 0
      ? pane.argv
      : (Array.isArray(pane.agent?.argv) ? pane.agent.argv : [])
    recordAcpSession({
      id,
      name: pane.agent?.display ?? pane.title ?? id,
      title: pane.title ?? pane.agent?.display ?? id,
      agentKind: pane.agent?.kind ?? pane.agentKind,
      ...(nonEmpty(pane.presetId) ? { presetId: nonEmpty(pane.presetId) } : {}),
      argv,
      cwd: pane.cwd,
      status: pane.status,
      lastSummary: pane.summary,
    }, { historyDir: resolveHistoryDir() })
  }

  const historyFrame = (frame) => {
    const kind = frame?.kind
    const type = kind === 'work' ? 'tool'
      : kind === 'reasoning' ? 'plan'
        : kind === 'approval' ? 'approval'
          : frame?.role === 'user' ? 'prompt'
            : frame?.role === 'assistant' ? 'assistant'
              : typeof frame?.text === 'string' && frame.text.includes('**Diff:') ? 'diff' : kind
    return { type, ...frame }
  }

  const ensureProvider = () => {
    if (!enabled) return null
    if (!provider) {
      const currentHistoryDir = resolveHistoryDir()
      provider = new AcpProvider({
        policy,
        log: options.log,
        spawnFn: config.spawnFn,
        historyDir: currentHistoryDir,
        onFrame: (session, frame) => {
          appendAcpFrame(session.paneId, historyFrame(frame), { historyDir: currentHistoryDir })
          persistPane({
            id: session.paneId,
            title: session.title,
            agent: { kind: session.agentKind, display: session.display },
            presetId: session.presetId,
            cwd: session.cwd,
            status: session.status,
            summary: session.summary,
            argv: [session.command, ...(session.args ?? [])].filter(Boolean),
          })
        },
      })
      provider.onChange(() => {
        for (const pane of provider.listPanes()) persistPane(pane)
      })
      provider.onStreamEvent?.(dispatchStreamEvent)
      registerProvider(provider)
      onProviderChange?.(provider)
    }
    return provider
  }

  ensureProvider()

  const resolveConfig = (opts = {}) => {
    const cleanOpts = definedEntries(opts)
    const currentProfilesPath = resolveProfilesPath()
    const catalog = getAcpCatalog({ profilesPath: currentProfilesPath, path: cleanOpts.path, cacheHub })
    let source = {}
    if (nonEmpty(cleanOpts.presetId)) {
      const canonical = resolvePresetById(cleanOpts.presetId)?.id ?? cleanOpts.presetId
      source = catalog.presets.find((entry) => entry.id === canonical) ?? {}
    }
    if (nonEmpty(cleanOpts.profileId)) {
      const profile = loadAcpProfiles({ profilesPath: currentProfilesPath, includeSecrets: true })
        .find((entry) => entry.id === cleanOpts.profileId)
      source = profile ?? {}
    }

    const merged = { ...source, ...cleanOpts }
    const optsArgv = Array.isArray(cleanOpts.argv)
      ? cleanOpts.argv.filter((item) => typeof item === 'string' && item !== '')
      : []
    const sourceArgv = source.launchMode === 'npx' && Array.isArray(source.npxArgv) && source.npxArgv.length > 0
      ? source.npxArgv.filter((item) => typeof item === 'string' && item !== '')
      : (Array.isArray(source.argv)
        ? source.argv.filter((item) => typeof item === 'string' && item !== '')
        : [])
    const effectiveArgv = optsArgv.length > 0 ? optsArgv : sourceArgv

    let command = nonEmpty(cleanOpts.command) ?? nonEmpty(effectiveArgv[0]) ?? nonEmpty(source.command) ?? undefined
    const args = Array.isArray(cleanOpts.args)
      ? cleanOpts.args.filter((item) => typeof item === 'string')
      : (optsArgv.length > 0
        ? optsArgv.slice(1)
        : (Array.isArray(source.args)
          ? source.args.filter((item) => typeof item === 'string')
          : effectiveArgv.slice(1)))

    if (command) {
      const sourceBinary = nonEmpty(source.binary) ?? nonEmpty(sourceArgv[0])
      const sourceResolved = nonEmpty(source.resolvedPath)
      if (sourceResolved && sourceBinary && command === sourceBinary) {
        command = sourceResolved
      } else if (!command.includes('/') && !command.includes('\\')) {
        const catalogMatch = catalog.presets.find((entry) => entry.binary === command && nonEmpty(entry.resolvedPath))
        if (catalogMatch?.resolvedPath) {
          command = catalogMatch.resolvedPath
        } else {
          const found = resolveAcpBinary(command, { path: cleanOpts.path })
          if (found) command = found
        }
      }
    }

    const rawCwd = nonEmpty(cleanOpts.cwd) ?? nonEmpty(source.cwd) ?? ''
    const cwd = rawCwd ? expandTilde(rawCwd) : process.cwd()

    const presetId = ((source.source === 'builtin' || source.source === 'template') ? nonEmpty(source.id) : null)
      ?? nonEmpty(cleanOpts.presetId)
      ?? nonEmpty(source.presetId)
      ?? undefined

    const presetEnv = presetId
      ? loadPresetEnv(presetId, { profilesPath: currentProfilesPath, includeSecrets: true })
      : null
    const hasPresetEnv = isPlainObject(presetEnv) && Object.keys(presetEnv).length > 0
    const sourceEnv = isPlainObject(source.env) ? source.env : null
    const optsEnv = isPlainObject(cleanOpts.env) ? cleanOpts.env : null
    const env = hasPresetEnv || sourceEnv || optsEnv
      ? { ...(hasPresetEnv ? presetEnv : {}), ...(sourceEnv ?? {}), ...(optsEnv ?? {}) }
      : undefined

    const explicitId = nonEmpty(cleanOpts.id)
    const baseForId = nonEmpty(cleanOpts.presetId)
      ?? nonEmpty(cleanOpts.profileId)
      ?? nonEmpty(source.id)
      ?? nonEmpty(cleanOpts.name)
      ?? (command ? basename(command) : null)
      ?? 'acp'
    const id = explicitId ?? generateUniqueSessionId(baseForId)

    const resolvedArgv = command ? [command, ...args] : effectiveArgv

    return {
      ...merged,
      id,
      ...(presetId ? { presetId } : {}),
      command,
      args,
      argv: resolvedArgv,
      ...(env ? { env } : {}),
      cwd,
      kind: nonEmpty(cleanOpts.kind) ?? nonEmpty(source.kind) ?? 'acp',
    }
  }

  const start = async (opts = {}) => {
    const toggleOnly = typeof opts.enabled === 'boolean' && Object.keys(opts).every((key) => key === 'enabled' || key === 'confirm')
    if (toggleOnly) {
      enabled = opts.enabled
      if (!enabled && provider) {
        const prev = provider
        provider = null
        unregisterProvider(prev)
        await prev.stop()
        onProviderChange?.(null)
      }
      if (enabled) ensureProvider()
      return { ok: true, enabled }
    }
    if (!enabled) return { ok: false, error: 'acp-disabled' }
    const current = ensureProvider()
    const resolved = resolveConfig(opts)
    const session = await current.connectSession(resolved)
    if (session?.id) {
      try { options.store?.dshPanes?.add?.(session.id) } catch { /* best-effort allowlist */ }
    }
    persistPane({
      ...session,
      presetId: resolved.presetId ?? undefined,
      argv: Array.isArray(resolved.argv) && resolved.argv.length > 0
        ? resolved.argv
        : [resolved.command, ...(resolved.args ?? [])].filter(Boolean),
    })
    return session
  }

  const resume = async (sessionId, opts = {}) => {
    const id = String(sessionId ?? '')
    const currentHistoryDir = resolveHistoryDir()
    const persisted = listPersistedAcpSessions({ historyDir: currentHistoryDir }).find((entry) => entry.id === id || entry.id === 'acp:' + id || entry.id.replace(/^acp:/, '') === id.replace(/^acp:/, ''))
    if (!persisted) return { ok: false, error: 'session-not-found' }
    const session = await start({
      ...opts,
      id: persisted.id,
      presetId: persisted.presetId,
      argv: persisted.argv,
      cwd: persisted.cwd,
      kind: persisted.agentKind,
    })
    return { ok: true, session, history: readAcpHistory(persisted.id, opts.limit ?? 80, { historyDir: currentHistoryDir }) }
  }

  const getSessionFrames = (sessionId, opts = {}) => {
    const current = provider
    const currentHistoryDir = opts.historyDir ?? resolveHistoryDir()
    if (!current || typeof current.getSessionFrames !== 'function') {
      return readAcpHistory(sessionId, opts.limit ?? 80, { historyDir: currentHistoryDir })
    }
    return current.getSessionFrames(sessionId, { ...opts, historyDir: currentHistoryDir })
  }

  const respondPermission = (sessionId, payload = {}) => {
    const current = provider
    if (!current || typeof current.respondPermission !== 'function') {
      return Promise.resolve({ ok: false, resolved: false, reason: 'acp-disabled', message: 'ACP 引擎当前未启用。' })
    }
    return current.respondPermission(sessionId, payload)
  }

  const respondElicitation = (sessionId, payload = {}) => {
    const current = provider
    if (!current || typeof current.respondElicitation !== 'function') {
      return Promise.resolve({ ok: false, resolved: false, reason: 'acp-disabled', message: 'ACP 引擎当前未启用。' })
    }
    return current.respondElicitation(sessionId, payload)
  }

  const authenticateSession = (sessionId, payload = {}) => {
    const current = provider
    if (!current || typeof current.authenticateSession !== 'function') {
      return Promise.resolve({ ok: false, authenticated: false, reason: 'acp-disabled', message: 'ACP 引擎当前未启用。' })
    }
    return current.authenticateSession(sessionId, payload)
  }

  const setSessionConfig = (sessionId, payload = {}) => {
    const current = provider
    if (!current || typeof current.setSessionConfig !== 'function') {
      return Promise.resolve({ ok: false, reason: 'acp-disabled', message: 'ACP 引擎当前未启用。' })
    }
    return current.setSessionConfig(sessionId, payload)
  }

  const disconnectSession = async (sessionId) => {
    const current = provider
    if (!current || typeof current.disconnectSession !== 'function') {
      return false
    }
    return Boolean(await current.disconnectSession(sessionId))
  }

  const resumeSession = async (sessionId, opts = {}) => {
    if (!enabled) {
      return { ok: false, resumed: false, reason: 'acp-disabled', message: 'ACP 引擎当前未启用。', frames: [] }
    }
    const current = ensureProvider()
    if (!current || typeof current.resumeSession !== 'function') {
      return await resume(sessionId, opts)
    }
    const result = await current.resumeSession(sessionId, { ...opts, historyDir: opts.historyDir ?? resolveHistoryDir() })
    if (result?.ok && result?.session?.id) {
      try { options.store?.dshPanes?.add?.(result.session.id) } catch { /* best-effort allowlist */ }
    }
    return result
  }

  const listRemoteSessions = async (opts = {}) => {
    if (!enabled) {
      return { ok: false, supported: false, reason: 'acp-disabled', message: 'ACP 引擎当前未启用。', sessions: [] }
    }
    const current = ensureProvider()
    if (!current || typeof current.listRemoteSessions !== 'function') {
      return { ok: false, supported: false, reason: 'unsupported', message: 'ACP 远程会话查询不可用。', sessions: [] }
    }
    const cleanOpts = isPlainObject(opts) ? opts : {}
    const hasExplicitSession = nonEmpty(cleanOpts.sessionId) !== null
    const resolved = hasExplicitSession && !cleanOpts.presetId && !cleanOpts.profileId && !cleanOpts.command
      ? { sessionId: nonEmpty(cleanOpts.sessionId), cwd: nonEmpty(cleanOpts.cwd) ? expandTilde(nonEmpty(cleanOpts.cwd)) : process.cwd(), cursor: nonEmpty(cleanOpts.cursor) }
      : { ...resolveConfig(cleanOpts), sessionId: nonEmpty(cleanOpts.sessionId), cursor: nonEmpty(cleanOpts.cursor) }
    if (!hasExplicitSession && !resolved.command) {
      return { ok: false, supported: false, reason: 'missing-command', message: '无法解析 ACP 启动命令。', sessions: [] }
    }
    return await current.listRemoteSessions(resolved)
  }

  const onStreamEvent = (listener) => {
    if (typeof listener !== 'function') throw new TypeError('acp.onStreamEvent: listener must be a function')
    streamEventListeners.add(listener)
    return () => { streamEventListeners.delete(listener) }
  }

  const getStats = () => {
    const liveSessions = provider?.listPanes?.()?.length ?? 0
    return {
      enabled,
      liveSessions,
      streamEventListeners: streamEventListeners.size,
      catalogCache: getAcpCatalogCacheStats({ cacheHub }),
    }
  }

  return Object.freeze({
    name: 'acp',
    get enabled() { return enabled },
    get historyDir() { return resolveHistoryDir() },
    get profilesPath() { return resolveProfilesPath() },
    get provider() { return provider },
    list: () => provider?.listPanes?.() ?? [],
    catalog: (opts = {}) => getAcpCatalog({
      profilesPath: resolveProfilesPath(),
      cacheHub,
      ...(isPlainObject(opts) ? opts : {}),
    }),
    invalidateCatalogCache: () => invalidateAcpCatalogCache({ cacheHub }),
    listPersisted: () => listPersistedAcpSessions({ historyDir: resolveHistoryDir() }),
    saveProfile: (profile) => saveAcpProfile(profile, { profilesPath: resolveProfilesPath(), cacheHub }),
    deleteProfile: (id) => deleteAcpProfile(id, { profilesPath: resolveProfilesPath(), cacheHub }),
    getPresetEnv: (presetId) => loadPresetEnv(presetId, { profilesPath: resolveProfilesPath(), includeSecrets: false }),
    savePresetEnv: (presetId, env, opts = {}) => savePresetEnv(presetId, env, {
      profilesPath: resolveProfilesPath(),
      merge: opts?.merge === true,
      cacheHub,
    }),
    deletePresetEnv: (presetId, opts = {}) => deletePresetEnv(presetId, {
      profilesPath: resolveProfilesPath(),
      keys: opts?.keys ?? null,
      cacheHub,
    }),
    resolveConfig,
    getSessionFrames,
    respondPermission,
    respondElicitation,
    authenticateSession,
    setSessionConfig,
    disconnectSession,
    resumeSession,
    listRemoteSessions,
    onStreamEvent,
    getStats,
    start,
    resume,
    dispose: async () => {
      streamEventListeners.clear()
      const prev = provider
      provider = null
      unregisterProvider(prev)
      await prev?.stop?.()
      onProviderChange?.(null)
    },
  })
}
