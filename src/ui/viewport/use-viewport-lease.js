/**
 * useViewportLease — one Herdr zero-write viewport lease per (pane, machine) for as long as a component shows it.
 *
 * - Opens ONCE per `[client, paneId, machine, enabled, owner]`. Screen revisions and status changes do not re-open it
 *   (V25 re-opened on every `pane.revision`, tearing down and respawning remote `tail`s on each repaint).
 *   `kind` / `cwd` / `session` / `channels` are read through a ref at open time.
 * - Stream events arrive through the shared lease registry (one multiplexed SSE connection for the whole page).
 * - `transcript.reset` replaces frames, everything else upserts by frame id (no duplicate replays).
 * - `gone` (lease GC'd, server restarted) re-opens with backoff up to REOPEN_LIMIT times, then falls back.
 * - `phase === 'fallback'` tells the caller to use its non-lease path (one-shot `getFrames` / `getScreen`).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { getLeaseRegistry } from './lease-registry.js'
import { applyTranscriptEvent, isTerminalMode } from './viewport-frames.js'

export const REOPEN_LIMIT = 3
export const DEFAULT_LEASE_CHANNELS = Object.freeze(['transcript', 'status', 'diff'])

const OFF = Object.freeze({
  phase: 'off',
  mode: null,
  reason: null,
  frames: [],
  diff: null,
  diffFiles: {},
  leaseId: null,
})

/**
 * @param {{
 *   client: object|null, paneId: string|null, machine?: string, kind?: string|null, cwd?: string|null,
 *   session?: object|null, enabled?: boolean, owner?: string, channels?: string[], delayMs?: number,
 * }} options
 */
export function useViewportLease({
  client,
  paneId,
  machine = 'local',
  kind = null,
  cwd = null,
  session = null,
  enabled = true,
  owner = 'viewport',
  channels = DEFAULT_LEASE_CHANNELS,
  delayMs = 0,
} = {}) {
  const [state, setState] = useState(OFF)
  const metaRef = useRef({ kind, cwd, session, channels })
  metaRef.current = { kind, cwd, session, channels }
  const leaseRef = useRef(null)
  const delayRef = useRef(delayMs)
  delayRef.current = delayMs

  useEffect(() => {
    const viewports = client?.viewports
    if (!enabled || !paneId) {
      setState(OFF)
      return undefined
    }
    if (!viewports?.supported) {
      setState({ ...OFF, phase: 'fallback', reason: 'unsupported' })
      return undefined
    }
    const registry = getLeaseRegistry(client)
    let cancelled = false
    let release = null
    let reopenCount = 0
    let timer = null

    const fallBack = (reason) => {
      leaseRef.current = null
      setState((prev) => ({ ...prev, phase: 'fallback', reason: reason ?? prev.reason, leaseId: null }))
    }

    const onEvent = (event) => {
      if (cancelled || !event) return
      switch (event.type) {
        case 'status':
          setState((prev) => {
            const mode = typeof event.mode === 'string' ? event.mode : prev.mode
            return { ...prev, mode, reason: event.reason ?? null, phase: isTerminalMode(mode) ? 'fallback' : 'live' }
          })
          break
        case 'transcript':
          setState((prev) => {
            const frames = applyTranscriptEvent(prev.frames, event)
            return frames === prev.frames ? prev : { ...prev, frames }
          })
          break
        case 'diff':
          if (typeof event.file === 'string' && event.file) {
            setState((prev) => ({ ...prev, diffFiles: { ...prev.diffFiles, [event.file]: event } }))
          } else {
            setState((prev) => ({ ...prev, diff: event }))
          }
          break
        case 'gone':
        case 'stream-failed':
          try { release?.() } catch { /* ignore */ }
          release = null
          leaseRef.current = null
          if (event.type === 'gone' && reopenCount < REOPEN_LIMIT) {
            reopenCount += 1
            setState((prev) => ({ ...prev, phase: 'opening', leaseId: null }))
            timer = setTimeout(openLease, 400 * 2 ** reopenCount)
          } else {
            fallBack(event.reason ?? event.type)
          }
          break
        default:
          break
      }
    }

    async function openLease() {
      timer = null
      const meta = metaRef.current
      let res
      try {
        res = await viewports.open({
          paneId,
          machine: machine || 'local',
          kind: meta.kind ?? null,
          cwd: meta.cwd ?? null,
          session: meta.session ?? null,
          channels: Array.isArray(meta.channels) ? [...meta.channels] : [...DEFAULT_LEASE_CHANNELS],
        })
      } catch {
        res = { ok: false, reason: 'network' }
      }
      const leaseId = res?.leaseId || res?.viewportId || null
      if (cancelled) {
        if (res?.ok && leaseId) void Promise.resolve(viewports.close(leaseId)).catch(() => {})
        return
      }
      if (!res?.ok || !leaseId) {
        fallBack(res?.reason || 'open-failed')
        return
      }
      leaseRef.current = leaseId
      setState((prev) => ({
        ...prev,
        phase: isTerminalMode(res.mode) ? 'fallback' : 'live',
        mode: res.mode ?? prev.mode,
        leaseId,
      }))
      release = registry
        ? registry.acquire({ leaseId, owner, paneId, onEvent })
        : () => { void Promise.resolve(viewports.close(leaseId)).catch(() => {}) }
    }

    setState({ ...OFF, phase: 'opening' })
    if (delayRef.current > 0) timer = setTimeout(openLease, delayRef.current)
    else void openLease()

    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
      try { release?.() } catch { /* ignore */ }
      release = null
      leaseRef.current = null
    }
  }, [client, paneId, machine, enabled, owner])

  const refreshDiff = useCallback((file = null) => {
    const leaseId = leaseRef.current
    if (!leaseId || typeof client?.viewports?.refreshDiff !== 'function') {
      return Promise.resolve({ ok: false, reason: 'no-lease' })
    }
    return client.viewports.refreshDiff(leaseId, { file, force: true })
  }, [client])

  return { ...state, refreshDiff }
}
