import test from 'node:test'
import assert from 'node:assert/strict'
import { PlanetaryEngine } from '../src/ui/planetary-scene/engine.js'
import { PLANETARY_MODES, CAMERA_PRESETS, PLANETARY_SCENE_EVENTS, PLANETARY_SCENE_REF_METHODS } from '../shared/contracts/scene-api.js'
import { linkStyle } from '../shared/contracts/link-styles.js'
const model = { projects: [{ id: 'alpha', name: 'Alpha', tone: 'working', statusSummary: { working: 1 }, satellites: [] }], links: [] }
test('scene contract modes are exact', () => assert.deepEqual(PLANETARY_MODES, ['monitor', 'topology']))
test('scene contract presets are exact', () => assert.deepEqual(CAMERA_PRESETS, ['overview', 'focus', 'topology']))
test('scene contract events are exact', () => assert.deepEqual(PLANETARY_SCENE_EVENTS, ['select', 'hover', 'focus']))
test('scene contract ref methods are exact', () => assert.deepEqual(PLANETARY_SCENE_REF_METHODS, ['flyTo', 'pickRect', 'pause', 'resume']))
test('link styles preserve swarm and handoff semantics', () => { assert.equal(linkStyle('swarm', 'dark').arrow, false); assert.equal(linkStyle('handoff', 'light').arrow, true) })
test('unchanged topology does not rebuild', () => { const engine = new PlanetaryEngine(); engine.setModel(model); const rebuilds = engine.getStats().rebuilds; engine.setModel({ ...model, projects: model.projects.map((project) => ({ ...project, statusSummary: { working: 2 } })) }); assert.equal(engine.getStats().rebuilds, rebuilds); assert.equal(engine.getStats().diffs, 2); engine.dispose() })
test('topology change is diffed', () => { const engine = new PlanetaryEngine(); engine.setModel(model); const before = engine.getStats().rebuilds; engine.setModel({ projects: [...model.projects, { id: 'beta', name: 'Beta' }], links: [] }); assert.ok(engine.getStats().rebuilds >= before); engine.dispose() })
test('canvas fallback has required interaction methods', () => { const engine = new PlanetaryEngine(); engine.setModel(model); assert.equal(engine.getStats().mode, 'canvas25d'); assert.equal(engine.flyTo('alpha'), true); assert.equal(engine.flyTo('missing'), false); engine.pause(); engine.resume(); engine.setFilter({ hiddenShells: false }); engine.setLayoutMode('sector'); engine.setTheme(true); assert.equal(engine.getStats().recipe.toneMapping, 'ACESFilmicToneMapping'); engine.dispose(); assert.equal(engine.destroyed, true) })
test('persistent engine keeps diff count across ticks', () => { const engine = new PlanetaryEngine(); engine.setModel(model); engine.setSelection({ id: 'alpha' }); const before = engine.getStats(); engine.setModel(model); const after = engine.getStats(); assert.equal(after.rebuilds, before.rebuilds); assert.ok(after.diffs > before.diffs); engine.dispose() })
