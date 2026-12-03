import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// V26 Phase 0 purged ~25 KB of dead CSS (184,451 B -> 158,904 B). The cap is derived as
// ceil((purged total + 18,000) / 1000) * 1000: the ~18 KB of headroom is RESERVED for the V26 roster / viewport /
// watch-wall styles. Do not spend it on anything else, and raise the cap only with a reviewed reason.
// (The looser historical caps in the older vNN tests all stay satisfied by this one.)
const CSS_TOTAL_CAP = 177_000

test('modular CSS stays within budget', () => {
  const files = fs.readdirSync(new URL('../src/ui/styles/', import.meta.url)).filter((file) => file.endsWith('.css'))
  const bytes = files.reduce((sum, file) => sum + fs.statSync(new URL('../src/ui/styles/' + file, import.meta.url)).size, 0)
  assert.ok(bytes <= CSS_TOTAL_CAP, `CSS exceeds ${CSS_TOTAL_CAP} B (${bytes} B)`)
})
