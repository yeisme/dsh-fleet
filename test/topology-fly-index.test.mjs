import test from 'node:test'
import assert from 'node:assert/strict'
import { buildFlyIndex, rankFlyResults } from '../src/features/topology/flyto/fly-index.js'
test('fly index ranks prefix before substring', () => { const index = buildFlyIndex({ panes: [{ id: '1', title: 'alpha' }, { id: '2', title: 'xalpha' }] }); assert.equal(rankFlyResults(index, 'alp')[0].id, '1') })
test('fly index supports Chinese substring', () => { const index = buildFlyIndex({ projects: [{ id: 'p', label: '拓扑项目' }] }); assert.equal(rankFlyResults(index, '拓扑')[0].id, 'p') })
test('fly index caps each group and total', () => { const panes = Array.from({ length: 80 }, (_, i) => ({ id: String(i), title: 'agent ' + i })); const result = rankFlyResults(buildFlyIndex({ panes }), 'agent'); assert.equal(result.length, 10) })
test('fly index supports subsequence ranking', () => { const index = buildFlyIndex({ panes: [{ id: 'p', title: 'alpha-beta' }] }); assert.equal(rankFlyResults(index, 'apb')[0].id, 'p') })
