import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../src/fleet/topology-view.jsx', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../src/ui/styles/11-topology.css', import.meta.url), 'utf8')

test('topology graph avoids clock-driven structural memo rebuilds', () => {
  const graphMemo = source.match(/const graph = useMemo\(\(\) =>[\s\S]*?\n  }, \[([^\]]+)\]\)/)
  assert.ok(graphMemo)
  assert.doesNotMatch(graphMemo[1], /\bnow\b/)
})

test('topology cards are memoized and viewport transforms use the GPU path', () => {
  assert.match(source, /const AgentTopologyCard = memo\(/)
  assert.match(source, /requestAnimationFrame/)
  assert.match(source, /translate3d\(/)
  assert.match(source, /addEventListener\('wheel', handleViewportWheel, \{ passive: false \}/)
})

test('large topologies expose the active-focus toggle', () => {
  assert.match(source, /agentPaneCount > 24/)
  assert.match(source, /聚焦活跃/)
  assert.match(source, /全部节点/)
})

test('topology CSS stays within the V11 budget and avoids blur tokens', () => {
  assert.ok(Buffer.byteLength(css, 'utf8') <= 3200)
  assert.doesNotMatch(css, /--dsw-/)
  assert.doesNotMatch(css, /backdrop-filter/)
})
