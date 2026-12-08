/** Single HTTP/SSE client for dsh-fleet v0.5 (zero fetch/EventSource outside this file). */
const uidGen = () => globalThis.crypto?.randomUUID?.() || `f-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
const qs = (p) => { const s = new URLSearchParams(Object.entries(p || {}).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : '' }

export function createFleetClient({ baseUrl = '/plugin/fleet', fetchImpl = globalThis.fetch, EventSourceImpl } = {}) {
  const base = String(baseUrl || '/plugin/fleet').replace(/\/+$/, ''), clientId = uidGen(), e = encodeURIComponent
  let watchedUid = null

  async function api(path, init = {}) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable')
    const headers = { ...(init.headers || {}) }
    if (init.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json'
    const res = await fetchImpl(`${base}${path}`, { credentials: 'same-origin', ...init, headers })
    const data = await res.json().catch(() => ({ ok: false, reason: `http-${res.status}` }))
    if (!res.ok) throw Object.assign(new Error(data?.error || data?.message || data?.reason || `HTTP ${res.status}`), { status: res.status, code: data?.code, currentRevision: data?.currentRevision, reason: data?.reason || `http-${res.status}` })
    return data
  }

  const post = (p, b) => api(p, { method: 'POST', body: JSON.stringify(b ?? {}) })
  const setWatch = (uid) => { watchedUid = uid || null; return post('/watch', { clientId, uid: watchedUid }) }

  function connectStream(h = {}) {
    const ES = EventSourceImpl || globalThis.EventSource
    if (typeof ES !== 'function') return () => {}
    let closed = false, es = null, timer = null, delay = 1500
    const open = () => {
      if (closed) return
      es = new ES(`${base}/stream${qs({ clientId })}`, { withCredentials: true })
      for (const [ev, fn] of [['acp:snapshot', h.onAcpSnapshot], ['acp:binding', h.onAcpBinding], ['herdr:state', h.onHerdrState], ['herdr:frame', h.onHerdrFrame], ['herdr:runs', h.onHerdrRuns]]) {
        if (fn) es.addEventListener(ev, (ev2) => { try { fn(JSON.parse(ev2.data)) } catch {} })
      }
      es.onopen = () => { delay = 1500; if (watchedUid) void post('/watch', { clientId, uid: watchedUid }).catch(() => {}) }
      es.onerror = () => { try { es?.close() } catch {}; es = null; h.onError?.(); if (!closed) { clearTimeout(timer); timer = setTimeout(open, delay); delay = Math.min(6000, delay * 2) } }
    }
    open()
    return () => { closed = true; clearTimeout(timer); if (watchedUid) { watchedUid = null; void post('/watch', { clientId, uid: null }).catch(() => {}) } try { es?.close() } catch {}; es = null }
  }

  const s = (id, t) => `/acp/sessions/${e(id)}/${t}`
  const client = {
    clientId, api, connectStream, setWatch,
    updateConfig: (p) => api('/config', { method: 'PUT', body: JSON.stringify(p) }),
    probeAcpPreset: (id) => post(`/acp/presets/${e(id)}/probe`),
    switchEngine: (id, p) => post(s(id, 'switch-engine'), p),
    setModel: (id, modelId, reasoningEffort) => post(s(id, 'model'), { modelId, ...(reasoningEffort ? { reasoningEffort } : {}) }),
    setMode: (id, modeId) => post(s(id, 'mode'), { modeId }),
    resetThread: (id) => post(s(id, 'reset-thread')),
    reconcileHandoff: (id, action) => post(s(id, 'handoff'), { action }),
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
  for (const w of 'getConfig:/config getTelemetry:/telemetry getDoctor:/doctor getLicense:/license getAcpPresets:/acp/presets getAcpBindings:/acp/bindings listHistory:/acp/history getHerdrState:/herdr/state getHerdrDiff:/herdr/diff getHerdrIntegrations:/herdr/integrations getRuns:/herdr/runs'.split(' ')) {
    const [k, p] = w.split(':'); client[k] = (q) => api(q ? `${p}${qs(q)}` : p)
  }
  for (const w of 'spawnAcpSession:/acp/sessions flushAcpPool:/acp/pool/flush importHistory:/acp/history/import uploadHistory:/acp/history/upload forkSession:/acp/fork importHerdr:/acp/import-herdr actHerdr:/herdr/act manageHerdr:/herdr/manage gitHerdr:/herdr/git createRun:/herdr/runs captureCheckpoint:/herdr/checkpoints/capture rewindCheckpoint:/herdr/checkpoints/rewind runJudge:/herdr/judge openInIde:/herdr/open-ide'.split(' ')) {
    const [k, p] = w.split(':'); client[k] = (b) => post(p, b)
  }
  return Object.freeze(client)
}
