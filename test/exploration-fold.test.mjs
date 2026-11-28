import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyToolStep } from '../src/features/workbench/trace/tool-kinds.js'
import { flatten, fold } from '../src/features/workbench/trace/fold-trace.js'
const step = (tool, extra = {}) => ({ tool, path: 'src/demo.js', ...extra })
test('classifies read tools', () => { for (const tool of ['read','cat','view']) assert.equal(classifyToolStep(step(tool)), 'read') })
test('classifies search tools', () => { for (const tool of ['grep','rg','glob','find']) assert.equal(classifyToolStep(step(tool)), 'search') })
test('classifies list and fetch tools', () => { assert.equal(classifyToolStep(step('ls')), 'list'); assert.equal(classifyToolStep(step('fetch')), 'fetch') })
test('read-only bash whitelist', () => { assert.equal(classifyToolStep({ tool: 'bash', command: 'git status' }), 'read'); assert.equal(classifyToolStep({ tool: 'bash', command: 'sed -n 1,2p file.js' }), 'read') })
test('bash writes and redirects never fold', () => { for (const command of ['echo hi > file','cat file | tee out','rm file','printf x >> out','echo $(pwd)']) assert.equal(classifyToolStep({ tool: 'bash', command }), null) })
test('errors approvals and prose never fold', () => { assert.equal(classifyToolStep({ tool: 'read', error: 'failed' }), null); assert.equal(classifyToolStep({ tool: 'read', approval: true }), null); assert.equal(classifyToolStep({ role: 'assistant', text: 'hello' }), null) })
test('runs shorter than minRun remain visible', () => { const blocks = [step('read'), step('ls'), { type: 'text', text: 'stop' }]; assert.equal(fold(blocks).length, 3) })
test('consecutive exploratory run folds', () => { const blocks = [step('read'), step('ls'), step('grep'), { type: 'text' }]; const out = fold(blocks); assert.equal(out[0].type, 'exploration-capsule'); assert.equal(out[0].steps.length, 3) })
test('flatten preserves every block', () => { const blocks = Array.from({ length: 30 }, (_, i) => i % 5 === 0 ? { type: 'text', id: `t${i}` } : step(i % 2 ? 'read' : 'grep', { id: `s${i}` })); assert.deepEqual(flatten(fold(blocks)), blocks) })
test('200-step fixture reduces top-level nodes', () => { const blocks = Array.from({ length: 200 }, (_, i) => i % 12 === 0 ? { type: 'text', id: `t${i}` } : step('read', { id: `s${i}` })); assert.ok(fold(blocks).length <= 40) })
