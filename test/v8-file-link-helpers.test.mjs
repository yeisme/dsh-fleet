import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyAssetKind,
  collectSessionAssets,
  decideOpenStrategy,
  extractFileReferences,
  extractTerminalBufferLinks,
  parseFileRefString,
} from '../src/fleet/file-link-helpers.js'

function makeFakeBuffer(lines) {
  return {
    length: lines.length,
    getLine(idx) {
      const item = lines[idx]
      if (!item) return undefined
      return {
        isWrapped: Boolean(item.wrapped),
        translateToString: () => item.text,
      }
    },
  }
}

describe('V8 file-link-helpers (extraction, xterm wrapped links, routing, session assets)', () => {
  it('extracts code paths, stack traces, file:// URLs, images, HTML, and filters false positives', () => {
    const sample = [
      'Error at src/fleet/stage.jsx:532:12 and ./lib/http.js:10-20',
      'Python: File "scripts/check.py", line 88',
      'Artifact: file:///workspace/demo/.gemini/plan.md#L5-L12 and docs/shots/verify.png',
      'Ignore https://example.com/src/app.js, v1.2.3, 53.1s, 127.0.0.1',
    ].join('\n')

    const refs = extractFileReferences(sample)
    const paths = refs.map((r) => `${r.path}${r.line ? `:${r.line}` : ''}`)
    assert.ok(paths.includes('src/fleet/stage.jsx:532'))
    assert.ok(paths.includes('lib/http.js:10'))
    assert.ok(paths.includes('scripts/check.py:88'))
    assert.ok(paths.includes('/workspace/demo/.gemini/plan.md:5'))
    assert.ok(paths.includes('docs/shots/verify.png'))
    assert.equal(paths.some((p) => p.includes('example.com')), false)
    assert.equal(paths.some((p) => p.includes('1.2.3')), false)
    assert.equal(paths.some((p) => p.includes('53.1s')), false)

    assert.equal(classifyAssetKind('docs/mockup.html'), 'html')
    assert.equal(classifyAssetKind('docs/diagram.svg'), 'svg')
    assert.equal(classifyAssetKind('data/metrics.csv'), 'csv')
    assert.equal(parseFileRefString('example.com'), null)
  })

  it('maps wrapped terminal lines and CJK fullwidth characters to accurate 1-based xterm ranges', () => {
    const buf = makeFakeBuffer([
      { text: '修改了 src/fleet/file-preview-', wrapped: false },
      { text: 'pane.jsx:42 请查看', wrapped: true },
    ])
    const linksLine1 = extractTerminalBufferLinks(buf, 1)
    assert.equal(linksLine1.length, 1)
    assert.equal(linksLine1[0].ref.path, 'src/fleet/file-preview-pane.jsx')
    assert.equal(linksLine1[0].ref.line, 42)
    // "修改了 " = 3 CJK chars (6 cols) + 1 space (1 col) => starts at 1-based col 8 on row 1!
    assert.deepEqual(linksLine1[0].range.start, { x: 8, y: 1 })
    assert.equal(linksLine1[0].range.end.y, 2)
  })

  it('routes open strategy smartly by asset kind, git status, and click trigger', () => {
    assert.equal(decideOpenStrategy({ kind: 'markdown', gitStatus: null }, { source: 'chat-link' }).viewMode, 'markdown')
    assert.equal(decideOpenStrategy({ kind: 'html', gitStatus: 'M' }, { source: 'tui-link' }).viewMode, 'html')
    assert.equal(decideOpenStrategy({ kind: 'image' }, { source: 'chat-image' }).viewMode, 'image')
    assert.equal(decideOpenStrategy({ kind: 'csv' }, { source: 'chat-code' }).viewMode, 'structured')
    assert.equal(decideOpenStrategy({ kind: 'code', gitStatus: 'M' }, { source: 'diff-badge' }).viewMode, 'diff')
    assert.equal(decideOpenStrategy({ kind: 'code', gitStatus: 'M' }, { source: 'tool-edit' }).viewMode, 'diff')
    const lineJump = decideOpenStrategy({ kind: 'code', gitStatus: 'M' }, { source: 'tui-link', line: 42 })
    assert.equal(lineJump.viewMode, 'source')
    assert.deepEqual(lineJump.highlightLines, [42, 42])
    assert.equal(lineJump.showDiffToggle, true)
  })

  it('collects and prioritizes deduplicated session assets from frames, screen, and git', () => {
    const assets = collectSessionAssets({
      gitFiles: [{ path: 'src/fleet/stage.jsx', status: 'M', added: 14, deleted: 3 }],
      frames: [
        { kind: 'work', rows: [{ verb: 'Read', object: 'docs/plan.md' }, { verb: 'Edit', object: 'src/fleet/stage.jsx:42' }] },
        { kind: 'text', role: 'assistant', text: '截图见 docs/shots/preview.png' },
      ],
    })
    assert.equal(assets[0].path, 'src/fleet/stage.jsx')
    assert.equal(assets[0].category, 'modified')
    assert.equal(assets[0].added, 14)
    assert.ok(assets.some((a) => a.path === 'docs/shots/preview.png' && a.category === 'media'))
    assert.ok(assets.some((a) => a.path === 'docs/plan.md' && a.category === 'artifact'))
  })
})
