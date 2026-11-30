/** HTTP adapter. This is the only SDK module that touches fetch, EventSource, or Fleet route literals. */
export function resolveFleetBase(input = undefined) {
  const raw = input ?? globalThis?.location?.origin ?? ''
  const value = String(raw || '').replace(/\/+$/, '')
  if (!value || value === 'null' || value === 'undefined') return '/plugin/fleet'
  if (value.endsWith('/plugin/fleet')) return value
  return value + '/plugin/fleet'
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export class HttpAdapter {
  constructor({ baseUrl = resolveFleetBase(), fetchImpl = globalThis.fetch?.bind(globalThis), EventSourceImpl = globalThis.EventSource } = {}) {
    this.kind = 'live'
    this.baseUrl = resolveFleetBase(baseUrl)
    this._fetch = fetchImpl
    this._EventSource = EventSourceImpl
    this._listeners = new Set()
    this._stream = null
    this._state = null
  }

  openStream() {
    if (typeof this._EventSource !== 'function') return null
    return new this._EventSource(`${this.baseUrl}/stream?delta=1&planets=1`)
  }

  _notify(state) {
    this._state = state
    for (const listener of this._listeners) {
      try { listener(state) } catch { /* isolate subscriber errors */ }
    }
  }

  _openStream() {
    if (this._stream || typeof this._EventSource !== 'function') return
    const es = this.openStream()
    es.addEventListener('state', (event) => {
      try {
        const parsed = JSON.parse(event.data)
        if (parsed && parsed.ok === true) this._notify(parsed)
      } catch { /* ignore malformed SSE payload */ }
    })
    es.addEventListener?.('delta', (event) => {
      try {
        const delta = JSON.parse(event.data)
        if (!this._state || delta?.baseRevision !== this._state.revision) {
          void this.getState().then((state) => { if (state?.ok === true) this._notify(state) }).catch(() => {})
          return
        }
        if (
          delta.revision === this._state.revision
          && !(delta.upsertPanes?.length)
          && !(delta.removePaneIds?.length)
        ) {
          return
        }
        const panes = new Map((this._state.panes || []).map((pane) => [String(pane.id), pane]))
        for (const pane of delta.upsertPanes || []) panes.set(String(pane.id), pane)
        for (const id of delta.removePaneIds || []) panes.delete(String(id))
        this._notify({ ...this._state, ...delta, panes: [...panes.values()], ok: true })
      } catch { /* ignore malformed SSE payload */ }
    })
    es.addEventListener?.('planets', (event) => {
      try {
        const planets = JSON.parse(event.data)
        this._notify({ ...this._state, planetaryState: planets, planets, ok: true })
      } catch { /* ignore malformed SSE payload */ }
    })
    es.addEventListener?.('planets-delta', (event) => {
      try {
        const delta = JSON.parse(event.data)
        const previous = this._state?.planetaryState || { projects: [], links: [], hosts: [] }
        const projects = new Map((previous.projects || []).map((project) => [String(project.id), project]))
        for (const project of delta.upsertProjects || []) projects.set(String(project.id), project)
        for (const id of delta.removeProjectIds || []) projects.delete(String(id))
        const planets = { ...previous, ...delta, projects: [...projects.values()] }
        this._notify({ ...this._state, planetaryState: planets, planets, ok: true })
      } catch { /* ignore malformed SSE payload */ }
    })
    this._stream = es
  }

  _closeStream() {
    if (!this._stream) return
    try { this._stream.close() } catch { /* ignore */ }
    this._stream = null
  }

  subscribe(listener) {
    this._listeners.add(listener)
    if (this._state) listener(this._state)
    if (this._listeners.size === 1) {
      this._openStream()
      if (!this._state) {
        void this.getState().then((s) => {
          if (s && s.ok === true && this._listeners.size > 0) this._notify(s)
        }).catch(() => {})
      }
    }
    return () => {
      this._listeners.delete(listener)
      if (this._listeners.size === 0) this._closeStream()
    }
  }

  reconnect() {
    this._closeStream()
    if (this._listeners.size > 0) this._openStream()
    return this.getState().then((s) => {
      if (s && s.ok === true) this._notify(s)
      return s
    })
  }

  async _json(url, init) {
    if (typeof this._fetch !== 'function') {
      return { ok: false, status: 503, reason: 'herdr-offline', message: 'fetch 不可用' }
    }
    const method = String(init?.method || 'GET').toUpperCase()
    const isIdempotentGet = method === 'GET'
    const attempt = async () => {
      const response = await this._fetch(url, { credentials: 'same-origin', ...init })
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = { ok: false, reason: 'internal', message: `HTTP ${response.status}` }
      }
      if (payload && typeof payload === 'object') {
        return { status: response.status, ...payload }
      }
      return { ok: false, status: response.status, reason: 'internal', message: '响应格式错误' }
    }
    try {
      return await attempt()
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { ok: false, status: 0, aborted: true, reason: 'aborted', message: '请求已取消' }
      }
      if (isIdempotentGet) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        try {
          return await attempt()
        } catch (retryError) {
          if (retryError?.name === 'AbortError') {
            return { ok: false, status: 0, aborted: true, reason: 'aborted', message: '请求已取消' }
          }
          const raw = String(retryError?.message ?? retryError)
          const friendly = /failed to fetch|load failed|networkerror/i.test(raw)
            ? '网络请求暂时中断，正在自动重连…'
            : raw
          return { ok: false, status: 503, reason: 'herdr-offline', message: friendly }
        }
      }
      const raw = String(error?.message ?? error)
      const friendly = /failed to fetch|load failed|networkerror/i.test(raw)
        ? '网络请求暂时中断，请稍后重试'
        : raw
      return { ok: false, status: 503, reason: 'herdr-offline', message: friendly }
    }
  }

  async getState() {
    return await this._json(`${this.baseUrl}/state`)
  }

  async getTelemetry() {
    return await this._json(`${this.baseUrl}/telemetry`)
  }

  async getMetrics(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/metrics?${params.toString()}`)
  }

  async getMachines({ refresh = false } = {}) {
    const qs = refresh ? '?refresh=1' : ''
    return await this._json(`${this.baseUrl}/machines${qs}`)
  }

  async getWorktrees(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/worktrees?${params.toString()}`)
  }

  async listFiles(paneId, q = '') {
    const params = new URLSearchParams({ pane: paneId })
    if (q) params.set('q', String(q))
    return await this._json(`${this.baseUrl}/files?${params.toString()}`)
  }

  async listMachines(opts) {
    return await this.getMachines(opts)
  }

  async toggleMachine(labelOrPayload, patch = undefined) {
    const payload = typeof labelOrPayload === 'string'
      ? { label: labelOrPayload, ...(patch ?? {}) }
      : labelOrPayload
    return await this._json(`${this.baseUrl}/machines/toggle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async reconnectMachine(label) {
    const payload = typeof label === 'string' ? { label } : label
    return await this._json(`${this.baseUrl}/machines/reconnect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async connectAllMachines() {
    return await this._json(`${this.baseUrl}/machines/connect-all`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
  }

  async addMachine(payload) {
    return await this._json(`${this.baseUrl}/machines/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async removeMachine(label) {
    const payload = typeof label === 'string' ? { label } : label
    return await this._json(`${this.baseUrl}/machines/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async getSshConfig() {
    return await this._json(`${this.baseUrl}/machines/ssh-config`)
  }

  async diagnoseMachine(label, opts = {}) {
    const payload = typeof label === 'string' ? { label, ...(isPlainObject(opts) ? opts : {}) } : label
    return await this._json(`${this.baseUrl}/machines/diagnose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  // Compatibility responses for connection panels awaiting the discovery-only API.
  async getSshConnections() { return { ok: true, hosts: [] } }
  async resetSshConnection(label) { return { ok: true, label: String(label ?? ''), closed: false } }
  async warmSshConnection(label) { return { ok: true, label: String(label ?? ''), alive: false, reused: false } }

  async ptyOpen(payload = {}) {
    return await this._json(`${this.baseUrl}/pty/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async ptyCloseKeepalive(sessionId) {
    return await this.ptyClose(sessionId)
  }

  subscribePty(sessionId, onEvent, opts = {}) {
    if (typeof this._EventSource !== 'function' || !sessionId) {
      return () => {}
    }
    const url = `${this.baseUrl}/pty/stream?id=${encodeURIComponent(sessionId)}`
    let closed = false
    let es
    try {
      es = new this._EventSource(url)
    } catch {
      opts?.onError?.(undefined, { readyState: 2 })
      return () => {}
    }
    const dispatch = (eventType) => (event) => {
      if (closed || !event?.data) return
      try {
        const parsed = JSON.parse(event.data)
        onEvent?.(parsed && typeof parsed === 'object' ? { type: parsed.type ?? eventType, ...parsed } : { type: eventType, data: event.data })
      } catch {
        onEvent?.({ type: eventType, data: event.data })
      }
    }
    es.onopen = () => { if (!closed) opts?.onOpen?.() }
    es.onmessage = dispatch('output')
    es.addEventListener?.('snapshot', dispatch('snapshot'))
    es.addEventListener?.('output', dispatch('output'))
    es.addEventListener?.('exit', dispatch('exit'))
    es.onerror = (err) => { if (!closed) opts?.onError?.(err, { readyState: es.readyState }) }
    return () => {
      closed = true
      try { es.close() } catch { /* ignore */ }
    }
  }

  async ptyWrite(sessionId, data) {
    return await this._json(`${this.baseUrl}/pty/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sessionId, sessionId, data }),
    })
  }

  async ptyInput(sessionId, data) {
    return await this.ptyWrite(sessionId, data)
  }

  async ptyResize(sessionId, { cols, rows } = {}) {
    return await this._json(`${this.baseUrl}/pty/resize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sessionId, sessionId, cols, rows }),
    })
  }

  async ptyClose(sessionId) {
    return await this._json(`${this.baseUrl}/pty/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sessionId, sessionId }),
    })
  }

  async getGitDiff(paneId, { base, ignoreWhitespace } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    if (base && base !== 'working') params.set('base', base)
    if (ignoreWhitespace) params.set('ignoreWhitespace', '1')
    return await this._json(`${this.baseUrl}/git?${params.toString()}`)
  }

  async gitGraph(paneId, { limit = 40, branch = null } = {}) {
    const params = new URLSearchParams({ paneId: String(paneId ?? ''), limit: String(limit) })
    if (branch) params.set('branch', branch)
    return await this._json(this.baseUrl + '/git/graph?' + params.toString())
  }

  async gitCommit(paneId, hash) {
    const params = new URLSearchParams({ paneId: String(paneId ?? ''), hash: String(hash ?? '') })
    return await this._json(this.baseUrl + '/git/commit?' + params.toString())
  }

  async gitBranches(paneId) {
    return await this._json(this.baseUrl + '/git/branches?' + new URLSearchParams({ paneId: String(paneId ?? '') }).toString())
  }

  async gitStashes(paneId) {
    return await this._json(this.baseUrl + '/git/stashes?' + new URLSearchParams({ paneId: String(paneId ?? '') }).toString())
  }

  async gitWorkstationAction(paneId, payload = {}) {
    return await this._json(this.baseUrl + '/git/workstation-action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paneId, ...payload }),
    })
  }

  async getGitBlame(paneId, file) {
    const params = new URLSearchParams({ pane: paneId, file })
    return await this._json(`${this.baseUrl}/git/blame?${params.toString()}`)
  }

  async getGitContext(paneId, file, start = 1, end = 40) {
    const params = new URLSearchParams({
      pane: paneId,
      file,
      start: String(start),
      end: String(end),
    })
    return await this._json(`${this.baseUrl}/git/context?${params.toString()}`)
  }

  async getGitHistory(paneId, { file, limit = 20 } = {}) {
    const params = new URLSearchParams({ pane: paneId, limit: String(limit) })
    if (file) params.set('file', file)
    return await this._json(`${this.baseUrl}/git/history?${params.toString()}`)
  }

  async gitAction(paneId, { action, file, confirm = false } = {}) {
    return await this._json(`${this.baseUrl}/git/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pane: paneId,
        action,
        ...(file ? { file } : {}),
        ...(confirm ? { confirm: true } : {}),
      }),
    })
  }

  async renamePane(paneId, title) {
    return await this._json(`${this.baseUrl}/pane/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, title }),
    })
  }


  async getCiCd(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/cicd?${params.toString()}`)
  }

  async getCiCdLogs(paneId, runId) {
    const params = new URLSearchParams({ pane: paneId, runId: String(runId) })
    return await this._json(`${this.baseUrl}/cicd/logs?${params.toString()}`)
  }

  async rerunCiCd(paneId, runId, { confirm = true } = {}) {
    return await this._json(`${this.baseUrl}/cicd/rerun`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, runId: String(runId), confirm: confirm === true }),
    })
  }

  async getCiCdTools({ refresh = false } = {}) {
    const qs = refresh ? '?refresh=1' : ''
    return await this._json(`${this.baseUrl}/cicd/tools${qs}`)
  }

  async resolveFile(paneId, target, { hints = [] } = {}) {
    const params = new URLSearchParams({ pane: paneId, target: String(target ?? '') })
    if (Array.isArray(hints) && hints.length > 0) {
      params.set('hints', hints.slice(0, 30).join(','))
    }
    return await this._json(`${this.baseUrl}/file/resolve?${params.toString()}`)
  }

  async getFilePreview(paneId, filePath, { start = null, end = null, rev = null, reveal = false } = {}) {
    const params = new URLSearchParams({ pane: paneId, path: String(filePath ?? '') })
    if (Number.isInteger(start) && start >= 1) params.set('start', String(start))
    if (Number.isInteger(end) && end >= 1) params.set('end', String(end))
    if (rev === 'HEAD') params.set('rev', 'HEAD')
    if (reveal) params.set('reveal', '1')
    return await this._json(`${this.baseUrl}/file/preview?${params.toString()}`)
  }

  getFileRawUrl(paneId, filePath, { download = false } = {}) {
    const params = new URLSearchParams({ pane: paneId, path: String(filePath ?? '') })
    if (download) params.set('download', '1')
    return `${this.baseUrl}/file/raw?${params.toString()}`
  }

  async getFileTree(paneId, { dir = '', showHidden = false } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    if (dir) params.set('dir', dir)
    if (showHidden) params.set('showHidden', '1')
    return await this._json(`${this.baseUrl}/file/tree?${params.toString()}`)
  }

  subscribeTerminal(paneId, onFrame, opts = {}) {
    if (typeof this._EventSource !== 'function' || !paneId) {
      return () => {}
    }
    const source = opts?.source === 'recent_unwrapped' ? 'recent_unwrapped' : 'visible'
    const params = new URLSearchParams({ pane: paneId, source })
    const url = `${this.baseUrl}/terminal/stream?${params.toString()}`
    let closed = false
    let es
    try {
      es = new this._EventSource(url)
    } catch {
      opts?.onError?.()
      return () => {}
    }
    const handle = (event) => {
      if (closed || !event?.data) return
      try {
        const parsed = JSON.parse(event.data)
        onFrame?.(parsed)
      } catch { /* ignore malformed SSE payload */ }
    }
    es.onopen = () => { if (!closed) opts?.onOpen?.() }
    es.onmessage = handle
    es.addEventListener?.('screen', handle)
    es.addEventListener?.('frame', handle)
    es.onerror = (err) => { if (!closed) opts?.onError?.(err) }
    return () => {
      closed = true
      try { es.close() } catch { /* ignore */ }
    }
  }

  async terminalInput(paneId, payload = {}) {
    return await this._json(`${this.baseUrl}/terminal/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, ...payload }),
    })
  }

  async terminalResize(paneId, { cols, rows } = {}) {
    return await this._json(`${this.baseUrl}/terminal/resize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, cols, rows }),
    })
  }

  async terminalScroll(paneId, body = {}) {
    const payload = isPlainObject(body) ? body : { lines: body }
    return await this._json(`${this.baseUrl}/terminal/scroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pane: paneId,
        paneId,
        ...(payload.deltaLines !== undefined ? { deltaLines: payload.deltaLines } : {}),
        ...(payload.lines !== undefined ? { lines: payload.lines } : {}),
        ...(payload.offsetFromBottom !== undefined ? { offsetFromBottom: payload.offsetFromBottom } : {}),
      }),
    })
  }

  async terminalLayout(paneId, body = {}) {
    const payload = isPlainObject(body) ? body : {}
    return await this._json(`${this.baseUrl}/terminal/layout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, paneId, ...payload }),
    })
  }

  async getFrames(paneId, { after, before, limit } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    if (after !== undefined && after !== null) params.set('after', String(after))
    if (before !== undefined && before !== null) params.set('before', String(before))
    if (limit !== undefined && limit !== null) params.set('limit', String(limit))
    return await this._json(`${this.baseUrl}/frames?${params.toString()}`)
  }

  async getScreen(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/screen?${params.toString()}`)
  }

  async act(request) {
    return await this._json(`${this.baseUrl}/act`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
  }

  async setPolicy(write) {
    return await this._json(`${this.baseUrl}/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ write }),
    })
  }

  async registerBot(bot) {
    return await this._json(`${this.baseUrl}/bots/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(bot),
    })
  }

  async spawn(spec) {
    return await this._json(`${this.baseUrl}/spawn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(spec),
    })
  }

  async spawnAgent(spec) {
    return await this.spawn(spec)
  }

  async getAcp() { return await this._json(this.baseUrl + '/acp/sessions') }
  async listAcp() { return await this.getAcp() }
  async connectAcp(body = {}) { return await this._json(this.baseUrl + '/acp/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }) }
  async disconnectAcp(id) { return await this._json(this.baseUrl + '/acp/sessions/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) }) }
  async getAcpPresets() { return await this._json(this.baseUrl + '/acp/presets') }
  async getAcpCatalog() { return await this._json(this.baseUrl + '/acp/catalog') }
  async saveAcpProfile(profile) { return await this._json(this.baseUrl + '/acp/profiles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...profile, confirm: true }) }) }
  async resumeAcpSession(id, body = {}) { return await this._json(this.baseUrl + '/acp/sessions/' + encodeURIComponent(id) + '/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }) }
  async getWorkspaceSyncPrefs() { return await this._json(this.baseUrl + '/workspace-sync/prefs') }
  async saveWorkspaceSyncPrefs(body = {}) { return await this._json(this.baseUrl + '/workspace-sync/prefs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }
  async hideWorkspaceSyncItem(body = {}) { return await this._json(this.baseUrl + '/workspace-sync/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }
  async unhideWorkspaceSyncItem(body = {}) { return await this._json(this.baseUrl + '/workspace-sync/unhide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }
  async getWorkspaceSyncBindings() { return await this._json(this.baseUrl + '/workspace-sync/bindings') }
  async reconcileWorkspaceSync() { return await this._json(this.baseUrl + '/workspace-sync/reconcile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }) }
  async spawnWorkspaceSession(body = {}) { return await this._json(this.baseUrl + '/workspace-sync/spawn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }) }

  close() {
    this._listeners.clear()
    this._closeStream()
  }
}
