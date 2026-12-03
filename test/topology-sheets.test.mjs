import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const source = fs.readFileSync(new URL('../src/fleet/node-detail-sheet.jsx', import.meta.url), 'utf8')
test('node detail sheet has zero bare fetch calls', () => { assert.equal((source.match(/\bfetch\s*\(/g) || []).length, 0) })
test('topology uses plus-separated key chords', () => { const files = ['src/fleet/topology-view.jsx'].map((path) => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8')).join('\n'); assert.equal(/shift-select|cmd-f|shift-drag/.test(files), false) })
