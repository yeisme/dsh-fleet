import test from 'node:test'
import assert from 'node:assert/strict'
import { LINK_KINDS, linkStyle } from '../shared/contracts/link-styles.js'
test('all semantic links have styles', () => { for (const kind of ['swarm', 'handoff', 'worktree', 'conflict']) assert.equal(typeof linkStyle(kind).color, 'string') })
test('bridge is available as neutral fallback', () => { assert.equal(linkStyle('bridge').arrow, false); assert.ok(LINK_KINDS.includes('bridge')) })
test('reduced motion removes swarm animation dash', () => { assert.equal(linkStyle('swarm', 'light', true).dash, null) })
test('handoff retains arrow semantics', () => { assert.equal(linkStyle('handoff').arrow, true) })
