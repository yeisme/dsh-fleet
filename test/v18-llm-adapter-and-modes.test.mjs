import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  FLEET_LLM_PROVIDERS,
  acpModeToDshPermission,
  acpModeToDshPlan,
  dshApprovalOutcomeToAcpDecision,
  dshPermissionToAcpMode,
  dshPlanToAcpMode,
  fleetProviderDisplayInfo,
  resolveDefaultModelForBinding,
  resolveFleetProviderRoute,
} from '../shared/contracts/mode-bridge.js'
import {
  FleetBridgeLlmAdapter,
  registerFleetBridgeLlmAdapter,
} from '../lib/bridge/fleet-llm-adapter.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function createEventCtx() {
  const listeners = new Map()
  const emitted = []
  return {
    emitted,
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => { listeners.get(name)?.delete(fn) }
    },
    emit(name, ...args) {
      emitted.push({ name, args })
      for (const fn of [...(listeners.get(name) ?? [])]) fn(...args)
    },
  }
}

function createSimpleSession(id, ctx) {
  const events = []
  const session = {
    id,
    get seq() { return events.length },
    snapshotEvents() { return [...events] },
    append(type, data, opts) {
      const ev = { type, seq: events.length, time: Date.now(), data, ...(opts?.surfaceOp ? { surfaceOp: opts.surfaceOp } : {}) }
      events.push(ev)
      ctx.emit('session/event', session, ev)
      return ev.seq
    },
  }
  return session
}

