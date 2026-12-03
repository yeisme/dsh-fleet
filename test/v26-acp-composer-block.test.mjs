import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  READONLY_COMPOSER_REASON,
  isReadonlyAcpBinding,
  startAcpComposerBlocks,
} from '../src/bridge/acp-composer-block.js'

/** A fake of the host's `ctx.conversation.blocks`: remembers the block per session and the order of calls. */
function createFakeBlocks({ throwOn = null } = {}) {
  const active = new Map()
  const calls = []
  return {
    active,
    calls,
    set(sessionId, block) {
      calls.push([sessionId, block === undefined ? undefined : { ...block }])
      if (throwOn && throwOn === sessionId) throw new Error('host blocks API exploded')
      if (block === undefined) active.delete(sessionId)
      else active.set(sessionId, { ...block })
    },
  }
}

/** A fake bridge store: a list of bindings and a listener set, notified on `setBindings`. */
function createFakeStore(initial = []) {
  let bindings = initial
  const listeners = new Set()
  return {
    listeners,
    setBindings(next) {
      bindings = next
      for (const fn of [...listeners]) fn()
    },
    subscribeBridgeStore(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    listBridgeBindings: () => bindings,
  }
}

const acp = (sessionId, extra = {}) => ({ sessionId, engine: 'acp', mode: 'live', ...extra })
const readonly = (sessionId, extra = {}) => acp(sessionId, { mode: 'archive', ...extra })

describe('V26 composer block helper (acp-composer-block.js)', () => {
  it('blocks read-only ACP copies with the documented reason and leaves live sessions alone', () => {
    const blocks = createFakeBlocks()
    const store = createFakeStore([readonly('fleet-acp-ro-1'), acp('fleet-acp-live-1')])
    const dispose = startAcpComposerBlocks({ blocks, store })

    assert.equal(READONLY_COMPOSER_REASON, '只读副本：使用上方「续聊」或「Fork 到 DSH 原生」继续')
    assert.deepEqual([...blocks.active.keys()], ['fleet-acp-ro-1'])
    assert.deepEqual(blocks.active.get('fleet-acp-ro-1'), { reason: READONLY_COMPOSER_REASON })
    assert.equal(typeof dispose, 'function')
    dispose()
  })

  it('treats every read-only spelling the store knows as read-only, and nothing else', () => {
    assert.equal(isReadonlyAcpBinding({ mode: 'archive' }), true)
    assert.equal(isReadonlyAcpBinding({ readonly: true }), true)
    assert.equal(isReadonlyAcpBinding({ importMode: 'readonly' }), true)
    assert.equal(isReadonlyAcpBinding({ recovery: { level: 'readonly' } }), true)
    assert.equal(isReadonlyAcpBinding({ mode: 'live', recovery: { level: 'L1a' } }), false)
    assert.equal(isReadonlyAcpBinding(null), false)
    assert.equal(isReadonlyAcpBinding('archive'), false)
  })

  it('sets the block when a session becomes read-only and clears it on upgrade, without re-setting what did not change', () => {
    const blocks = createFakeBlocks()
    const store = createFakeStore([acp('fleet-acp-a'), acp('fleet-acp-b')])
    const dispose = startAcpComposerBlocks({ blocks, store })
    assert.equal(blocks.calls.length, 0, 'nothing is read-only yet, nothing is set')

    store.setBindings([readonly('fleet-acp-a'), acp('fleet-acp-b')])
    assert.deepEqual([...blocks.active.keys()], ['fleet-acp-a'])
    assert.equal(blocks.calls.length, 1)

    // An unrelated store change must not hammer the host API.
    store.setBindings([readonly('fleet-acp-a', { title: 'renamed' }), acp('fleet-acp-b', { status: 'working' })])
    assert.equal(blocks.calls.length, 1, 'already blocked sessions are not set again')

    // The upgrade: same session id, now live -> the block is lifted.
    store.setBindings([acp('fleet-acp-a', { recovery: { level: 'L1b', resumedVia: 'session/load' } }), acp('fleet-acp-b')])
    assert.equal(blocks.active.size, 0)
    assert.deepEqual(blocks.calls.at(-1), ['fleet-acp-a', undefined])
    dispose()
  })

  it('clears the block when the read-only session disappears or is hidden', () => {
    const blocks = createFakeBlocks()
    const store = createFakeStore([readonly('fleet-acp-gone'), readonly('fleet-acp-hidden')])
    const dispose = startAcpComposerBlocks({ blocks, store })
    assert.equal(blocks.active.size, 2)

    store.setBindings([readonly('fleet-acp-hidden', { hidden: true })])
    assert.equal(blocks.active.size, 0, 'removed and hidden sessions must not keep a block')
    dispose()
  })

  it('only ever touches ACP bridge sessions', () => {
    const blocks = createFakeBlocks()
    const store = createFakeStore([
      { sessionId: 'native-dsh-1', mode: 'archive' },
      { sessionId: 'fleet-herdr-1', engine: 'herdr', mode: 'archive' },
      { sessionId: 'fleet-acp-by-id', mode: 'archive' },
      { sessionId: 'x-runtime', runtime: 'acp', readonly: true },
    ])
    const dispose = startAcpComposerBlocks({ blocks, store })
    assert.deepEqual([...blocks.active.keys()].sort(), ['fleet-acp-by-id', 'x-runtime'])
    dispose()
  })

  it('dispose unsubscribes, lifts every block it set, and is idempotent', () => {
    const blocks = createFakeBlocks()
    const store = createFakeStore([readonly('fleet-acp-1'), readonly('fleet-acp-2')])
    const dispose = startAcpComposerBlocks({ blocks, store })
    assert.equal(store.listeners.size, 1)
    assert.equal(blocks.active.size, 2)

    dispose()
    assert.equal(store.listeners.size, 0, 'the store subscription is released')
    assert.equal(blocks.active.size, 0, 'every block is lifted')

    const callsAfterDispose = blocks.calls.length
    dispose()
    store.setBindings([readonly('fleet-acp-3')])
    assert.equal(blocks.calls.length, callsAfterDispose, 'a disposed helper does nothing, even if notified late')
  })

  it('accepts the store under its plain names (subscribe / list) and a store-provided isReadonlyBinding', () => {
    const blocks = createFakeBlocks()
    const listeners = new Set()
    let items = [{ sessionId: 'fleet-acp-custom', engine: 'acp', frozen: true }]
    const store = {
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      list: () => items,
      isReadonlyBinding: (binding) => binding.frozen === true,
    }
    const dispose = startAcpComposerBlocks({ blocks, store })
    assert.deepEqual([...blocks.active.keys()], ['fleet-acp-custom'])
    items = []
    for (const fn of listeners) fn()
    assert.equal(blocks.active.size, 0)
    dispose()
  })

  it('survives a throwing host API or store, and is inert without the two collaborators', () => {
    const blocks = createFakeBlocks({ throwOn: 'fleet-acp-bad' })
    const store = createFakeStore([readonly('fleet-acp-bad'), readonly('fleet-acp-good')])
    const dispose = startAcpComposerBlocks({ blocks, store })
    assert.ok(blocks.active.has('fleet-acp-good'), 'one failing set does not stop the others')
    dispose()

    const brokenStore = { subscribeBridgeStore: () => () => {}, listBridgeBindings: () => { throw new Error('boom') } }
    assert.doesNotThrow(() => startAcpComposerBlocks({ blocks: createFakeBlocks(), store: brokenStore })())

    for (const args of [undefined, {}, { blocks: createFakeBlocks() }, { store: createFakeStore() }, { blocks: {}, store: createFakeStore() }]) {
      const noop = startAcpComposerBlocks(args)
      assert.equal(typeof noop, 'function')
      assert.doesNotThrow(() => noop())
    }
  })
})
