/**
 * Single HTTP/SSE client for dsh-fleet v0.2.
 * All browser network requests live strictly inside client/sdk/.
 */
export function createFleetClient({ baseUrl = '/plugin/fleet', fetchImpl = globalThis.fetch } = {}) {
  const base = String(baseUrl || '/plugin/fleet').replace(/\/+$/, '')

  async function requestJson(path, init = {}) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable')
    const headers = { ...(init.headers || {}) }
    if (init.body !== undefined && !headers['content-type']) {
      headers['content-type'] = 'application/json'
    }
    const res = await fetchImpl(`${base}${path}`, {
      credentials: 'same-origin',
      ...init,
      headers,
    })
    const data = await res.json().catch(() => ({ ok: false, reason: `http-${res.status}` }))
    if (!res.ok) {
      const err = new Error(data?.error || data?.message || data?.reason || `HTTP ${res.status}`)
      err.status = res.status
      err.code = data?.code
      err.currentRevision = data?.currentRevision
      err.reason = data?.reason || `http-${res.status}`
      throw err
    }
    return data
  }

  function qs(params) {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
    }
    const s = sp.toString()
    return s ? `?${s}` : ''
  }

  function subscribeSse(path, handlers = {}, { reconnect = true } = {}) {
    if (typeof globalThis.EventSource !== 'function') return () => {}
    let closed = false
    let es = null
    let retryTimer = null

    const connect = () => {
      if (closed) return
      es = new globalThis.EventSource(`${base}${path}`, { withCredentials: true })
      for (const [eventName, fn] of Object.entries(handlers)) {
        if (typeof fn !== 'function' || eventName === 'onError') continue
        es.addEventListener(eventName, (ev) => {
          try { fn(JSON.parse(ev.data)) } catch {}
        })
      }
      es.onerror = () => {
        try { es?.close() } catch {}
        es = null
        handlers.onError?.()
        if (!closed && reconnect) {
          clearTimeout(retryTimer)
          retryTimer = setTimeout(connect, 3000)
        }
      }
    }

    connect()
    return () => {
      closed = true
      clearTimeout(retryTimer)
      try { es?.close() } catch {}
      es = null
    }
  }

  return Object.freeze({
    health: () => requestJson('/health'),
    getConfig: () => requestJson('/config'),
    updateConfig: (patch) => requestJson('/config', { method: 'PUT', body: JSON.stringify(patch) }),

    // Track 1: ACP
    getAcpPresets: () => requestJson('/acp/presets'),
    probeAcpPreset: (id) => requestJson(`/acp/presets/${encodeURIComponent(id)}/probe`, { method: 'POST', body: '{}' }),
    getAcpBindings: () => requestJson('/acp/bindings'),
    spawnAcpSession: (payload) => requestJson('/acp/sessions', { method: 'POST', body: JSON.stringify(payload) }),
    reconnectAcpSession: (id) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/reconnect`, { method: 'POST', body: '{}' }),
    setAcpModel: (id, modelId, reasoningEffort) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/model`, {
      method: 'POST',
      body: JSON.stringify({ modelId, ...(reasoningEffort ? { reasoningEffort } : {}) }),
    }),
    setAcpMode: (id, modeId) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/mode`, { method: 'POST', body: JSON.stringify({ modeId }) }),
    switchSessionEngine: (id, payload) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/switch-engine`, { method: 'POST', body: JSON.stringify(payload) }),
    upgradeAcpSession: (id, payload = {}) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/upgrade`, { method: 'POST', body: JSON.stringify(payload) }),
    listAcpHistory: (params) => requestJson(`/acp/history${qs(params)}`),
    previewAcpHistory: (key) => requestJson(`/acp/history/preview${qs({ key })}`),
    importAcpHistory: (payload) => requestJson('/acp/history/import', { method: 'POST', body: JSON.stringify(payload) }),
    uploadAcpHistory: (payload) => requestJson('/acp/history/upload', { method: 'POST', body: JSON.stringify(payload) }),
    forkAcpSession: (payload) => requestJson('/acp/fork', { method: 'POST', body: JSON.stringify(payload) }),
    importHerdrToDsh: (payload) => requestJson('/acp/import-herdr', { method: 'POST', body: JSON.stringify(payload) }),
    reconcileHandoff: (id, action) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/handoff`, { method: 'POST', body: JSON.stringify({ action }) }),
    exportSessionHandoff: (id) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/export`),
    sendSessionToAgy: (id, payload) => requestJson(`/acp/sessions/${encodeURIComponent(id)}/send-agy`, { method: 'POST', body: JSON.stringify(payload || {}) }),
    subscribeAcp: (handlers) => subscribeSse('/acp/stream', handlers),

    // Track 2: Herdr External Agents (Zero-Write)
    getHerdrState: (params) => requestJson(`/herdr/state${qs(params)}`),
    subscribeHerdrState: (handlers) => subscribeSse('/herdr/stream', handlers),
    actHerdr: (payload) => requestJson('/herdr/act', { method: 'POST', body: JSON.stringify(payload) }),
    getHerdrIntegrations: () => requestJson('/herdr/integrations'),
    installHerdrIntegration: (id) => requestJson('/herdr/integrations/install', { method: 'POST', body: JSON.stringify({ id }) }),
    manageHerdr: (payload) => requestJson('/herdr/manage', { method: 'POST', body: JSON.stringify(payload) }),
    getHerdrDiff: ({ uid, file }) => requestJson(`/herdr/diff${qs({ uid, file })}`),
    acquireViewport: (payload) => requestJson('/herdr/viewports', { method: 'POST', body: JSON.stringify(payload) }),
    subscribeViewport: (leaseId, handlers) => subscribeSse(`/herdr/viewports/${encodeURIComponent(leaseId)}/stream`, handlers, { reconnect: false }),
    releaseViewport: (leaseId) => requestJson(`/herdr/viewports/${encodeURIComponent(leaseId)}`, { method: 'DELETE' }),
  })
}