describe('V18 Mode Bridge Pure Contracts', () => {
  it('resolves provider routes and default models accurately across Claude, Codex, OpenCode, DSH ACP, custom ACP, and Herdr', () => {
    assert.deepEqual(FLEET_LLM_PROVIDERS, ['acp-claude', 'acp-codex', 'acp-opencode', 'acp-dsh', 'acp-custom', 'fleet-herdr'])
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', presetId: 'claude-acp' }), 'acp-claude')
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', presetId: 'codex-acp' }), 'acp-codex')
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', presetId: 'opencode-acp' }), 'acp-opencode')
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', command: '/usr/local/bin/dsh' }), 'acp-dsh')
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', presetId: 'cursor-acp', agentKind: 'cursor' }), 'acp-custom')
    assert.equal(resolveFleetProviderRoute({ runtime: 'herdr', agentKind: 'codex' }), 'fleet-herdr')

    assert.deepEqual(
      resolveDefaultModelForBinding({ runtime: 'herdr', agentKind: 'agy' }),
      { provider: 'fleet-herdr', model: 'herdr/agy' },
    )
    assert.deepEqual(
      resolveDefaultModelForBinding(
        { runtime: 'acp', agentKind: 'opencode' },
        { currentModelId: 'anthropic/claude-sonnet-4' },
      ),
      { provider: 'acp-opencode', model: 'anthropic/claude-sonnet-4' },
    )
    assert.equal(fleetProviderDisplayInfo('acp-claude').name, 'Claude Code (ACP)')
    assert.equal(fleetProviderDisplayInfo('acp-codex').name, 'Codex (ACP)')
    assert.equal(fleetProviderDisplayInfo('acp-opencode').name, 'OpenCode (ACP)')
  })

  it('maps DSH plan/mode <-> ACP modes cleanly for OpenCode, Claude, Codex, and DSH ACP', () => {
    const opencodeModes = [{ value: 'Build', label: 'Build' }, { value: 'Plan', label: 'Plan' }]
    assert.equal(dshPlanToAcpMode({ active: true, providerRoute: 'acp-opencode', availableModes: opencodeModes }), 'Plan')
    assert.equal(dshPlanToAcpMode({ active: false, providerRoute: 'acp-opencode', availableModes: opencodeModes }), 'Build')

    const claudeModes = ['default', 'acceptEdits', 'bypassPermissions', 'plan']
    assert.equal(dshPlanToAcpMode({ active: true, providerRoute: 'acp-claude', availableModes: claudeModes }), 'plan')
    assert.equal(dshPlanToAcpMode({ active: false, providerRoute: 'acp-claude', availableModes: claudeModes }), 'default')

    const codexModes = ['read-only', 'auto', 'full-access']
    assert.equal(dshPlanToAcpMode({ active: true, providerRoute: 'acp-codex', availableModes: codexModes }), 'read-only')
    assert.equal(dshPlanToAcpMode({ active: false, providerRoute: 'acp-codex', availableModes: codexModes }), 'auto')

    assert.deepEqual(acpModeToDshPlan({ modeId: 'Plan' }), { active: true })
    assert.deepEqual(acpModeToDshPlan({ modeId: 'Build' }), { active: false })
    assert.deepEqual(acpModeToDshPlan({ modeId: 'bypassPermissions' }), { active: false })
    assert.equal(acpModeToDshPlan({}), null)
  })

  it('maps DSH permission/preset <-> ACP modes and approval outcomes (failing closed on unavailable)', () => {
    const claudeModes = ['default', 'acceptEdits', 'bypassPermissions', 'plan']
    assert.equal(dshPermissionToAcpMode({ preset: 'danger-full-access', providerRoute: 'acp-claude', availableModes: claudeModes }), 'bypassPermissions')
    assert.equal(dshPermissionToAcpMode({ preset: 'auto', providerRoute: 'acp-claude', availableModes: claudeModes }), 'acceptEdits')
    assert.equal(dshPermissionToAcpMode({ preset: 'workspace-write', providerRoute: 'acp-claude', availableModes: claudeModes }), 'default')
    assert.equal(dshPermissionToAcpMode({ preset: 'read-only', providerRoute: 'acp-claude', availableModes: claudeModes }), 'plan')
    assert.equal(dshPermissionToAcpMode({ preset: 'custom', providerRoute: 'acp-claude', availableModes: claudeModes }), null)

    const codexModes = ['read-only', 'auto', 'full-access']
    assert.equal(dshPermissionToAcpMode({ preset: 'danger-full-access', providerRoute: 'acp-codex', availableModes: codexModes }), 'full-access')
    assert.equal(dshPermissionToAcpMode({ preset: 'auto', providerRoute: 'acp-codex', availableModes: codexModes }), 'auto')
    assert.equal(dshPermissionToAcpMode({ preset: 'read-only', providerRoute: 'acp-codex', availableModes: codexModes }), 'read-only')

    assert.deepEqual(acpModeToDshPermission({ modeId: 'bypassPermissions' }), { preset: 'danger-full-access', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'full-access' }), { preset: 'danger-full-access', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'acceptEdits', availablePresets: ['workspace-write', 'danger-full-access'] }), { preset: 'workspace-write', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'acceptEdits', availablePresets: ['workspace-write', 'auto'] }), { preset: 'auto', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'plan' }), { preset: null, planActive: true })

    assert.deepEqual(dshApprovalOutcomeToAcpDecision('allowed-once'), { decision: 'allow_once' })
    assert.deepEqual(dshApprovalOutcomeToAcpDecision('rejected'), { decision: 'reject_once' })
    assert.deepEqual(dshApprovalOutcomeToAcpDecision('cancelled'), { decision: 'cancelled' })
    assert.deepEqual(dshApprovalOutcomeToAcpDecision('unavailable'), { decision: 'reject_once' })
  })
})

