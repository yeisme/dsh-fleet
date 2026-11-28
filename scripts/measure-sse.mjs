import fs from 'node:fs'

const fixture = JSON.parse(fs.readFileSync('fixtures/fleet.json', 'utf8'))
const state = fixture.scenarios.busy.state
const full = Buffer.byteLength(JSON.stringify(state))
const panes = Array.isArray(state.panes) ? state.panes : []
const selected = panes[0] || null
const delta = Buffer.byteLength(JSON.stringify({ pane: selected }))
console.log(JSON.stringify({ fixture: 'fixtures/fleet.json', scenario: 'busy', paneCount: panes.length, fullStateBytes: full, singlePaneDeltaBytes: delta, reductionPercent: Number(((1 - delta / full) * 100).toFixed(2)) }, null, 2))
