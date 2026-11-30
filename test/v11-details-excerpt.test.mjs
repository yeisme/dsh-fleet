import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanScreenExcerpt, extractScreenPreviewLines, isTuiChromeLine, sanitizeWorkBrief } from '../src/fleet/topology-helpers.js'

const chrome = 'pi-lens ●20E !29W ● bili_meta.py 9E ● bili_quiz.py 11E2W ! V4-DARK-SPEC.md 27W · ALERTS.md · ds… ● L74 Pyright:reportAttributeAccessIssue Cannot access attribute get for class… auto → coding | think:medium | total:92.48m | $0 | 260.6k/500k (52.1%) AC LSP Inactive'

test('V11 removes Pi, LSP and status-bar chrome from screen excerpts', () => {
  const raw = [chrome, '# Current progress', '', 'Implemented rendered output in src/fleet/node-detail-sheet.jsx.', '```js', 'const ready = true', '```', '\u001b[31merror\u001b[0m: retrying', 'auto → coding | think:medium | total:1.2m | $0 | 3k/10k AC LSP Inactive'].join('\n')
  assert.equal(isTuiChromeLine(chrome), true)
  const cleaned = cleanScreenExcerpt(raw, { maxLines: 18 })
  assert.equal(cleaned.some((line) => line.includes('pi-lens')), false)
  assert.equal(cleaned.some((line) => line.includes('Pyright:')), false)
  assert.equal(cleaned.some((line) => line.includes('AC LSP')), false)
  assert.equal(cleaned.some((line) => line.includes('Current progress')), true)
  assert.equal(cleaned.some((line) => line.includes('\u001b[31m')), true)
  const preview = extractScreenPreviewLines(raw, 4)
  assert.ok(preview.includes('const ready = true'))
  assert.ok(preview.includes('error: retrying'))
})

test('V11 keeps a work brief human-readable', () => {
  const text = '修复摘录 pi-lens ●20E · Pyright:reportAttributeAccessIssue · auto → coding | CommandLine: run WaitMsBeforeAsync: 50'
  const clean = sanitizeWorkBrief(text)
  assert.match(clean, /修复摘录/)
  assert.doesNotMatch(clean, /pi-lens|Pyright:|auto → coding|CommandLine|WaitMsBeforeAsync/)
})
