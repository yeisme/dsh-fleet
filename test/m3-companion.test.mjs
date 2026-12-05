import assert from 'node:assert/strict'
import test from 'node:test'
import { buildFleetPaneAddress, installFleetResources, parseFleetPaneAddress } from '../client/companion/resources.js'
import { pickFreeBinding } from '../client/companion/shortcuts.js'

test('fleet resource address encodes/decodes local and SSH UIDs cleanly', () => {
  const addr1 = buildFleetPaneAddress('local:w1:p7', 'terminal')
  assert.equal(addr1, 'dsh-resource://fleet/pane/local%3Aw1%3Ap7?tab=terminal')
  assert.deepEqual(parseFleetPaneAddress(addr1), { uid: 'local:w1:p7', tab: 'terminal' })

  const addr2 = buildFleetPaneAddress('ssh:s101:w2:p3', 'diff')
  assert.deepEqual(parseFleetPaneAddress(addr2), { uid: 'ssh:s101:w2:p3', tab: 'diff' })

  assert.equal(parseFleetPaneAddress('dsh-resource://file/tmp/a.txt'), null)
  assert.equal(parseFleetPaneAddress('sidebar://guide'), null)
})

test('fleet resource provider streams frames and releases server ViewportLease immediately on abort', async () => {
  let provider = null
  const released = []
  let pushFrame = null

  const ctx = {
    inject(deps, fn) {
      if (deps.includes('resources')) {
        fn({
          resources: {
            register(p) { provider = p; return () => {} },
          },
          effect(f) { f() },
        })
      }
    },
  }

  const sdk = {
    async acquireViewport({ uid, tab }) {
      return { leaseId: `lease-${uid}-${tab}` }
    },
    subscribeViewport(_leaseId, { frame }) {
      pushFrame = frame
      return () => {}
    },
    async releaseViewport(id) {
      released.push(id)
      return { ok: true }
    },
  }

  installFleetResources(ctx, sdk)
  assert.equal(provider?.protocol, 'fleet')

  const ac = new AbortController()
  const iter = provider.open(buildFleetPaneAddress('local:w1:p1', 'stream'), { signal: ac.signal })[Symbol.asyncIterator]()

  const firstPromise = iter.next()
  await new Promise((r) => setTimeout(r, 20))
  pushFrame({ ok: true, uid: 'local:w1:p1', screen: 'hello' })
  const first = await firstPromise
  assert.equal(first.done, false)
  assert.equal(first.value.ok, true)
  assert.equal(first.value.value.screen, 'hello')

  // Abort must release the lease immediately
  ac.abort()
  const end = await iter.next()
  assert.equal(end.done, true)
  assert.deepEqual(released, ['lease-local:w1:p1-stream'])
})

test('pickFreeBinding picks conflict-free keychord and never collides with host archive bindings', () => {
  // Simulate KeyJ+meta+shift already taken -> must advance cleanly to KeyE+meta+shift
  const chosen = pickFreeBinding({
    platform: 'mac',
    describeBinding(b) {
      if (b.code === 'KeyJ' && b.shift) return { binding: b, keys: [], issue: null, conflicts: ['other.cmd'] }
      return { binding: b, keys: [], issue: null, conflicts: [] }
    },
  })
  assert.equal(chosen?.mac?.code, 'KeyE')
  assert.equal(chosen?.mac?.shift, true)
  assert.notEqual(chosen?.mac?.code, 'KeyA')
})
