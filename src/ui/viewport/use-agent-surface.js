/**
 * useAgentSurface — the one data path behind every Agent viewport (V26): 指挥台详情, 拓扑抽屉, 监看墙, Teams 抽屉, 右栏.
 *
 *  - frames: a viewport lease (opened once per pane, multiplexed stream) when the host supports it; otherwise the
 *    one-shot `getFrames(40)` read, repeated when the pane's revision moves.
 *  - screen: `getScreen` on open and whenever the pane's revision moves (Herdr only; ACP has no terminal). The approval
 *    card parses its options from this screen, and passes the screen's own revision as `expectRevision`.
 *  - `refreshScreen()` is what approval / composer call after a refusal that says "look again".
 *
 * Pure data: no rendering, no styles. Lease ownership (`owner`) lets a host release its leases explicitly.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createFleetApiClient } from '../../sdk/fleet-api-client.js'
import { isAcpPane } from '../../fleet/pane-helpers.js'
import { paneMachineKey } from '../primitives/hover-card.jsx'
import { useViewportLease } from './use-viewport-lease.js'

const clientCache = new WeakMap()

/** One API client per transport, so every viewport on the page shares one lease registry (one stream). */
export function apiClientFor(transport) {
  if (!transport || typeof transport !== 'object') return null
  let client = clientCache.get(transport)
  if (!client) {
    client = createFleetApiClient({ adapter: transport })
    clientCache.set(transport, client)
  }
  return client
}

/**
 * @param {{ pane: object|null, transport: object|null, owner?: string, leaseDelayMs?: number, enabled?: boolean,
 *   screen?: boolean }} options  `screen: false` skips screen reads (compact wall cells poll on their own cadence)
 */
export function useAgentSurface({ pane, transport, owner = 'viewport', leaseDelayMs = 0, enabled = true, screen = true } = {}) {
  const paneIsAcp = isAcpPane(pane)
  const apiClient = useMemo(() => apiClientFor(transport), [transport])
  const [framesData, setFramesData] = useState(null)
  const [screenData, setScreenData] = useState(null)

  const leaseEnabled = Boolean(enabled && pane && !paneIsAcp && pane.agent !== null && pane.status !== 'offline')
  const lease = useViewportLease({
    client: apiClient,
    paneId: leaseEnabled ? pane.id : null,
    machine: pane ? (paneMachineKey(pane) || 'local') : 'local',
    kind: pane?.agent?.kind ?? null,
    cwd: pane?.cwd ?? null,
    enabled: leaseEnabled,
    owner,
    delayMs: leaseDelayMs,
  })
  const leaseLive = lease.phase === 'live' || lease.phase === 'opening'

  const refreshScreen = useCallback(async () => {
    if (!pane || paneIsAcp || !screen || typeof transport?.getScreen !== 'function') return null
    try {
      const res = await transport.getScreen(pane.id)
      setScreenData(res)
      return res
    } catch {
      setScreenData(null)
      return null
    }
  }, [pane?.id, paneIsAcp, transport, screen])

  // Switching panes never shows the previous pane's frames or screen.
  useEffect(() => {
    setFramesData(null)
    setScreenData(null)
  }, [pane?.id])

  useEffect(() => {
    if (lease.phase === 'live' && lease.frames.length > 0) {
      setFramesData({ ok: true, frames: lease.frames, cursor: null, source: 'viewport' })
    }
  }, [lease.phase, lease.frames])

  useEffect(() => {
    if (!enabled || !pane) return undefined
    let cancelled = false
    if (!leaseLive && typeof transport?.getFrames === 'function' && pane.agent !== null) {
      transport.getFrames(pane.id, { limit: 40 })
        .then((res) => { if (!cancelled && res?.ok) setFramesData(res) })
        .catch(() => {})
    }
    if (screen && !paneIsAcp && pane.status !== 'offline') {
      void refreshScreen()
    }
    return () => { cancelled = true }
  }, [enabled, pane?.id, pane?.revision, pane?.status, paneIsAcp, transport, refreshScreen, leaseLive, screen])

  return {
    apiClient,
    lease,
    paneIsAcp,
    framesData,
    frames: framesData?.frames ?? [],
    screenData,
    refreshScreen,
    setFramesData,
  }
}
