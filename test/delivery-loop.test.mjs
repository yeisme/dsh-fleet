import test from 'node:test'
import assert from 'node:assert/strict'
import { DELIVERY_STAGES, canCleanup, canDraftPr, canPreflight, cleanupChecks, requireConfirm, sanitizeRemote, stashKey } from '../src/features/workbench/delivery/delivery-loop.js'
test('delivery exposes all stages', () => { assert.equal(DELIVERY_STAGES.length, 9); for (const stage of ['changes','stashed','staged','committed','preflight','pushed','draft-pr','ci','cleanup']) assert.ok(DELIVERY_STAGES.includes(stage)) })
test('confirm is strictly true', () => { assert.equal(requireConfirm({ confirm: true }), true); for (const value of [false, 1, 'true', undefined]) assert.equal(requireConfirm({ confirm: value }), false) })
test('stash is SHA keyed', () => { assert.equal(stashKey({ sha: 'abc123', index: 1 }), 'abc123') })
test('preflight capability gates', () => { assert.equal(canPreflight({ git: { mergeTree: true } }), true); assert.equal(canPreflight({ git: { mergeTree: false } }), false) })
test('PR capability gates fallback', () => { assert.equal(canDraftPr({ pr: { gh: true } }), true); assert.equal(canDraftPr({ pr: { gh: false } }), false) })
test('cleanup requires four server checks', () => { const checks = { linkedWorktree: true, cleanTree: true, noLivePanes: true, mergedOrPushed: true }; assert.equal(canCleanup(checks), true); assert.equal(canCleanup({ ...checks, cleanTree: false }), false); assert.deepEqual(cleanupChecks(checks), checks) })
test('remote summary is sanitized', () => { assert.equal(sanitizeRemote('https://user@example.invalid/repo.git?token=x'), 'https://***@example.invalid/repo.git') })
test('delivery code contains no unsafe flags', async () => { const fs = await import('node:fs/promises'); const paths = ['src/features/workbench/delivery']; const text = await fs.readFile(`${paths[0]}/delivery-loop.js`, 'utf8'); for (const flag of [['--','no-verify'].join(''), ['--','amend'].join(''), ['--','force'].join(''), [' branch ','-D'].join('')]) assert.equal(text.includes(flag), false) })
