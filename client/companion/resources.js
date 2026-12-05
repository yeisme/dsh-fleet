/**
 * `fleet` DSH resource protocol (`dsh-resource://fleet/pane/<encodedUid>?tab=<stream|terminal|diff>`).
 * Strictly releases server ViewportLease the instant `ctx.signal` aborts (tab closed / switched).
 */

export function buildFleetPaneAddress(uid, tab = 'stream') {
  const safeTab = tab === 'terminal' || tab === 'diff' ? tab : 'stream'
  return `dsh-resource://fleet/pane/${encodeURIComponent(String(uid || ''))}?tab=${safeTab}`
}

export function parseFleetPaneAddress(address) {
  try {
    const u = new URL(String(address || ''))
    if (u.protocol !== 'dsh-resource:' || u.hostname !== 'fleet') return null
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts[0] !== 'pane' || !parts[1]) return null
    const uid = decodeURIComponent(parts.slice(1).join('/'))
    const tab = u.searchParams.get('tab') || 'stream'
    return { uid, tab: tab === 'terminal' || tab === 'diff' ? tab : 'stream' }
  } catch {
    return null
  }
}

export function installFleetResources(ctx, sdk) {
  try {
    ctx.inject?.(['resources'], (scope) => {
      const resources = scope.resources
      if (!resources || typeof resources.register !== 'function') return

      const provider = {
        protocol: 'fleet',
        async *open(address, { signal }) {
          const parsed = parseFleetPaneAddress(address)
          if (!parsed) {
            yield { ok: false, error: { code: 'fleet/invalid-address', message: `Invalid fleet address: ${address}` } }
            return
          }
          if (signal?.aborted) return

          let leaseId = null
          let stopStream = null
          const queue = []
          let wake = null
          let done = false

          const push = (item) => {
            queue.push(item)
            if (wake) {
              const fn = wake
              wake = null
              fn()
            }
          }

          const cleanup = () => {
            done = true
            stopStream?.()
            stopStream = null
            const lid = leaseId
            leaseId = null
            if (lid) void sdk.releaseViewport(lid).catch(() => {})
            if (wake) {
              const fn = wake
              wake = null
              fn()
            }
          }

          signal?.addEventListener('abort', cleanup, { once: true })

          try {
            const lease = await sdk.acquireViewport({ uid: parsed.uid, tab: parsed.tab })
            if (signal?.aborted) {
              if (lease?.leaseId) void sdk.releaseViewport(lease.leaseId).catch(() => {})
              return
            }
            leaseId = lease.leaseId
            stopStream = sdk.subscribeViewport(leaseId, {
              frame: (frame) => push({ ok: true, value: frame }),
              onError: () => push({ ok: false, error: { code: 'fleet/stream-closed', message: 'Viewport stream closed' } }),
            })

            while (!done && !signal?.aborted) {
              if (queue.length === 0) {
                await new Promise((resolve) => { wake = resolve })
              }
              while (queue.length > 0 && !signal?.aborted) {
                yield queue.shift()
              }
            }
          } catch (err) {
            if (!signal?.aborted) {
              yield { ok: false, error: { code: 'fleet/open-failed', message: String(err?.message ?? err) } }
            }
          } finally {
            signal?.removeEventListener('abort', cleanup)
            cleanup()
          }
        },
      }

      scope.effect?.(() => resources.register(provider), 'dsh-fleet: resource protocol')
    })
  } catch {}
}
