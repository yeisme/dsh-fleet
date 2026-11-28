import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutProjects, projectGroups, canvasBounds } from '../src/features/topology/canvas/layout.js'
test('layout keeps existing project coordinates', () => { const first = layoutProjects([{ id: 'a' }, { id: 'b' }]); const next = layoutProjects([{ id: 'new' }, { id: 'a' }, { id: 'b' }], first); assert.deepEqual(next.find((item) => item.id === 'a').x, first.find((item) => item.id === 'a').x) })
test('layout assigns deterministic positions to new projects', () => { assert.deepEqual(layoutProjects([{ id: 'b' }, { id: 'a' }]).map((item) => item.id), ['a', 'b']) })
test('project groups exclude shell panes', () => { assert.equal(projectGroups([{ id: 'shell', agent: null }, { id: 'a', agent: { kind: 'codex' }, workspaceId: 'p' }]).length, 1) })
test('canvas bounds cover project rectangles', () => { assert.deepEqual(canvasBounds([{ x: 4, y: 5, width: 10, height: 20 }]), { x: 0, y: 0, right: 14, bottom: 25 }) })
