import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  mapXtermDataToHerdrPayload,
  normalizeAnsiForXterm,
  parseOscColor,
} from '../src/fleet/pane-helpers.js'

describe('V6 xterm.js ANSI normalization, OSC color parser & `+` key chord safety', () => {
  it('normalizes raw LF to CRLF without doubling CRLF and preserves ANSI escapes', () => {
    assert.equal(normalizeAnsiForXterm('line1\nline2\n'), 'line1\r\nline2\r\n')
    assert.equal(normalizeAnsiForXterm('line1\r\nline2\nline3\r\n'), 'line1\r\nline2\r\nline3\r\n')
    assert.equal(
      normalizeAnsiForXterm('\x1b[1;32mPASS\x1b[0m\nnext'),
      '\x1b[1;32mPASS\x1b[0m\r\nnext',
    )
    assert.equal(normalizeAnsiForXterm(''), '')
    assert.equal(normalizeAnsiForXterm(null), '')
  })

  it('parses X11 OSC colors cleanly (1:1 DSH terminal-theme.ts)', () => {
    assert.equal(parseOscColor('rgb:ffff/8080/0000'), '#ff8000')
    assert.equal(parseOscColor('rgb:f/0/f'), '#ff00ff')
    assert.equal(parseOscColor('#1a2b3c'), '#1a2b3c')
    assert.equal(parseOscColor('#abc'), '#a0b0c0')
    assert.equal(parseOscColor('rgb:ff/ffff/00'), undefined)
    assert.equal(parseOscColor('not-a-color'), undefined)
  })

  it('maps xterm onData sequences strictly to `+`-separated Herdr key chords (NEVER hyphenated)', () => {
    assert.deepEqual(mapXtermDataToHerdrPayload('\x03'), { type: 'keys', keys: ['ctrl+c'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x04'), { type: 'keys', keys: ['ctrl+d'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1a'), { type: 'keys', keys: ['ctrl+z'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[Z'), { type: 'keys', keys: ['shift+tab'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\t'), { type: 'keys', keys: ['tab'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\r'), { type: 'keys', keys: ['enter'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b'), { type: 'keys', keys: ['esc'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[A'), { type: 'keys', keys: ['up'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[5~'), { type: 'keys', keys: ['pageup'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[3~'), { type: 'keys', keys: ['delete'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('hello'), { type: 'text', text: 'hello' })

    // Drops xterm focus reports and protocol replies
    assert.equal(mapXtermDataToHerdrPayload('\x1b[I'), null)
    assert.equal(mapXtermDataToHerdrPayload('\x1b[O'), null)
    assert.equal(mapXtermDataToHerdrPayload('\x1b[<0;12;5M'), null)

    // Verify all control codes Ctrl+A..Ctrl+Z emit `+`-separated chords only
    for (let code = 1; code <= 26; code += 1) {
      const ch = String.fromCharCode(code)
      const res = mapXtermDataToHerdrPayload(ch)
      assert.ok(res && res.type === 'keys')
      for (const k of res.keys) {
        assert.doesNotMatch(k, /^(ctrl|shift|alt|meta)-/i)
      }
    }
  })
})
