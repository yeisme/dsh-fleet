import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const source = async (path) => readFile(new URL(path, root), 'utf8')

describe('V12 Ovis terminal surface', () => {
  it('removes the independent SSH UI and keeps the multi-tab shell surface', async () => {
    const tui = await source('src/fleet/interactive-tui.jsx')
    assert.doesNotMatch(tui, /SSH 远程|ssh-shell|ssh-herdr|selectedSshLabel/)
    assert.match(tui, /dsh-fleet-ovis-tabs/)
    assert.match(tui, /\+ 新 Shell/)
    assert.match(tui, /Shell \${index}/)
    assert.match(tui, /QUICK_KEY_BYTES/)
    assert.match(tui, /esc: '\\x1b'/)
    assert.match(tui, /'ctrl\+c': '\\x03'/)
    assert.match(tui, /'shift\+tab': '\\x1b\[Z'/)
  })

  it('uses opaque light and Quartz dark terminal palette colors', async () => {
    const xterm = await source('src/fleet/xterm-terminal.jsx')
    assert.match(xterm, /export function resolveTerminalPalette/)
    assert.match(xterm, /fallbackBg = isDarkHint \? '#0e1015' : '#ffffff'/)
    assert.match(xterm, /fallbackFg = isDarkHint \? '#eef1f6' : '#1d1d1f'/)
    assert.match(xterm, /fallbackBg = isDarkHint \? '#0e1015' : '#ffffff'/)
  })

  it('removes SSH terminal triggers from living fleet panels and pane view', async () => {
    for (const path of ['src/fleet/node-detail-sheet.jsx', 'src/fleet/pane-view.jsx', 'src/fleet/file-preview-pane.jsx']) {
      const text = await source(path)
      assert.doesNotMatch(text, /onOpenSsh|SSH 终端|ssh-shell|\/ssh/)
    }
  })
})