describe('V18 FleetBridgeLlmAdapter', () => {
  it('registers defensively without ctx.llm, skips already-registered routes, keeps catalog concise (zero 86-model clutter), and resolves any model with text+image modalities', async () => {
    // 1. Safe no-op when ctx.llm is absent
    const noopReg = registerFleetBridgeLlmAdapter(null)
    assert.deepEqual(noopReg.registeredProviders, [])
    noopReg.dispose()

    // 2. Partial registration skips pre-existing routes without throwing DUPLICATE_ADAPTER
    const ctx = createEventCtx()
    const registered = new Map([['acp-dsh', { id: 'acp-dsh', name: 'Existing DSH' }]])
    const mockLlm = {
      listProviders: () => [...registered.values()],
      registerAdapter(providers, adapter) {
        for (const p of providers) {
          if (registered.has(p)) throw new Error(`DUPLICATE_ADAPTER:${p}`)
        }
        for (const p of providers) registered.set(p, adapter.providerInfo(p))
        return () => {
          for (const p of providers) registered.delete(p)
        }
      },
    }

    const reg = registerFleetBridgeLlmAdapter(ctx, { llm: mockLlm })
    assert.deepEqual(reg.registeredProviders, ['acp-claude', 'acp-codex', 'acp-opencode', 'acp-custom', 'fleet-herdr'])
    const adapter = reg.adapter

    // 3. Feed 86 discovered OpenCode models -> global listModels stays concise (<= 6), emits llm/models-updated
    const eightySixModels = Array.from({ length: 86 }, (_, i) => ({
      id: `provider/model-${i + 1}`,
      name: `Model ${i + 1}`,
      contextWindow: 128000,
    }))
    const changed = adapter.noteDiscoveredModels('acp-opencode', eightySixModels, { activeModelId: 'provider/model-42' })
    assert.equal(changed, true)
    assert.equal(ctx.emitted.some((e) => e.name === 'llm/models-updated' && e.args[0] === 'acp-opencode'), true)

    const listed = await adapter.listModels('acp-opencode')
    assert.ok(listed.length >= 2 && listed.length <= 6, `expected concise catalog, got ${listed.length}`)
    assert.equal(listed[0].id, 'provider/model-42')
    assert.deepEqual(listed[0].inputModalities, ['text', 'image'])

    // 4. resolveModel resolves discovered, active, and arbitrary model IDs immediately with text+image modalities
    const resolvedDiscovered = await adapter.resolveModel('acp-opencode', 'provider/model-77')
    assert.equal(resolvedDiscovered.provider, 'acp-opencode')
    assert.equal(resolvedDiscovered.id, 'provider/model-77')
    assert.equal(resolvedDiscovered.name, 'Model 77')
    assert.deepEqual(resolvedDiscovered.inputModalities, ['text', 'image'])
    assert.equal(resolvedDiscovered.context.contextWindow, 128000)

    const resolvedArbitrary = await adapter.resolveModel('acp-claude', 'claude-sonnet-4-5')
    assert.equal(resolvedArbitrary.id, 'claude-sonnet-4-5')
    assert.deepEqual(resolvedArbitrary.inputModalities, ['text', 'image'])

    // 5. prepareCall resolves model and stream() throws descriptive error if called directly
    const prepared = await adapter.prepareCall('fleet-herdr', 'herdr/claude')
    assert.equal(prepared.model.id, 'herdr/claude')
    await assert.rejects(async () => {
      for await (const _chunk of prepared.stream({ provider: 'fleet-herdr', model: 'herdr/claude' })) {
        // should never yield
      }
    }, /FleetBridgedAgent/)

    reg.dispose()
    assert.deepEqual([...registered.keys()], ['acp-dsh'])
  })
})

