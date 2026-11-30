import { AcpProvider } from '../../fleet/providers/acp.js'
import { deleteAcpProfile, getAcpCatalog, loadAcpProfiles, saveAcpProfile } from '../../fleet/acp-discovery.js'
import { appendAcpFrame, listPersistedAcpSessions, readAcpHistory, recordAcpSession } from '../../fleet/acp-history.js'

export function createAcpModule(options = {}) {
  const config = options.acp ?? {}
  const profilesPath = config.profilesPath ?? options.profilesPath
  const historyDir = config.historyDir ?? options.historyDir
  let enabled = config.enabled !== false && options.enabled !== false
  let provider = null

  const persistPane = (pane) => {
    if (!pane) return
    const id = String(pane.id ?? '').replace(/^acp:/, '')
    recordAcpSession({
      id,
      name: pane.title ?? pane.agent?.display ?? id,
      agentKind: pane.agent?.kind,
      argv: pane.argv ?? pane.agent?.argv ?? [],
      cwd: pane.cwd,
      status: pane.status,
      lastSummary: pane.summary,
    }, { historyDir })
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
      provider = new AcpProvider({
        policy: options.policy ?? 'all',
        log: options.log,
        spawnFn: config.spawnFn,
        onFrame: (session, frame) => {
          appendAcpFrame(session.paneId, historyFrame(frame), { historyDir })
          persistPane({
            id: session.paneId,
            title: session.title,
            agent: { kind: session.agentKind, display: session.display },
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
    }
    return provider
  }

  ensureProvider()

  const resolveConfig = (opts = {}) => {
    const catalog = getAcpCatalog({ profilesPath, path: opts.path })
    let source = opts
    if (opts.presetId) source = catalog.presets.find((entry) => entry.id === opts.presetId) ?? opts
    if (opts.profileId) {
      const profile = loadAcpProfiles({ profilesPath, includeSecrets: true }).find((entry) => entry.id === opts.profileId)
      source = profile ?? opts
    }
    const argv = Array.isArray(source.argv) ? source.argv : []
    return {
      ...opts,
      ...source,
      id: opts.id ?? opts.name ?? source.id,
      command: opts.command ?? source.command ?? argv[0],
      args: opts.args ?? source.args ?? argv.slice(1),
      env: opts.env ?? source.env,
      cwd: opts.cwd ?? source.cwd,
      kind: opts.kind ?? source.kind,
    }
  }

  const start = async (opts = {}) => {
    const toggleOnly = typeof opts.enabled === 'boolean' && Object.keys(opts).every((key) => key === 'enabled' || key === 'confirm')
    if (toggleOnly) {
      enabled = opts.enabled
      if (!enabled && provider) { await provider.stop(); provider = null }
      if (enabled) ensureProvider()
      return { ok: true, enabled }
    }
    if (!enabled) return { ok: false, error: 'acp-disabled' }
    const current = ensureProvider()
    const config = resolveConfig(opts)
    const session = await current.connectSession(config)
    persistPane({ ...session, argv: [config.command, ...config.args].filter(Boolean) })
    return session
  }

  const resume = async (sessionId, opts = {}) => {
    const id = String(sessionId ?? '')
    const persisted = listPersistedAcpSessions({ historyDir }).find((entry) => entry.id === id || entry.id === 'acp:' + id || entry.id.replace(/^acp:/, '') === id.replace(/^acp:/, ''))
    if (!persisted) return { ok: false, error: 'session-not-found' }
    const session = await start({ ...opts, id: persisted.id, argv: persisted.argv, cwd: persisted.cwd, kind: persisted.agentKind })
    return { ok: true, session, history: readAcpHistory(persisted.id, opts.limit ?? 80, { historyDir }) }
  }

  return Object.freeze({
    name: 'acp',
    get enabled() { return enabled },
    get provider() { return provider },
    list: () => provider?.listPanes?.() ?? [],
    catalog: () => getAcpCatalog({ profilesPath }),
    listPersisted: () => listPersistedAcpSessions({ historyDir }),
    saveProfile: (profile) => saveAcpProfile(profile, { profilesPath }),
    deleteProfile: (id) => deleteAcpProfile(id, { profilesPath }),
    start,
    resume,
    dispose: async () => { await provider?.stop?.(); provider = null },
  })
}
