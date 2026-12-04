import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// V26 Phase 0 purged ~25 KB of dead CSS (184,451 B -> 158,904 B) and reserved the headroom for the V26 command desk.
// Reviewed raise (V26 Phase 2): the desk actually needed ~20.3 KB — viewport + approval card + takeover composer
// (12a-roster), roster + swimlanes + pulse + watch wall (12b-stage-trace) and the Nodes rework (13-connections).
// The cap stays BELOW the pre-V26 total (184,451 B): V26 ships strictly more UI in less CSS than V25 did.
// (The looser historical caps in the older vNN tests all stay satisfied by this one.)
// Reviewed raise (V26 Phase 3): + Agent 收件箱 pane and the needs-you header chip (~1.5 KB). Still below 184,451 B.
export const CSS_TOTAL_CAP = 184_000

test('modular CSS stays within budget', () => {
  const files = fs.readdirSync(new URL('../src/ui/styles/', import.meta.url)).filter((file) => file.endsWith('.css'))
  const bytes = files.reduce((sum, file) => sum + fs.statSync(new URL('../src/ui/styles/' + file, import.meta.url)).size, 0)
  assert.ok(bytes <= CSS_TOTAL_CAP, `CSS exceeds ${CSS_TOTAL_CAP} B (${bytes} B)`)
})
