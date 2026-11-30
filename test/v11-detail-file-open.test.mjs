import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { extractFileReferences } from '../src/fleet/file-link-helpers.js'
import { cleanScreenExcerpt } from '../src/fleet/topology-helpers.js'
import { stripAnsi } from '../src/fleet/ansi.js'

const detailRender = fs.readFileSync(new URL('../src/fleet/detail-render.jsx', import.meta.url), 'utf8')

test('V11 shared detail renderer exposes ranked quick-file collection and rich interactions', () => {
  assert.match(detailRender, /export function collectDetailQuickFiles/)
  assert.match(detailRender, /function isNoiseRefPath/)
  assert.match(detailRender, /extractFileReferences\(stripAnsi\(String\(action\?\.label/)
  assert.match(detailRender, /stripAnsi\(cleanScreenExcerpt\(String\(screenText/)
  assert.match(detailRender, /SOURCE_RANK = { git: 3, action: 2, mention: 1 }/)
  const refs = extractFileReferences('src/fleet/composer.jsx:42 and shared_db_test.go')
  assert.deepEqual(refs.map((ref) => [ref.path, ref.line]), [['src/fleet/composer.jsx', 42], ['shared_db_test.go', null]])
  const ansiCleaned = stripAnsi(cleanScreenExcerpt('\u001b[38;5;12mAGENTS.md and \u001b[12macp.js', { maxLines: 18 }).join('\n'))
  assert.deepEqual(extractFileReferences(ansiCleaned, { includeBare: true }).map((r) => r.path), ['AGENTS.md', 'acp.js'])
  const clean = cleanScreenExcerpt('pi-lens ●20E\nPyright:reportAttributeAccessIssue\nsource src/fleet/inspector.jsx:120\nAC LSP Inactive', { maxLines: 18 }).join('\n')
  assert.equal(clean, 'source src/fleet/inspector.jsx:120')
})

test('V11 detail file open callback is wired through both views and Fleet handoff', () => {
  for (const file of ['src/fleet/node-detail-sheet.jsx', 'src/fleet/inspector.jsx', 'src/fleet/topology-view.jsx', 'src/fleet/monitor-view.jsx', 'src/app/fleet-view-impl.jsx']) {
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.match(source, /onOpenFile/)
  }
  const fleet = fs.readFileSync(new URL('../src/app/fleet-view-impl.jsx', import.meta.url), 'utf8')
  assert.ok(fleet.includes("setRightPanelMode('preview')"))
  assert.ok(fleet.includes("setPageView('workspace')"))
  assert.ok(fleet.includes('setStageDiffFocusFile(target)'))
  const sheet = fs.readFileSync(new URL('../src/fleet/node-detail-sheet.jsx', import.meta.url), 'utf8')
  assert.ok(sheet.includes('onOpenDiff(pane.id, target)'))
  assert.match(detailRender, /mode === 'raw'[\s\S]*?'\\n'/)
})
