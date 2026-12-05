/**
 * Single HTTP/SSE client for dsh-fleet v0.2.
 * All network requests stay strictly inside client/sdk/.
 */
export function createFleetClient({ baseUrl = '/plugin/fleet', fetchImpl = globalThis.fetch } = {}) {
  const base = String(baseUrl || '/plugin/fleet').replace(/\/+$/, '')

  async function requestJson(path, init = {}) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable')
    const res = await fetchImpl(`${base}${path}`, {
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(init.headers || {}) },
      ...init,
    })
    const data = await res.json().catch(() => ({ ok: false, reason: `http-${res.status}` }))
    if (!res.ok) {
      const err = new Error(data?.message || data?.reason || `HTTP ${res.status}`)
      err.status = res.status
      err.reason = data?.reason || `http-${res.status}`
      throw err
    }
    return data
  }

  return Object.freeze({
    health: () => requestJson('/health'),
  })
}
