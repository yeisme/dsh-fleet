import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveActionPlan, highlightParts, matchesRosterQuery, parseRosterQuery, shouldVirtualizeRows, virtualRows, VIRTUALIZER_SEED } from '../src/features/workbench/roster/model.js'
import { SESSION_QUERY_PAGE_SIZE, SESSION_SEARCH_DEBOUNCE_MS } from '../src/sdk/domains/sessions.js'

test('parses free text and agent/project/host/since filters', () => {
  assert.deepEqual(parseRosterQuery('修复 agent:claude project:fleet host:air since:7d'), { raw: '修复 agent:claude project:fleet host:air since:7d', keyword: '修复', agent: 'claude', project: 'fleet', host: 'air', since: { amount: 7, unit: 'd' } })
})
test('parses two-character CJK keyword without dropping it', () => assert.equal(parseRosterQuery('构建').keyword, '构建'))
test('matches structured archive fields', () => assert.equal(matchesRosterQuery({ title: '修复', agent: 'claude', project: 'fleet', host: 'air' }, parseRosterQuery('修复 agent:claude project:fleet host:air')), true))
test('rejects a different agent filter', () => assert.equal(matchesRosterQuery({ title: '修复', agent: 'pi' }, 'agent:claude'), false))
test('highlights matches as parts suitable for React elements', () => assert.deepEqual(highlightParts('xx构建yy', '构建'), [{ text: 'xx', match: false }, { text: '构建', match: true }, { text: 'yy', match: false }]))
test('highlighting keeps a CJK match split without an HTML string', () => assert.equal(highlightParts('检查构建脚本', '构建').find((part) => part.match).text, '构建'))
test('virtualization starts above 60 rows', () => { assert.equal(shouldVirtualizeRows(60), false); assert.equal(shouldVirtualizeRows(61), true) })
test('virtualizer seed remains the approved package boundary', () => assert.equal(VIRTUALIZER_SEED, '@tanstack/react-virtual'))
test('virtualRows returns a bounded window for large rosters', () => assert.deepEqual(virtualRows(Array.from({ length: 61 }, (_, index) => index), { start: 4, limit: 3 }), { rows: [4, 5, 6], offset: 4, total: 61, virtualized: true }))
test('small rosters keep all rows', () => assert.equal(virtualRows([1, 2]).virtualized, false))
test('resume is disabled without resume_argv', () => assert.deepEqual(archiveActionPlan('resume', { id: 'a' }, { 'sessions.resume': true }), { enabled: false, reason: 'resume_argv-missing' }))
test('resume is disabled when the capability is unavailable', () => assert.deepEqual(archiveActionPlan('resume', { id: 'a', resume_argv: ['pi'] }, {}), { enabled: false, reason: 'sessions.resume-unavailable' }))
test('resume emits dryRun then confirm payloads', () => { const plan = archiveActionPlan('resume', { id: 'a', resume_argv: ['pi'] }, { 'sessions.resume': true }); assert.equal(plan.dryRun.dryRun, true); assert.equal(plan.confirm.confirm, true) })
test('fork is explicitly a summary-seeded new session', () => { const plan = archiveActionPlan('fork', { id: 'a', agent: 'agy', cwd: '/workspace/demo' }); assert.equal(plan.dryRun.seed, 'summary'); assert.equal(plan.confirm.confirm, true); assert.equal(plan.confirm.kind, 'agy') })
test('delete requires confirmation', () => assert.deepEqual(archiveActionPlan('delete', { id: 'a' }), { enabled: true, confirm: { sessionId: 'a', confirm: true } }))
test('sessions search constants preserve requested pagination and debounce', () => { assert.equal(SESSION_QUERY_PAGE_SIZE, 50); assert.equal(SESSION_SEARCH_DEBOUNCE_MS, 120) })
test('unknown archive actions fail closed', () => assert.deepEqual(archiveActionPlan('unknown', { id: 'a' }), { enabled: false, reason: 'unsupported-action' }))
test('query matching accepts a two-character CJK substring', () => assert.equal(matchesRosterQuery({ title: '构建脚本' }, '构建'), true))
