import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { MonitorScope, createMonitorScope, scopeForProject, scopeForHost, clearScope, coverageBadge, costDisplay } from '../src/features/monitor/scope.js'
import { PlanetsFixture } from '../src/sdk/fixtures/planets.js'
import { TelemetryFixture } from '../src/sdk/fixtures/telemetry.js'
const projects = [{ id: 'p1', name: 'One', hosts: [{ hostKey: 'local' }], coverage: { covered: 2, total: 4, source: 'client' }, cost: { kind: 'ledger', amount: 1.2 } }, { id: 'p2', name: 'Two', hosts: [{ hostKey: 'remote' }], coverage: { covered: 1, total: 3, source: 'server' } }]
const telemetry = { projects: { p1: { throughput: [1] } }, hosts: { local: { tools: [2] } } }
test('project scope slices telemetry', () => { const result = scopeForProject(createMonitorScope({ projects, telemetry }), 'p1'); assert.equal(result.project.name, 'One'); assert.deepEqual(result.telemetry, telemetry.projects.p1) })
test('host scope slices projects and telemetry', () => { const result = scopeForHost(createMonitorScope({ projects, telemetry }), 'local'); assert.equal(result.projects.length, 1); assert.deepEqual(result.telemetry, telemetry.hosts.local) })
test('clear scope removes selection', () => assert.equal(clearScope(scopeForProject(createMonitorScope({ projects }), 'p1')).selection, null))
test('MonitorScope supports project and host updates', () => { const scope = new MonitorScope({ projects, telemetry }); let count = 0; const off = scope.subscribe(() => { count += 1 }); scope.selectProject('p1'); assert.deepEqual(scope.chartData(), telemetry.projects.p1); scope.selectHost('local'); assert.deepEqual(scope.chartData(), telemetry.hosts.local); scope.clear(); off(); scope.selectProject('p2'); assert.equal(count, 3) })
test('ledger cost is labeled honestly', () => assert.deepEqual(costDisplay({ cost: { kind: 'ledger', amount: 4.5 } }), { kind: 'ledger', label: '账本 $4.50', amount: 4.5 }))
test('estimate cost is labeled honestly', () => assert.deepEqual(costDisplay({ estCostUsd: 2 }), { kind: 'estimate', label: '估算 $2.00', amount: 2 }))
test('unknown cost is labeled as unconfigured', () => assert.deepEqual(costDisplay({}), { kind: 'null', label: '未配置价目表', amount: null }))
test('client coverage badge is explicit', () => assert.equal(coverageBadge({ covered: 2, total: 4, source: 'client' }).label, '覆盖 2/4 · L-A'))
test('server coverage badge is explicit', () => assert.equal(coverageBadge({ covered: 1, total: 3, source: 'server' }).label, '覆盖 1/3 · L-B'))
test('unknown coverage stays unknown', () => assert.equal(coverageBadge({}, 5).label, '覆盖 —/5 · 未知来源'))
test('fixtures expose coverage contracts', () => { assert.ok(PlanetsFixture.coverage); assert.ok(TelemetryFixture.coverage) })
test('owned monitor source has no bare fetch or route literal', () => { const paths = ['src/features/monitor', 'src/ui/planetary-scene', 'src/fleet/echarts-suite.jsx', 'src/fleet/chart-options.js']; const files = paths.flatMap((path) => fs.existsSync(path) && fs.statSync(path).isDirectory() ? fs.readdirSync(path).map((name) => path + '/' + name) : [path]).filter((path) => fs.existsSync(path)); const source = files.map((path) => fs.readFileSync(path, 'utf8')).join('\n'); assert.equal(/(?<!\.)\bfetch\s*\(/.test(source), false); assert.equal(source.includes('/plugin/fleet/'), false) })
