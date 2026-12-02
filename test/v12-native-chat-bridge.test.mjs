import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { join } from 'node:path'
import { ROOT } from './helpers/bun-build.mjs'

const source = async (path) => readFile(join(ROOT, path), 'utf8')

describe('V12 native Chat bridge', () => {
  it('keeps synchronous binding lookup and filter state safe without a host document', async () => {
    const bridge = await import('../src/bridge/fleet-bridge-store.js')
    assert.equal(bridge.getBindingForSession('missing-session'), null)
    assert.deepEqual(bridge.setBridgeFilterState({ engineFilter: 'herdr', activeOnly: true, hideShells: true }), {
      engineFilter: 'herdr', activeOnly: true, hideShells: true, statusFilter: 'all', tagFilter: [], syncAcp: true, syncHerdr: true,
    })
    assert.equal(bridge.getBindingForSession('missing-session'), null)
    assert.doesNotThrow(() => bridge.setBridgeFilterState({ engineFilter: 'invalid' }))
    assert.equal(bridge.setBridgeFilterState({ engineFilter: 'all', activeOnly: false, hideShells: false }).engineFilter, 'all')
  })

  it('contains the required native workspace and conversation registrations', async () => {
    const main = await source('src/main.js')
    for (const slot of [
      'sidebar.session.row.leading',
      'sidebar.session.row.trailing',
      'sidebar.workspaces.session.menu.item',
      'conversation.view',
      'conversation.input.dock',
      'conversation.input.model.options',
    ]) assert.match(main, new RegExp(slot.replaceAll('.', '\\.'), 'u'))
    // V18 unified native chat: zero conversation.composer takeover, zero duplicate Herdr / ACP tab
    assert.doesNotMatch(main, /'conversation\.composer'/u)
    assert.doesNotMatch(main, /id:\s*['"]fleet-bridge-composer['"]|id:\s*['"]fleet-session['"]|Herdr \/ ACP/u)
    assert.match(main, /id:\s*'fleet-bridge-dock'/u)
    assert.match(main, /id:\s*'fleet-terminal'/u)
  })

  it('uses lightweight FleetBridgeInputDock and FleetHerdrTerminalView with InteractiveTui', async () => {
    const bridge = await source('src/bridge/native-chat-bridge.jsx')
    assert.match(bridge, /export function FleetBridgeInputDock/u)
    assert.match(bridge, /export function FleetHerdrTerminalView/u)
    assert.match(bridge, /InteractiveTui/u)
    assert.doesNotMatch(bridge, /FleetNativeComposer|useBridgeData/u)
  })

  it('keeps bridge additions inside the transport and visual hard rules', async () => {
    const paths = [
      'src/bridge/fleet-bridge-store.js',
      'src/bridge/sidebar-workspace-slots.jsx',
      'src/bridge/native-chat-bridge.jsx',
      'src/main.js',
    ]
    for (const path of paths) {
      const text = await source(path)
      assert.doesNotMatch(text, /fetch\s*\(/u, path)
      assert.doesNotMatch(text, /EventSource/u, path)
      assert.doesNotMatch(text, /\/plugin\/fleet\//u, path)
      assert.doesNotMatch(text, /<select\b/u, path)
      assert.doesNotMatch(text, /backdropFilter/u, path)
    }
    const [sidebar, nativeBridge] = await Promise.all([source(paths[1]), source(paths[2])])
    assert.doesNotMatch(sidebar + nativeBridge, /[😀-🙏🌀-🫿]/u)
  })
})
