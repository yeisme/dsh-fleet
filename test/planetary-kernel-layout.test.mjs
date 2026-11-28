import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutGalaxy, layoutProjects, layoutHostSectors } from '../src/ui/planetary-scene/layout.js'
import { projectActivityScore, projectRadius, satelliteRadius, toneForProject, normalizeCoverage, costState } from '../src/ui/planetary-scene/metrics.js'
import { generateSurfaceLuma, hashSeed, LIGHTING_RECIPES } from '../src/ui/planetary-scene/textures.js'
import { createCamera, critSpring, cameraPreset } from '../src/ui/planetary-scene/camera.js'
import { projectPoint, projectLayout } from '../src/ui/planetary-scene/projection.js'
import { pickPoint, pickRect } from '../src/ui/planetary-scene/pick.js'
import { resolveLabels } from '../src/ui/planetary-scene/labels.js'

const projects = [
  { id: 'alpha', name: 'Alpha', statusSummary: { working: 2 }, tokens: 1000000, changedFiles: 3, tone: 'working', hosts: [{ hostKey: 'local' }] },
  { id: 'beta', name: 'Beta', statusSummary: { blocked: 1 }, tokens: 1000, changedFiles: 1, tone: 'blocked', hosts: [{ hostKey: 'remote' }] },
  { id: 'gamma', name: 'Gamma', statusSummary: {}, tokens: 0, changedFiles: 0, tone: 'dormant', hosts: [{ hostKey: 'local' }] },
]

test('activity score is finite', () => assert.equal(Number.isFinite(projectActivityScore(projects[0])), true))
test('active radius exceeds dormant radius', () => assert.ok(projectRadius(projects[0], projects) > projectRadius(projects[2], projects)))
test('satellite radius is bounded', () => assert.ok(satelliteRadius(1) >= 0.12 && satelliteRadius(99) <= 0.26))
test('tone derives blocked status', () => assert.equal(toneForProject({ statusSummary: { blocked: 1 } }), 'blocked'))
test('tone prioritizes conflict', () => assert.equal(toneForProject({ conflictCount: 1 }), 'conflict'))
test('galaxy layout is deterministic', () => assert.deepEqual(layoutGalaxy(projects), layoutGalaxy(projects)))
test('galaxy layout retains every project', () => assert.equal(layoutGalaxy(projects).items.length, projects.length))
test('galaxy layout coordinates are finite', () => assert.ok(layoutGalaxy(projects).items.every((item) => Number.isFinite(item.x) && Number.isFinite(item.z))))
test('galaxy layout separates project radii', () => { const items = layoutGalaxy(projects).items; for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) assert.ok(Math.hypot(items[i].x - items[j].x, items[i].z - items[j].z) >= items[i].radius + items[j].radius + 0.59) })
test('sector layout groups hosts', () => assert.ok(layoutHostSectors(projects).items.some((item) => item.hostKey === 'remote')))
test('layout mode selects sector', () => assert.equal(layoutProjects(projects, 'sector').mode, 'sector'))
test('coverage preserves partial state', () => assert.deepEqual(normalizeCoverage({ covered: 2, total: 3, source: 'server' }), { covered: 2, total: 3, source: 'server' }))
test('coverage preserves unknown covered count', () => assert.deepEqual(normalizeCoverage({}, 4), { covered: null, total: 4, source: 'unknown' }))
test('cost state preserves null', () => assert.equal(costState({}).kind, 'null'))
test('texture length follows dimensions', () => assert.equal(generateSurfaceLuma({ seed: 'alpha', width: 8, height: 4 }).length, 8 * 4 * 4))
test('texture seed is stable', () => assert.equal(hashSeed('alpha'), hashSeed('alpha')))
test('texture pixels are opaque', () => assert.equal(generateSurfaceLuma({ seed: 'alpha', width: 2, height: 2 })[3], 255))
test('porcelain uses neutral tone mapping', () => assert.equal(LIGHTING_RECIPES.porcelain.toneMapping, 'NeutralToneMapping'))
test('quartz uses additive atmosphere', () => assert.equal(LIGHTING_RECIPES.quartz.atmosphereBlend, 'additive'))
test('camera spring moves toward target', () => { const spring = critSpring(0, 0, 10, 6, 0.1); assert.ok(spring.value > 0 && spring.value < 10) })
test('origin projects into viewport', () => { const point = projectPoint({ x: 0, y: 0, z: 0 }, createCamera(), 640, 360); assert.ok(point && point.sx > 0 && point.sy > 0) })
test('projected layout has visible items', () => assert.ok(projectLayout(layoutGalaxy(projects), createCamera(), 640, 360).length > 0))
test('point picking returns nearest project', () => { const projected = projectLayout(layoutGalaxy(projects), createCamera(), 640, 360); assert.equal(pickPoint(projected[0].screen.sx, projected[0].screen.sy, projected, 40).id, projected[0].id) })
test('rectangle picking returns all viewport projects', () => { const projected = projectLayout(layoutGalaxy(projects), createCamera(), 640, 360); assert.deepEqual(pickRect({ x: 0, y: 0, right: 640, bottom: 360 }, projected).sort(), projected.map((item) => item.id).sort()) })
test('labels resolve at least selected item', () => { const projected = projectLayout(layoutGalaxy(projects), createCamera(), 640, 360); assert.ok(resolveLabels(projected, { selectedId: projected[0].id }).length >= 1) })
test('topology camera preset is top-down', () => assert.equal(cameraPreset(createCamera(), 'topology').targetPhi, 0.18))