describe('V18 Bidirectional Model, Plan & Permission Sync on FleetBridgedAgent', () => {
  it('syncs model.select, plan/mode, and permission/preset bidirectionally with ACP without echo loops', async () => {
    const ctx = createEventCtx()
    const session = createSimpleSession('fleet-acp-gemini-sync', ctx)
    const configCalls = []
    const acp = {
      async setSessionConfig(id, payload) {
        configCalls.push({ id, ...payload })
        return { ok: true }
      },
    }
    const llmAdapter = new FleetBridgeLlmAdapter({ ctx })
    const agent = new FleetBridgedAgent({
      ctx,
      session,
      binding: { sessionId: session.id, runtime: 'acp', paneId: 'gemini-sync', agentKind: 'gemini', running: true },
      acp,
      llmAdapter,
      runtimeMeta: {
        currentModelId: 'gemini-2.5-pro',
        currentModeId: 'default',
        availableModes: ['default', 'autoEdit', 'yolo', 'plan'],
      },
    })

    // 1. model.select writes model/selection + pushes acp.setSessionConfig({ modelId })
    agent.model.select({ provider: 'acp-gemini', model: 'gemini-2.5-flash' })
    await flushMicrotasks()
    assert.equal(agent.model.current().model, 'gemini-2.5-flash')
    assert.equal(session.snapshotEvents().some((e) => e.type === 'model/selection' && e.data.model === 'gemini-2.5-flash'), true)
    assert.deepEqual(configCalls.at(-1), { id: 'gemini-sync', modelId: 'gemini-2.5-flash' })

    // 2. DSH plan/mode -> ACP modeId='plan', then off -> 'default'
    session.append('plan/mode', { active: true })
    await flushMicrotasks()
    assert.deepEqual(configCalls.at(-1), { id: 'gemini-sync', modeId: 'plan' })

    session.append('plan/mode', { active: false })
    await flushMicrotasks()
    assert.deepEqual(configCalls.at(-1), { id: 'gemini-sync', modeId: 'default' })

    // 3. DSH permission/preset -> ACP modeId='yolo'
    session.append('permission/preset', { preset: 'danger-full-access' })
    await flushMicrotasks()
    assert.deepEqual(configCalls.at(-1), { id: 'gemini-sync', modeId: 'yolo' })

    // 4. Reverse ACP mode-update (modeId='plan') -> appends plan/mode { active: true } WITHOUT echoing back to setSessionConfig!
    const countBeforeReverse = configCalls.length
    await agent.handleAcpModeOrConfigUpdate({ modeId: 'plan', currentModelId: 'gemini-2.5-pro' })
    await flushMicrotasks()
    assert.equal(configCalls.length, countBeforeReverse, 'reverse ACP update must NOT echo back to acp.setSessionConfig')
    const lastPlan = [...session.snapshotEvents()].reverse().find((e) => e.type === 'plan/mode')
    assert.equal(lastPlan?.data?.active, true)
    assert.equal(agent.model.current().model, 'gemini-2.5-pro')

    agent.dispose()
  })

  it('syncs OpenCode Build/Plan modes bidirectionally with DSH plan/mode', async () => {
    const ctx = createEventCtx()
    const session = createSimpleSession('fleet-acp-oc-sync', ctx)
    const configCalls = []
    const acp = {
      async setSessionConfig(id, payload) {
        configCalls.push({ id, ...payload })
        return { ok: true }
      },
    }
    const agent = new FleetBridgedAgent({
      ctx,
      session,
      binding: { sessionId: session.id, runtime: 'acp', paneId: 'oc-sync', agentKind: 'opencode', running: true },
      acp,
      runtimeMeta: {
        currentModelId: 'anthropic/claude-sonnet-4',
        currentModeId: 'Build',
        availableModes: [{ value: 'Build', label: 'Build' }, { value: 'Plan', label: 'Plan' }],
      },
    })

    session.append('plan/mode', { active: true })
    await flushMicrotasks()
    assert.deepEqual(configCalls, [{ id: 'oc-sync', modeId: 'Plan' }])

    await agent.handleAcpModeOrConfigUpdate({ modeId: 'Build' })
    await flushMicrotasks()
    assert.equal(configCalls.length, 1, 'reverse OpenCode mode update must not echo back')
    const lastPlan = [...session.snapshotEvents()].reverse().find((e) => e.type === 'plan/mode')
    assert.equal(lastPlan?.data?.active, false)

    agent.dispose()
  })
})
