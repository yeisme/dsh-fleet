import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const monitor = fs.readFileSync(new URL('../src/fleet/monitor-view.jsx', import.meta.url), 'utf8')
const charts = fs.readFileSync(new URL('../src/fleet/charts.jsx', import.meta.url), 'utf8')
const echarts = fs.readFileSync(new URL('../src/fleet/echarts-suite.jsx', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../src/ui/styles/10-monitor.css', import.meta.url), 'utf8')

test('Monitor Command Deck keeps the compact telemetry and action surfaces', () => {
  for (const label of ['运行中', '待处理', 'Token 消耗', '主机在线']) assert.match(monitor, new RegExp(label))
  for (const token of ['TelemetryStrip', 'AttentionQueue', 'SessionStatusTable', 'dsh-fleet-monitor-scroll', 'dsh-fleet-monitor-grid-command', 'dsh-fleet-monitor-grid-analysis']) assert.match(monitor, new RegExp(token))
  for (const action of ['查看', '接管', '批准']) assert.match(monitor, new RegExp(action))
})

test('Monitor visual rules stay within the B-1 boundary', () => {
  assert.ok(Buffer.byteLength(css) <= 6200)
  assert.equal(css.includes('--dsw-'), false)
  assert.equal(css.includes('backdrop-filter'), false)
  assert.match(css, /height:48px/)
  assert.match(css, /font-variant-numeric:tabular-nums/)
  assert.match(charts, /SWIMLANE_DEFAULT_LIMIT = 15/)
  assert.match(charts, /setExpanded\(\(v\) => !v\)/)
})

test('ECharts heatmap keeps VisualMap registration', () => {
  assert.match(echarts, /components\.VisualMapComponent/)
  assert.match(echarts, /buildHeatmap24hOption/)
  assert.doesNotMatch(monitor, /three|Three\.js|WebGL/i)
})
