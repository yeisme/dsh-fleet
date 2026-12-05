/**
 * Per-session ACP isolation for DSH native ModelSelect, `/model`, and read-only composer blocks.
 *
 * - Wraps `ctx.modelDirectories.directoryFor(sessionId)` ONLY for `fleet-acp-*` bound sessions.
 * - Non-ACP sessions pass straight through untouched and never see ACP models.
 * - Synchronizes `ctx.conversation.blocks` so readonly imported archives cleanly lock the composer.
 */

function buildDirectorySnapshot(binding, pending = null, error = null) {
  const models = Array.isArray(binding?.models) ? binding.models : []
  const currentId = binding?.currentModelId || models[0]?.id || binding?.presetId || 'default'
  const items = models.length > 0
    ? models.map((m) => ({
        id: m.id,
        name: m.name || m.id,
        ...(m.description ? { description: m.description } : {}),
      }))
    : [{ id: currentId, name: binding?.engineLabel || currentId }]

  return {
    current: { provider: 'acp', model: currentId },
    routable: true,
    groups: [
      {
        id: 'acp',
        name: `${binding?.engineLabel || 'ACP'} (ACP)`,
        models: items,
      },
    ],
    failures: [],
    status: pending ? 'selecting' : 'ready',
    pending,
    error,
  }
}

function createAcpModelDirectory(sessionId, store, sdk) {
  let pending = null
  let error = null
  let snapshot = buildDirectorySnapshot(store.getBinding(sessionId), pending, error)
  const listeners = new Set()

  const refreshSnap = () => {
    const next = buildDirectorySnapshot(store.getBinding(sessionId), pending, error)
    snapshot = next
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  const unsubStore = store.subscribe(refreshSnap)

  const snapshotStore = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }

  return {
    store: snapshotStore,
    async load() {
      await store.refresh()
      refreshSnap()
      return snapshot
    },
    async select(selection) {
      const modelId = selection?.model
      if (!modelId) return { ok: false, error: new Error('missing model id') }
      pending = selection
      error = null
      refreshSnap()
      try {
        const res = await sdk.setAcpModel(sessionId, modelId)
        if (res?.binding) store.upsertBinding(res.binding)
        pending = null
        refreshSnap()
        return { ok: true, value: undefined }
      } catch (err) {
        pending = null
        error = String(err?.message ?? err)
        refreshSnap()
        return { ok: false, error: err }
      }
    },
    resetConnected() {},
    dispose() {
      unsubStore()
      listeners.clear()
    },
  }
}

export function installAcpModelBridge(ctx, store, sdk) {
  const disposers = []

  try {
    ctx.inject?.(['modelDirectories'], (scope) => {
      const resolver = scope.modelDirectories
      if (!resolver || typeof resolver.directoryFor !== 'function') return
      const originalDirectoryFor = resolver.directoryFor.bind(resolver)
      const cache = new Map()

      resolver.directoryFor = (sessionId) => {
        if (typeof sessionId === 'string' && sessionId.startsWith('fleet-acp-')) {
          let dir = cache.get(sessionId)
          if (!dir) {
            dir = createAcpModelDirectory(sessionId, store, sdk)
            cache.set(sessionId, dir)
          }
          return dir
        }
        return originalDirectoryFor(sessionId)
      }

      scope.effect?.(() => () => {
        resolver.directoryFor = originalDirectoryFor
        for (const dir of cache.values()) dir.dispose()
        cache.clear()
      }, 'dsh-fleet: acp model bridge')
    })
  } catch {}

  // Sync read-only composer block via `ctx.conversation.blocks`
  try {
    ctx.inject?.(['conversation'], (scope) => {
      const blocks = scope.conversation?.blocks
      if (!blocks || typeof blocks.set !== 'function') return
      const lockedIds = new Set()

      const syncBlocks = () => {
        const snap = store.getSnapshot()
        const shouldLock = new Set()
        for (const [sid, b] of snap.bindings.entries()) {
          if (b?.readonly) shouldLock.add(sid)
        }
        for (const sid of shouldLock) {
          if (!lockedIds.has(sid)) {
            blocks.set(sid, { reason: '只读历史副本 · 点击上方「续聊」或「Fork」继续' })
            lockedIds.add(sid)
          }
        }
        for (const sid of [...lockedIds]) {
          if (!shouldLock.has(sid)) {
            blocks.set(sid, undefined)
            lockedIds.delete(sid)
          }
        }
      }

      syncBlocks()
      const unsub = store.subscribe(syncBlocks)
      scope.effect?.(() => () => {
        unsub()
        for (const sid of lockedIds) {
          try { blocks.set(sid, undefined) } catch {}
        }
        lockedIds.clear()
      }, 'dsh-fleet: acp readonly blocks')
    })
  } catch {}

  return () => {
    for (const d of disposers) {
      try { d() } catch {}
    }
  }
}
