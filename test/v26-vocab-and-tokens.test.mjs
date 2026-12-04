import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function walkFiles(dir, exts) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, exts))
    else if (exts.test(entry.name)) out.push(full)
  }
  return out
}

describe('V26 Phase 4 — Unified Vocabulary, Markdown, Parity & Visual Tokens', () => {
  it('zero undefined --dsh-fleet-* CSS variables anywhere in src/', () => {
    const files = walkFiles(path.join(ROOT, 'src'), /\.(js|jsx|css)$/)
    const hits = []
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8')
      if (/var\(--dsh-fleet-/.test(content)) hits.push(path.relative(ROOT, file))
    }
    assert.deepEqual(hits, [], `undefined --dsh-fleet-* references found in: ${hits.join(', ')}`)
  })

  it('zero English status abbreviations (PTY live / fixture / connecting / exited) in InteractiveTui modeLabel', () => {
    const tui = read('src/fleet/interactive-tui.jsx')
    const start = tui.indexOf('const modeLabel =')
    const end = tui.indexOf('const isStandaloneKeys =', start)
    assert.ok(start > 0 && end > start, 'modeLabel block must exist')
    const block = tui.slice(start, end)
    for (const forbidden of [/\?\s*'PTY live'/, /:\s*'PTY live'/, /\?\s*'Agent PTY'/, /\?\s*'connecting'/, /:\s*'connecting'/, /\?\s*'exited'/, /:\s*'exited'/, /\?\s*'fixture'/, /:\s*'fixture'/, /:\s*'disconnected'/, /\?\s*'live'/, /\?\s*'reconnecting'/]) {
      assert.equal(forbidden.test(block), false, `modeLabel must not return raw English status ${forbidden}`)
    }
    for (const expected of ["'终端实时'", "'实时'", "'轮询'", "'连接中'", "'已退出'"]) {
      assert.equal(block.includes(expected), true, `modeLabel should use unified Chinese status ${expected}`)
    }
  })

  it('Herdr-facing surfaces use 查看 / 在对话旁打开 instead of 打开原生对话', () => {
    for (const rel of [
      'src/fleet/pane-view.jsx',
      'src/fleet/node-detail-sheet.jsx',
      'src/fleet/monitor-view.jsx',
      'src/fleet/file-preview-pane.jsx',
      'src/fleet/structure-views.jsx',
      'src/features/teams/index.jsx',
      'src/features/teams/member-row.jsx',
    ]) {
      const content = read(rel)
      // Exclude JSDoc comments when checking rendered UI strings
      const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      assert.equal(stripped.includes('打开原生对话'), false, `${rel} must not render 打开原生对话 on Herdr UI`)
    }
  })

  it('SessionSurface wires native DshMarkdown + RichMarkdown into AgentTranscript and forwards compact to InteractiveTui', () => {
    const surface = read('src/fleet/session-surface.jsx')
    assert.match(surface, /DshMarkdown/)
    assert.match(surface, /RichMarkdown/)
    assert.match(surface, /renderMarkdown=/)
    assert.match(surface, /compact=\{hostMode === 'compact'\}/)

    const transcript = read('src/fleet/agent-transcript.jsx')
    assert.match(transcript, /whiteSpace:\s*typeof renderMarkdown === 'function' \? 'normal' : 'pre-wrap'/)
  })

  it('FleetPulse and AgentRoster use identical working + stalled counts and dynamic footer shortcut hints', () => {
    const pulse = read('src/features/live/fleet-pulse.jsx')
    const roster = read('src/features/live/agent-roster.jsx')
    assert.match(pulse, /summary\.working \+ summary\.stalled/)
    assert.match(roster, /counts\.working \+ counts\.stalled/)

    const fv = read('src/app/fleet-view-impl.jsx')
    const footerStart = fv.indexOf('<footer className="dsh-fleet-hintbar')
    const footerEnd = fv.indexOf('</footer>', footerStart)
    assert.ok(footerStart > 0 && footerEnd > footerStart)
    const footer = fv.slice(footerStart, footerEnd)
    assert.equal(footer.includes('⌘⇧A'), false, 'footer must not display stale conflicting ⌘⇧A')
    assert.equal(footer.includes('⌘⌥A'), false, 'footer must not display stale conflicting ⌘⌥A')
    assert.match(footer, /formatShortcutLabel\(shortcutKeys\)/)
  })
})
