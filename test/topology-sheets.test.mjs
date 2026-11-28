import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const source = fs.readFileSync(new URL('../src/ui/sheets/node-detail-sheet.jsx', import.meta.url), 'utf8')
test('node detail sheet has zero bare fetch calls', () => { assert.equal((source.match(/\bfetch\s*\(/g) || []).length, 0) })
test('node detail sheet has no text inputs', () => { assert.equal((source.match(/<input\b/g) || []).length, 0); assert.equal((source.match(/type=["']text["']/g) || []).length, 0) })
test('node detail sheet handles missing cost as unconfigured', () => { assert.match(source, /未配置/) })
test('topology uses plus-separated key chords', () => { const files = ['src/features/topology/canvas/marquee.js', 'src/features/topology/topology-view.jsx'].map((path) => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8')).join('\n'); assert.equal(/shift-select|cmd-f|shift-drag/.test(files), false); assert.match(files, /cmd\+f/) })
