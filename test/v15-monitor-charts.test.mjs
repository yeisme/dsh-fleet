import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

describe('V15 Monitor De-Nesting, Plain Copy & V25 ECharts Removal', () => {
  const monitorSrc = fs.readFileSync(new URL('../src/fleet/monitor-view.jsx', import.meta.url), 'utf8')
  const monitorCss = fs.readFileSync(new URL('../src/ui/styles/10-monitor.css', import.meta.url), 'utf8')

  it('removes chart-options.js, echarts-suite.jsx, and charts.jsx in V25 Phase 3B', () => {
    assert.equal(fs.existsSync(new URL('../src/fleet/chart-options.js', import.meta.url)), false)
    assert.equal(fs.existsSync(new URL('../src/fleet/echarts-suite.jsx', import.meta.url)), false)
    assert.equal(fs.existsSync(new URL('../src/fleet/charts.jsx', import.meta.url)), false)
  })

  it('uses plain engineering copy and removes indigo/violet IconTile tones', () => {
    for (const expected of ['监控概览', '活跃项目', '会话状态', '多机健康与节点负载']) {
      assert.ok(monitorSrc.includes(expected), `monitor-view.jsx must use plain copy: ${expected}`)
    }

    for (const banned of [
      '舰队监控指挥舱',
      '活跃项目态势矩阵',
      '任务生命周期与审批流转漏斗',
      'Worktree 代码增删变动',
      '多级缓存命中与请求合并',
      '并发舱壁饱和度与熔断保护',
    ]) {
      assert.equal(monitorSrc.includes(banned), false, `monitor-view.jsx must not contain old slop copy: ${banned}`)
    }

    assert.equal(/tone=["'](?:indigo|violet)["']/.test(monitorSrc), false, 'monitor-view.jsx must not pass indigo/violet IconTile tones')
    assert.equal(/tone:\s*'(?:indigo|violet)'/.test(monitorSrc), false, 'monitor-view.jsx must not use indigo/violet tone configs')
  })

  it('flattens ProjectHealthMatrix, RuntimeDiagnosticsStrip, and stays within CSS budget', () => {
    assert.ok(Buffer.byteLength(monitorCss) <= 6200, `10-monitor.css (${Buffer.byteLength(monitorCss)} B) must stay <= 6,200 B`)
    assert.equal(monitorCss.includes('backdrop-filter'), false)
    assert.equal(monitorCss.includes('--dsw-'), false)
    assert.match(monitorCss, /\[data-monitor-perspective=overview\]\s+\.dsh-fleet-telemetry-strip\{display:none\}/)
    assert.match(monitorCss, /\.dsh-fleet-proj-tile/)
    assert.match(monitorCss, /\.dsh-fl-diag-s/)
    assert.match(monitorCss, /\.dsh-fleet-proj-bar\{height:2px\}/)
    assert.match(monitorCss, /\.dsh-fleet-proj-kind-chip\{[^}]*border:0/)
  })
})
