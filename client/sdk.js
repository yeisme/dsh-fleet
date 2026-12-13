/** Single HTTP/SSE client for dsh-fleet (the only place fetch/EventSource live). */
const uid = () => globalThis.crypto?.randomUUID?.() || `f-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
const int = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : null)
const str = (v) => (typeof v === 'string' && v ? v : null)

/** Frozen ACP session contract: the client only ever branches on these conflict codes. */
export const SESSION_CONFLICT_CODES = Object.freeze({ session_busy: 409, operation_replay: 409, session_revision_conflict: 409, session_locked: 423 })

/** Idempotent operation id: retries MUST reuse it so the server never double-prompts. */
export const createOperationId = () => `op-${uid()}`

/** Canonical sync cursor: monotonic `cursor` plus three sequence lags. Never invents a cursor. */
export function normalizeSyncCursor(raw) {
  const s = raw && typeof raw === 'object' ? (raw.syncCursor && typeof raw.syncCursor === 'object' ? { ...raw, ...raw.syncCursor } : raw) : {}
  const hostSeq = int(s.hostSeq), acpSeq = int(s.acpSeq), fleetSeq = int(s.fleetSeq)
  const cursor = int(s.cursor) ?? [hostSeq, acpSeq, fleetSeq].reduce((a, b) => (a === null ? b : b === null ? a : Math.max(a, b)), null)
  return { cursor, hostSeq, acpSeq, fleetSeq, state: str(s.state), digestHash: str(s.digestHash) }
}

/** Lock labels are display-only and must never leak prompts, paths, tokens or full client ids. */
export const redactOwnerLabel = (v) => String(v ?? '').replace(/(?:[A-Za-z]:)?(?:\/[\w.@+-]+){2,}\/?/g, '[path]').replace(/[A-Za-z0-9_-]{12,}/g, '[redacted]').trim().slice(0, 48)

/** Maps a thrown HTTP error onto the frozen vocabulary; unknown failures stay `null` and retryable. */
export function normalizeSessionConflict(e) {
  const status = Number.isFinite(Number(e?.status)) ? Number(e.status) : null
  const code = String(e?.code || e?.conflict || '').trim()
  const conflict = Object.hasOwn(SESSION_CONFLICT_CODES, code) ? code : status === 423 ? 'session_locked' : status === 409 ? 'session_revision_conflict' : null
  const l = e?.lock && typeof e.lock === 'object' ? e.lock : null
  return {
    conflict, status, code: code || null,
    retryAfterMs: int(e?.retryAfterMs),
    currentOperationId: str(e?.currentOperationId),
    lock: l ? { owner: redactOwnerLabel(l.owner), operationId: str(l.operationId), kind: str(l.kind), acquiredAt: int(l.acquiredAt), expiresAt: int(l.expiresAt) } : null,
    receipt: e?.receipt && typeof e.receipt === 'object' ? e.receipt : null,
    syncCursor: normalizeSyncCursor(e?.syncCursor || (e?.currentRevision !== undefined ? { hostSeq: e.currentRevision } : null)),
    retryable: conflict !== 'operation_replay',
  }
}

const qs = (p) => { const s = new URLSearchParams(Object.entries(p || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : '' }
const GETS = 'getConfig:/config getTelemetry:/telemetry getDoctor:/doctor getLicense:/license getAcpPresets:/acp/presets getAcpBindings:/acp/bindings listHistory:/acp/history getHerdrState:/herdr/state getHerdrDiff:/herdr/diff getHerdrIntegrations:/herdr/integrations getRuns:/herdr/runs'
const POSTS = 'spawnAcpSession:/acp/sessions flushAcpPool:/acp/pool/flush importHistory:/acp/history/import uploadHistory:/acp/history/upload forkSession:/acp/fork importHerdr:/acp/import-herdr actHerdr:/herdr/act manageHerdr:/herdr/manage gitHerdr:/herdr/git createRun:/herdr/runs captureCheckpoint:/herdr/checkpoints/capture rewindCheckpoint:/herdr/checkpoints/rewind runJudge:/herdr/judge openInIde:/herdr/open-ide'
const EVENTS = [['acp:snapshot', 'onAcpSnapshot'], ['acp:binding', 'onAcpBinding'], ['acp:session-event', 'onAcpSessionEvent'], ['herdr:state', 'onHerdrState'], ['herdr:frame', 'onHerdrFrame'], ['herdr:runs', 'onHerdrRuns']]

export function createFleetClient({ baseUrl = '/plugin/fleet', fetchImpl = globalThis.fetch, EventSourceImpl } = {}) {
  const base = String(baseUrl || '/plugin/fleet').replace(/\/+$/, ''), clientId = uid(), e = encodeURIComponent
  let watchedUid = null

  async function api(path, init = {}) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable')
    const headers = { ...(init.headers || {}) }
    if (init.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json'
    const res = await fetchImpl(`${base}${path}`, { credentials: 'same-origin', ...init, headers })
    const data = await res.json().catch(() => ({ ok: false, reason: `http-${res.status}` }))
    if (!res.ok) throw Object.assign(new Error(data?.error || data?.message || data?.reason || `HTTP ${res.status}`), {
      status: res.status, code: data?.code, currentRevision: data?.currentRevision, reason: data?.reason || `http-${res.status}`,
      lock: data?.lock, retryAfterMs: data?.retryAfterMs, syncCursor: data?.syncCursor, receipt: data?.receipt, currentOperationId: data?.currentOperationId,
    })
    return data
  }
  const post = (p, b) => api(p, { method: 'POST', body: JSON.stringify(b ?? {}) })
  const setWatch = (u) => { watchedUid = u || null; return post('/watch', { clientId, uid: watchedUid }) }
  const s = (id, t) => `/acp/sessions/${e(id)}/${t}`

  function connectStream(h = {}) {
    const ES = EventSourceImpl || globalThis.EventSource
    if (typeof ES !== 'function') return () => {}
    let closed = false, es = null, timer = null, delay = 1500
    const open = () => {
      if (closed) return
      es = new ES(`${base}/stream${qs({ clientId })}`, { withCredentials: true })
      for (const [ev, key] of EVENTS) { const fn = h[key]; if (fn) es.addEventListener(ev, (m) => { try { fn(JSON.parse(m.data)) } catch {} }) }
      es.onopen = () => { delay = 1500; if (watchedUid) void post('/watch', { clientId, uid: watchedUid }).catch(() => {}) }
      es.onerror = () => { try { es?.close() } catch {}; es = null; h.onError?.(); if (!closed) { clearTimeout(timer); timer = setTimeout(open, delay); delay = Math.min(6000, delay * 2) } }
    }
    open()
    return () => { closed = true; clearTimeout(timer); if (watchedUid) { watchedUid = null; void post('/watch', { clientId, uid: null }).catch(() => {}) } try { es?.close() } catch {}; es = null }
  }

  const client = {
    clientId, api, connectStream, setWatch,
    updateConfig: (p) => api('/config', { method: 'PUT', body: JSON.stringify(p) }),
    probeAcpPreset: (id) => post(`/acp/presets/${e(id)}/probe`),
    switchEngine: (id, p) => post(s(id, 'switch-engine'), p),
    setModel: (id, modelId, reasoningEffort) => post(s(id, 'model'), { modelId, ...(reasoningEffort ? { reasoningEffort } : {}) }),
    setMode: (id, modeId) => post(s(id, 'mode'), { modeId }),
    resetThread: (id) => post(s(id, 'reset-thread')),
    reconcileHandoff: (id, action) => post(s(id, 'handoff'), { action }),
    /** Frozen message contract: one host session, one idempotent operation. */
    sendSessionMessage: (id, body) => post(s(id, 'messages'), body),
    /** Read-only lock truth: displayable, never decided locally. */
    getSessionLock: (id) => api(s(id, 'lock')),
    getSessionContext: (id, limit) => api(`${s(id, 'context')}${qs({ limit })}`),
    releaseSessionLock: (id, operationId) => post(s(id, 'lock'), { action: 'release', ...(operationId ? { operationId } : {}) }),
    /** Cursor replay after reconnect — never resubmits text. */
    reconcileSession: (id, body) => post(s(id, 'reconcile'), body),
    exportSession: (id) => api(s(id, 'export')),
    sendToAgy: (id, p) => post(s(id, 'send-agy'), p),
    previewHistory: (key) => api(`/acp/history/preview${qs({ key })}`),
    installHerdrIntegration: (id) => post('/herdr/integrations/install', { id }),
    actRun: (id, b) => post(`/herdr/runs/${e(id)}/action`, b),
    verifyRun: (id, b) => post(`/herdr/runs/${e(id)}/verify`, b),
    deleteRun: (id) => api(`/herdr/runs/${e(id)}`, { method: 'DELETE' }),
    gitAction: (b) => post('/herdr/git', b),
    getCheckpoints: (u) => api(`/herdr/checkpoints${qs(typeof u === 'string' ? { uid: u } : u)}`),
    getJudgeReviews: (u) => api(`/herdr/judge${qs(typeof u === 'string' ? { uid: u } : u)}`),
    activateLicense: (key) => post('/license', { key }),
    clearLicense: () => post('/license', { action: 'clear' }),
  }
  for (const [src, mk] of [[GETS, (p) => (q) => api(q ? `${p}${qs(q)}` : p)], [POSTS, (p) => (b) => post(p, b)]])
    for (const w of src.split(' ')) { const i = w.indexOf(':'); client[w.slice(0, i)] = mk(w.slice(i + 1)) }
  return Object.freeze(client)
}
