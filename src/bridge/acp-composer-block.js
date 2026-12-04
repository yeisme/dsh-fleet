/**
 * Keeps the host composer blocked for read-only ACP copies.
 *
 * The host exposes `ctx.conversation.blocks`: `set(sessionId, { reason })` locks a conversation's input box and shows
 * the reason, `set(sessionId, undefined)` lifts it. A read-only copy is an imported transcript with no engine behind
 * it, so it must not be typed into; the inline bar above the composer offers 「续聊」 and 「Fork 到 DSH 原生」 instead.
 *
 * Pure on purpose: both collaborators are injected, so this runs against a fake `blocks` and a fake store in tests.
 * `store` is the bridge store (`fleet-bridge-store.js`): it needs `subscribeBridgeStore(listener) -> unsubscribe` and
 * `listBridgeBindings() -> binding[]` (the plain names `subscribe` / `list` work too), and may bring its own
 * `isReadonlyBinding`.
 */

export const READONLY_COMPOSER_REASON = '只读副本：使用上方「续聊」或「Fork 到 DSH 原生」继续'

/** Same rule as the store's `isReadonlyBinding`; used when the injected store does not provide one. */
export function isReadonlyAcpBinding(binding) {
  if (!binding || typeof binding !== 'object') return false
  return binding.mode === 'archive'
    || binding.readonly === true
    || binding.importMode === 'readonly'
    || binding.recovery?.level === 'readonly'
}

/**
 * @param {{ blocks: { set(sessionId: string, block: { reason: string } | undefined): unknown }, store: object }} deps
 * @returns {() => void} dispose: unsubscribes and lifts every block this helper set
 */
export function startAcpComposerBlocks({ blocks, store } = {}) {
  if (typeof blocks?.set !== 'function' || !store) return () => {}
  const subscribe = store.subscribeBridgeStore ?? store.subscribe
  const list = store.listBridgeBindings ?? store.list
  if (typeof subscribe !== 'function' || typeof list !== 'function') return () => {}
  const isReadonly = typeof store.isReadonlyBinding === 'function' ? store.isReadonlyBinding : isReadonlyAcpBinding

  /** @type {Set<string>} sessions this helper currently blocks */
  const blocked = new Set()
  let disposed = false

  const setBlock = (sessionId, block) => {
    // A broken host API must never take the store notification loop down with it.
    try { blocks.set(sessionId, block) } catch { /* the block is a convenience, not a guarantee */ }
  }

  const sync = () => {
    if (disposed) return
    let items
    try { items = list.call(store) } catch { return }
    const next = new Set()
    for (const binding of Array.isArray(items) ? items : []) {
      const id = typeof binding?.sessionId === 'string' ? binding.sessionId.trim() : ''
      // Hidden means removed from the user's view: nothing to block, and the block must not outlive the session.
      if (!id || binding.hidden === true) continue
      const acp = binding.engine === 'acp' || binding.runtime === 'acp' || /^fleet-acp-/i.test(id)
      if (acp && isReadonly(binding)) next.add(id)
    }
    for (const id of next) {
      if (blocked.has(id)) continue
      blocked.add(id)
      setBlock(id, { reason: READONLY_COMPOSER_REASON })
    }
    for (const id of [...blocked]) {
      if (next.has(id)) continue
      blocked.delete(id)
      setBlock(id, undefined)
    }
  }

  let unsubscribe = null
  try { unsubscribe = subscribe.call(store, sync) } catch { unsubscribe = null }
  sync()

  return () => {
    if (disposed) return
    disposed = true
    try { if (typeof unsubscribe === 'function') unsubscribe() } catch { /* already gone */ }
    for (const id of [...blocked]) setBlock(id, undefined)
    blocked.clear()
  }
}
