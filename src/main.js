/**
 * dsh-fleet — client entry. scripts/build.mjs bundles this file (plus the legacy prelude) into
 * ./client.js; the host loads that file, never this one.
 *
 * HARD RULES (adopted by the user 2026-11-27 from the S0 spike report; each has an automated guard):
 *  1. Build with JSX `development:false`. The dev runtime import is not among the host's require seed words,
 *     so it would crash at load (hard-rule-ignore).
 *     Guards: scripts/build.mjs assertBundleSane(), test/build.test.mjs, test/hard-rules.test.mjs.
 *  2. Never use the `state-done` color tokens (hard-rule-ignore). "Done" is `--dsw-alias-state-success-*`:
 *     in the user's Quartz dark theme the done token is #0A84FF, identical to "working".
 *     Guard: test/hard-rules.test.mjs.
 *  3. Key chords are plus-separated, e.g. `ctrl+c` (herdr socket-api docs). Never the hyphen form that
 *     herdr-orchestrator's interrupt used (hard-rule-ignore). Guard: test/hard-rules.test.mjs.
 *
 * Composition: `legacy.apply(ctx, config)` runs completely unwrapped so its errors surface to the host
 * exactly as before. Fleet Control Room registrations (Left Nav, Main Page, Composer Chips, Right Pane/Tab/Guide)
 * run inside an isolated try/catch + React ErrorBoundary so a Fleet error can never break legacy panes or render blank.
 */
import React, { useEffect, useState } from 'react'
import { FleetErrorBoundary } from './fleet/error-boundary.jsx'
import { FleetShell } from './app/fleet-shell.jsx'
import { FleetNavIcon } from './fleet/nav-icon.jsx'
import {
  FLEET_PANE_PREFIX,
  FleetPaneTitle,
  FleetPaneView,
  fleetPaneAddress,
  parseFleetPaneAddress,
  parseFleetPaneTab,
  releaseViewportLeaseForPane,
} from './fleet/pane-view.jsx'
import { FleetPluginBadge, FleetPluginConfig } from './fleet/plugin-config.jsx'
import { FLEET_INBOX_KIND, FleetInboxPane, FleetInboxTitle, FleetNeedsYouChip } from './fleet/inbox-pane.jsx'
import { pickFreeBinding } from './fleet/shortcuts.js'
import { IconBot } from './ui/primitives/icons.jsx'
import { resolveNativeSessionIdForPane } from './fleet/pane-helpers.js'
import { getSharedFleetStore } from './fleet/store-client.js'
import { createFleetApiClient } from './sdk/fleet-api-client.js'
import { AcpInlineAlert } from './bridge/acp-inline-alert.jsx'
import { AcpSessionHeaderBadge } from './bridge/acp-header-badge.jsx'
import { AcpHistoryPicker, openAcpHistoryPicker } from './bridge/acp-history-picker.jsx'
import { FleetModelEngineOptions } from './bridge/model-engine-options.jsx'
import { installModelDirectoryBridge } from './bridge/model-directory-bridge.js'
import { registerAcpSlashTrigger } from './bridge/acp-slash-trigger.js'
import { startAcpComposerBlocks } from './bridge/acp-composer-block.js'
import { FleetSidebarSessionLeading, FleetSidebarSessionMenuItem, FleetSidebarSessionTrailing, FleetViewOptionsIntegrator } from './bridge/sidebar-workspace-slots.jsx'
import {
  findBridgeSessionIdByPaneId,
  hideBridgedSession,
  hideBridgedWorkspace,
  isReadonlyBinding,
  listBridgeBindings,
  registerBridgeNativeDshStarter,
  registerBridgeNavigator,
  subscribeBridgeStore,
} from './bridge/fleet-bridge-store.js'

/* global createLegacyPlugin -- defined by the classic prelude that scripts/build.mjs inlines
   (src/legacy/threads-btw.classic.js + glue), not imported. */
const legacy = createLegacyPlugin()

export const inject = legacy.inject

const FLEET_PANEL_KEY = 'fleet'
const FLEET_VIEW_NAMES = new Set(['live', 'teams', 'nodes'])
const FLEET_VIEW_ALIASES = Object.freeze({
  monitor: 'live',
  topology: 'live',
  connections: 'nodes',
})
const FLEET_PANE_TAB_ID = '@local/dsh-threads/fleet-pane'
const FLEET_INBOX_TAB_ID = '@local/dsh-threads/fleet-inbox'
const LEGACY_HERDR_AGENT_STORAGE_KEY = 'dsh-fleet:herdr-agent-kind'

function normalizeFleetViewName(value) {
  const key = String(value ?? '').trim().toLowerCase()
  const mapped = FLEET_VIEW_ALIASES[key] ?? key
  return FLEET_VIEW_NAMES.has(mapped) ? mapped : null
}

function createSignalBus() {
  let seq = 0
  let payload = null
  const listeners = new Set()
  return {
    trigger(nextPayload = null) {
      seq += 1
      payload = nextPayload
      for (const listener of listeners) {
        try { listener({ seq, payload }) } catch { /* isolate */ }
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    current() {
      return { seq, payload }
    },
  }
}

function waitForAbort(signal) {
  if (!signal) return new Promise(() => {})
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', resolve, { once: true })
  })
}

function registerFleet(ctx) {
  try {
    globalThis.localStorage?.removeItem?.(LEGACY_HERDR_AGENT_STORAGE_KEY)
  } catch { /* localStorage is optional */ }

  const jumpBus = createSignalBus()
  const viewBus = createSignalBus()
  let pendingSelectedPaneId = null
  let pendingView = 'live'
  let openNativeSessionRef = null
  let layoutService = null
  let sidebarRightService = null
  let sessionsService = null
  let conversationService = null
  /** V26: the host-backed "new native session with a prefilled draft" starter (set by the bridge block below). */
  let nativeStarterRef = null
  /** V26: the host's context-menu service, also used for out-of-surface feedback (`notify`). */
  let contextMenusService = null
  /** V26: the attention shortcut actually bound on this device, shown in the Fleet page hint line. */
  let attentionShortcutKeys = []

  ctx.inject(['layout'], (scope) => {
    layoutService = scope.layout
    scope.effect(() => () => {
      if (layoutService === scope.layout) layoutService = null
    }, 'fleet: bind layout service')
  })

  ctx.inject(['sidebarRight'], (scope) => {
    sidebarRightService = scope.sidebarRight
    scope.effect(() => () => {
      if (sidebarRightService === scope.sidebarRight) sidebarRightService = null
    }, 'fleet: bind sidebarRight service')
  })

  ctx.inject(['sessions'], (scope) => {
    sessionsService = scope.sessions
    scope.effect(() => () => {
      if (sessionsService === scope.sessions) sessionsService = null
    }, 'fleet: bind sessions service')
  })

  ctx.inject(['conversation'], (scope) => {
    conversationService = scope.conversation
    scope.effect(() => () => {
      if (conversationService === scope.conversation) conversationService = null
    }, 'fleet: bind conversation service')
    // V26: a read-only ACP copy really is read-only — the host composer is locked with the reason, and the inline
    // bar above it offers 续聊 / Fork. Hosts without `conversation.blocks` keep the V25 behavior.
    try {
      const blocks = scope.conversation?.blocks
      if (typeof blocks?.set === 'function') {
        scope.effect(() => startAcpComposerBlocks({
          blocks,
          store: { subscribeBridgeStore, listBridgeBindings, isReadonlyBinding },
        }), 'fleet: read-only ACP composer blocks')
      }
    } catch (error) {
      console.warn('[dsh-fleet] optional composer blocks unavailable:', error)
    }
  })

  const safeProp = (obj, prop) => {
    try { return obj?.[prop] ?? null } catch { return null }
  }

  const openMainFleet = (scope, paneIdOrView = null) => {
    let paneId = null
    if (typeof paneIdOrView === 'string' && normalizeFleetViewName(paneIdOrView)) {
      const normalized = normalizeFleetViewName(paneIdOrView)
      pendingView = normalized
      viewBus.trigger(paneIdOrView === 'topology' ? 'topology' : normalized)
    } else if (paneIdOrView && typeof paneIdOrView === 'object') {
      if (typeof paneIdOrView.view === 'string' && normalizeFleetViewName(paneIdOrView.view)) {
        const normalized = normalizeFleetViewName(paneIdOrView.view)
        pendingView = normalized
        viewBus.trigger(paneIdOrView.view === 'topology' ? 'topology' : normalized)
      }
      if (paneIdOrView.paneId) paneId = paneIdOrView.paneId
    } else if (paneIdOrView) {
      paneId = paneIdOrView
    }
    if (paneId) pendingSelectedPaneId = paneId
    try {
      const layout = layoutService ?? safeProp(scope, 'layout')
      if (typeof layout?.selectPanel === 'function') {
        layout.selectPanel(FLEET_PANEL_KEY)
        return
      }
      const sidebar = safeProp(scope, 'sidebar')
      if (typeof sidebar?.selectPanel === 'function') {
        sidebar.selectPanel(FLEET_PANEL_KEY)
        return
      }
      const doc = globalThis.document
      const btn = doc?.querySelector?.('[data-panel-id="fleet"], button[aria-label="Agent 舰队"], button[title="Agent 舰队"]')
      if (btn && typeof btn.click === 'function') {
        btn.click()
        return
      }
    } catch { /* fall through */ }
    if (paneId) {
      try {
        const sr = sidebarRightService ?? safeProp(scope, 'sidebarRight')
        sr?.openResource?.(fleetPaneAddress(paneId), { revealIfOpened: true })
      } catch { /* ignore */ }
    }
  }

  const openRightPane = (scope, paneId, options = undefined) => {
    if (!paneId) return
    const addr = fleetPaneAddress(paneId, options)
    const sr = sidebarRightService ?? safeProp(scope, 'sidebarRight')
    if (typeof sr?.openResource !== 'function') return
    const layout = layoutService ?? safeProp(scope, 'layout')
    const tryOpen = () => {
      try { sr.openResource(addr, { revealIfOpened: true }) } catch { /* ignore */ }
    }
    try {
      // DSH host throws from `sidebarRight.openResource` while a global panel (like `fleet`)
      // covers the mounted session; if so, dismiss the panel to reveal the session + right pane.
      if (typeof layout?.getSelectedPanel === 'function' && layout.getSelectedPanel() === FLEET_PANEL_KEY) {
        layout.selectPanel?.(null)
        setTimeout(tryOpen, 80)
        return
      }
      sr.openResource(addr, { revealIfOpened: true })
    } catch {
      try {
        layout?.selectPanel?.(null)
        setTimeout(tryOpen, 80)
      } catch { /* ignore if sidebarRight unavailable */ }
    }
  }

  const openInboxPane = (scope) => {
    const sr = sidebarRightService ?? safeProp(scope, 'sidebarRight')
    if (typeof sr?.openTab !== 'function') return
    const layout = layoutService ?? safeProp(scope, 'layout')
    const tryOpen = () => {
      try { sr.openTab(FLEET_INBOX_KIND) } catch { /* no mounted session to host a right sidebar */ }
    }
    try {
      if (typeof layout?.getSelectedPanel === 'function' && layout.getSelectedPanel() === FLEET_PANEL_KEY) {
        layout.selectPanel?.(null)
        setTimeout(tryOpen, 80)
        return
      }
      sr.openTab(FLEET_INBOX_KIND)
    } catch {
      try {
        layout?.selectPanel?.(null)
        setTimeout(tryOpen, 80)
      } catch { /* ignore if sidebarRight unavailable */ }
    }
  }

  const openOfficialTerminal = (scope, pane = null) => {
    const sr = sidebarRightService ?? safeProp(scope, 'sidebarRight')
    if (!sr || (typeof sr.openTabIn !== 'function' && typeof sr.openTab !== 'function')) return
    const layout = layoutService ?? safeProp(scope, 'layout')
    const sessions = sessionsService ?? safeProp(scope, 'sessions')
    const resolveSessionId = () => {
      try {
        const direct = (typeof sessions?.getActiveId === 'function' ? sessions.getActiveId() : null)
          ?? safeProp(sessions, 'activeId')
          ?? safeProp(sessions, 'currentId')
          ?? (typeof sessions?.getCurrent === 'function' ? sessions.getCurrent()?.id : null)
          ?? safeProp(pane, 'sessionId')
          ?? null
        return typeof direct === 'string' && direct.length > 0 ? direct : null
      } catch {
        return null
      }
    }
    const invoke = () => {
      try {
        const sid = resolveSessionId()
        if (sid && typeof sr.openTabIn === 'function') {
          sr.openTabIn(sid, 'terminal')
          return
        }
        if (typeof sr.openTab === 'function') {
          sr.openTab('terminal')
        }
      } catch { /* defensively guarded so unavailable host terminal API never throws */ }
    }
    try {
      if (typeof layout?.getSelectedPanel === 'function' && layout.getSelectedPanel() === FLEET_PANEL_KEY) {
        layout.selectPanel?.(null)
        setTimeout(invoke, 80)
        return
      }
      invoke()
    } catch { /* ignore */ }
  }

  const openDshFile = (scope, absPath, { inSidebar = false } = {}) => {
    if (typeof absPath !== 'string' || !absPath.trim()) return
    const sr = sidebarRightService ?? safeProp(scope, 'sidebarRight')
    if (typeof sr?.openResource !== 'function') return
    const normalized = absPath.startsWith('/') ? absPath : `/${absPath}`
    const addr = `dsh-resource://file${encodeURI(normalized)}`
    const layout = layoutService ?? safeProp(scope, 'layout')
    const tryOpen = () => {
      try { sr.openResource(addr, { revealIfOpened: true }) } catch { /* ignore */ }
    }
    try {
      if (!inSidebar && typeof layout?.getSelectedPanel === 'function' && layout.getSelectedPanel() === FLEET_PANEL_KEY) {
        layout.selectPanel?.(null)
        setTimeout(tryOpen, 80)
        return
      }
      sr.openResource(addr, { revealIfOpened: true })
    } catch {
      try {
        layout?.selectPanel?.(null)
        setTimeout(tryOpen, 80)
      } catch { /* ignore */ }
    }
  }

  const handoffContinue = (scope) => async (pane, contextText) => {
    // V26: 带上下文开新对话 = a NEW ordinary DSH session in the main area with the context as its draft; the person
    // reads it and sends it. Zero-write for Herdr: nothing is created until they act.
    if (typeof nativeStarterRef === 'function') {
      try {
        if (nativeStarterRef(pane?.cwd || '', { prompt: contextText }) === true) return true
      } catch { /* fall back below */ }
    }
    try {
      const sessions = sessionsService ?? safeProp(scope, 'sessions')
      const conversation = conversationService ?? safeProp(scope, 'conversation')
      const sr = sidebarRightService ?? safeProp(scope, 'sidebarRight')
      const id = await sessions?.create?.({ cwd: pane.cwd })
      if (typeof id === 'string' && id.length > 0) {
        if (conversation?.input?.for && sessions?.using) {
          await sessions.using(id, { source: 'paneChat' }, (reference) => {
            conversation.input.for(reference.binding.ctx).setDraft(contextText)
          }).catch(() => {})
        }
        sr?.openResource?.(`dsh-resource://panechat/session/${id}`, { revealIfOpened: true })
        return
      }
    } catch { /* fall back to clipboard */ }
    try {
      await globalThis.navigator?.clipboard?.writeText(contextText)
    } catch { /* ignore */ }
  }

  /* 1. Left Navigation (`sidebar.panellist`) + Main Page (`main` key='fleet') */
  ctx.inject(['slots'], (scope) => {
    const openNativeChat = (paneOrSessionId) => {
      const sid = resolveNativeSessionIdForPane(paneOrSessionId, findBridgeSessionIdByPaneId)
      if (sid && typeof openNativeSessionRef === 'function') {
        void openNativeSessionRef(sid)
        return true
      }
      const fallbackPaneId = typeof paneOrSessionId === 'object'
        ? (paneOrSessionId?.paneId || paneOrSessionId?.id || '')
        : (typeof paneOrSessionId === 'string' ? paneOrSessionId : '')
      if (fallbackPaneId) {
        openRightPane(scope, fallbackPaneId)
      }
      return false
    }

    function FleetMainPanel() {
      const [jump, setJump] = useState(() => jumpBus.current())
      const [viewJump, setViewJump] = useState(() => viewBus.current())
      useEffect(() => jumpBus.subscribe(setJump), [])
      useEffect(() => viewBus.subscribe(setViewJump), [])
      const initialSelectedId = jump.payload || pendingSelectedPaneId
      const requestedView = viewJump.payload || pendingView || 'live'
      return React.createElement(
        FleetErrorBoundary,
        null,
        React.createElement(FleetShell, {
          initialMode: 'live',
          initialView: requestedView,
          requestedView,
          initialSelectedId,
          jumpSignal: jump.seq,
          shortcutKeys: attentionShortcutKeys,
          onOpenNativeChat: openNativeChat,
          onHandoffContinue: handoffContinue(scope),
          onPinToRightPane: (paneId) => openRightPane(scope, paneId),
          onOpenOfficialTerminal: (pane) => openOfficialTerminal(scope, pane),
          onOpenDshFile: (absPath) => openDshFile(scope, absPath, { inSidebar: false }),
        }),
      )
    }

    scope.effect(() => scope.slots.inject('main', () => scope.slots.register({
      name: 'main',
      key: FLEET_PANEL_KEY,
    }, FleetMainPanel)), 'fleet: register main panel')

    scope.effect(() => scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist',
      id: FLEET_PANEL_KEY,
      order: 5,
      label: () => 'Agent 舰队',
    }, FleetNavIcon)), 'fleet: register left nav icon')

    /* Official DSH Plugin Center Slots (`plugins.bundle.config` + `plugins.detail.badge`) */
    function PluginConfigEntry({ view, form }) {
      return React.createElement(
        FleetErrorBoundary,
        null,
        React.createElement(FleetPluginConfig, {
          view,
          form,
          transport: getSharedFleetStore().transport,
          onOpenFleet: () => openMainFleet(scope),
        }),
      )
    }

    function PluginDetailBadgeEntry({ subject }) {
      return React.createElement(FleetPluginBadge, {
        subject,
        store: getSharedFleetStore(),
      })
    }

    scope.effect(() => scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
      name: 'plugins.bundle.config',
      key: 'dsh-fleet',
    }, PluginConfigEntry)), 'fleet: register plugins bundle config')

    scope.effect(() => scope.slots.inject('plugins.detail.badge', () => scope.slots.register({
      name: 'plugins.detail.badge',
      id: 'dsh-fleet-status',
      order: 20,
      label: () => 'Agent 舰队状态',
    }, PluginDetailBadgeEntry)), 'fleet: register plugins detail badge')

    /* Wave 3 native workspace/chat bridge. Every optional host slot is isolated so a
       missing slot or renderer contract cannot affect the existing Fleet UI. */
    const bridgeEffect = (label, slotName, definition, component) => {
      try {
        scope.effect(() => {
          try { return scope.slots.inject(slotName, () => scope.slots.register(definition, component)) } catch (error) {
            console.warn('[dsh-fleet] optional bridge slot registration failed:', slotName, error)
            return undefined
          }
        }, label)
      } catch (error) {
        console.warn('[dsh-fleet] optional bridge slot unavailable:', slotName, error)
      }
    }
    let uiWorkspaceService = null
    let workspacesService = null
    let clientSessionsService = null
    let hasHostUserQuestions = false
    try {
      ctx.inject(['uiWorkspace'], (s) => {
        uiWorkspaceService = s.uiWorkspace
        return () => { uiWorkspaceService = null }
      })
    } catch { /* uiWorkspace is optional */ }
    try {
      ctx.inject(['workspaces'], (s) => {
        workspacesService = s.workspaces
        return () => { workspacesService = null }
      })
    } catch { /* workspaces service is optional */ }
    try {
      ctx.inject(['sessions'], (s) => {
        clientSessionsService = s.sessions
        return () => { clientSessionsService = null }
      })
    } catch { /* client sessions service is optional */ }
    try {
      ctx.inject(['userQuestions'], (s) => {
        hasHostUserQuestions = Boolean(s?.userQuestions)
        return () => { hasHostUserQuestions = false }
      })
    } catch { /* userQuestions service is optional */ }
    const openBridgeInFleet = (binding) => openMainFleet(scope, binding?.paneId || binding?.sessionId)
    const openBridgeTerminal = (binding) => openOfficialTerminal(scope, binding)
    const createSessionCheckpoint = async (binding) => {
      let res
      try {
        const client = createFleetApiClient()
        res = typeof client?.timetravel?.createCheckpoint === 'function'
          ? await client.timetravel.createCheckpoint({
            sessionId: binding?.sessionId || '',
            paneId: binding?.paneId || binding?.sessionId || '',
            cwd: binding?.cwd || binding?.workspacePath || '',
          })
          : { ok: false, message: '当前后端不支持 Git 快照' }
      } catch (error) {
        res = { ok: false, message: String(error?.message || '创建 Git 快照失败') }
      }
      // V26: say what happened (V25 gave no feedback at all).
      try {
        contextMenusService?.notify?.(res?.ok === true ? '已创建 Git 快照' : (res?.message || '创建 Git 快照失败'), res?.ok === true)
      } catch { /* feedback is best-effort */ }
      return res
    }
    const openSyncHub = () => openMainFleet(scope)
    const clearLegacyFleetViewPreference = (sessionId) => {
      if (!sessionId) return
      try {
        const storage = globalThis.localStorage
        if (!storage) return
        const key = `dsh.conversation.${sessionId}`
        const raw = storage.getItem(key)
        if (!raw) return
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && parsed.view === 'fleet-session') {
          const { view: _removed, ...rest } = parsed
          storage.setItem(key, JSON.stringify(rest))
        }
      } catch { /* localStorage is optional */ }
    }
    const openBridgedSession = async (sessionId) => {
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (!id) return
      clearLegacyFleetViewPreference(id)
      try {
        const layout = layoutService ?? safeProp(scope, 'layout')
        if (typeof layout?.selectPanel === 'function') {
          if (typeof layout.getSelectedPanel !== 'function' || layout.getSelectedPanel() != null) {
            layout.selectPanel(null)
          }
        }
      } catch { /* dismissing global panel is optional */ }
      try {
        const sessSvc = clientSessionsService ?? sessionsService ?? safeProp(scope, 'sessions') ?? safeProp(ctx, 'sessions')
        if (typeof sessSvc?.refresh === 'function') {
          await Promise.resolve(sessSvc.refresh()).catch(() => {})
        }
      } catch { /* best-effort host catalog refresh */ }
      try {
        const uiWs = uiWorkspaceService ?? safeProp(scope, 'uiWorkspace') ?? safeProp(ctx, 'uiWorkspace')
        if (typeof uiWs?.openSession === 'function') {
          uiWs.openSession(id)
        } else {
          conversationService?.open?.(id)
        }
      } catch {
        try {
          conversationService?.open?.(id)
        } catch { /* host navigation is optional */ }
      }
    }
    openNativeSessionRef = openBridgedSession
    const startNativeDshSession = (cwd = '', options = undefined) => {
      const prompt = typeof options?.prompt === 'string' && options.prompt.trim() !== '' ? options.prompt : null
      const startOptions = prompt === null ? undefined : { prompt, whenDraftExists: 'replace' }
      try {
        const layout = layoutService ?? safeProp(scope, 'layout')
        if (typeof layout?.selectPanel === 'function') {
          if (typeof layout.getSelectedPanel !== 'function' || layout.getSelectedPanel() != null) {
            layout.selectPanel(null)
          }
        }
      } catch { /* dismissing global panel is optional */ }
      try {
        const uiWs = uiWorkspaceService ?? safeProp(scope, 'uiWorkspace') ?? safeProp(ctx, 'uiWorkspace')
        if (typeof uiWs?.startSession !== 'function') return false
        const target = typeof cwd === 'string' ? cwd.trim().replace(/\/+$/, '') : ''
        const wsSvc = workspacesService ?? safeProp(scope, 'workspaces') ?? safeProp(ctx, 'workspaces')
        const wsItems = Array.isArray(wsSvc?.list?.getSnapshot?.()?.items) ? wsSvc.list.getSnapshot().items : []
        let matchedWs = null
        if (target && wsItems.length > 0) {
          matchedWs = wsItems.find((w) => {
            const wp = typeof w?.path === 'string' ? w.path.trim().replace(/\/+$/, '') : ''
            return wp && wp === target
          }) ?? null
          if (!matchedWs) {
            let bestLen = -1
            for (const w of wsItems) {
              const wp = typeof w?.path === 'string' ? w.path.trim().replace(/\/+$/, '') : ''
              if (wp && target.startsWith(`${wp}/`) && wp.length > bestLen) {
                bestLen = wp.length
                matchedWs = w
              }
            }
          }
        }
        if (matchedWs?.id) uiWs.startSession(matchedWs.id, startOptions)
        else uiWs.startSession(undefined, startOptions)
        return true
      } catch { /* host uiWorkspace.startSession is optional */ }
      return false
    }
    nativeStarterRef = startNativeDshSession
    try {
      scope.effect?.(() => registerBridgeNavigator(openBridgedSession), 'fleet: register bridge navigator')
      scope.effect?.(() => registerBridgeNativeDshStarter(startNativeDshSession), 'fleet: register bridge native dsh starter')
    } catch { /* optional */ }
    const BLOCKED_HOME_CONTAINERS = new Set([
      'workspace', 'workspaces', 'projects', 'repos', 'code', 'dev', 'desktop', 'documents', 'downloads',
    ])
    const isBlockedContainerPath = (value) => {
      const clean = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : ''
      if (!clean || clean === '/' || !clean.startsWith('/')) return true
      const segs = clean.split('/').filter(Boolean)
      if (segs.length === 0) return true
      if (
        (segs[0] === 'tmp' && segs.length === 1)
        || (segs[0] === 'private' && segs[1] === 'tmp' && segs.length === 2)
        || (segs[0] === 'var' && segs[1] === 'tmp' && segs.length === 2)
        || (segs[0] === 'private' && segs[1] === 'var' && segs[2] === 'tmp' && segs.length === 3)
      ) return true
      if (segs.length === 1 && (segs[0] === 'Users' || segs[0] === 'home' || segs[0] === 'root')) return true
      if ((segs[0] === 'Users' || segs[0] === 'home') && segs.length === 2) return true
      if ((segs[0] === 'Users' || segs[0] === 'home') && segs.length === 3 && BLOCKED_HOME_CONTAINERS.has(segs[2].toLowerCase())) {
        return true
      }
      return false
    }
    const resolveSessionCwd = (sessionId) => {
      const validPath = (value) => {
        const clean = typeof value === 'string' ? value.trim() : ''
        if (!clean.startsWith('/') || clean.includes('\n') || isBlockedContainerPath(clean)) return ''
        return clean
      }
      const readDomActiveWorkspacePath = () => {
        const doc = globalThis.document
        if (!doc || typeof doc.querySelector !== 'function') return ''
        const prioritySelectors = [
          '[data-selected-workspace-path]',
          '[aria-selected="true"][data-workspace-path]',
          '[data-active="true"][data-workspace-path]',
          '[data-workspace-path]',
          '[data-cwd]',
        ]
        for (const selector of prioritySelectors) {
          const el = doc.querySelector(selector)
          if (!el) continue
          const candidate = validPath(
            el.getAttribute?.('data-selected-workspace-path')
            || el.getAttribute?.('data-workspace-path')
            || el.getAttribute?.('data-cwd'),
          )
          if (candidate) return candidate
        }
        const titled = doc.querySelectorAll?.('[aria-selected="true"][title^="/"], [data-active="true"][title^="/"], button[title^="/"]')
        if (titled) {
          for (const el of titled) {
            const candidate = validPath(el?.getAttribute?.('title'))
            if (candidate && candidate.split('/').filter(Boolean).length >= 2) return candidate
          }
        }
        return ''
      }
      try {
        const sessSvc = clientSessionsService ?? sessionsService ?? safeProp(scope, 'sessions') ?? safeProp(ctx, 'sessions')
        const wsSvc = workspacesService ?? safeProp(scope, 'workspaces') ?? safeProp(ctx, 'workspaces')
        const uiWs = uiWorkspaceService ?? safeProp(scope, 'uiWorkspace') ?? safeProp(ctx, 'uiWorkspace')
        const wsSnap = wsSvc?.list?.getSnapshot?.()
        const wsItems = Array.isArray(wsSnap?.items) ? wsSnap.items : []
        const listSnap = sessSvc?.list?.getSnapshot?.()
        const byId = listSnap?.byId && typeof listSnap.byId === 'object' ? listSnap.byId : null

        if (sessionId) {
          const snap = sessSvc?.binding?.(sessionId)?.session?.getSnapshot?.()
          const direct = validPath(snap?.cwd || snap?.header?.cwd)
          if (direct) return direct
          if (byId) {
            const fromRow = validPath(byId[sessionId]?.cwd)
            if (fromRow) return fromRow
          }
          const owner = wsItems.find((w) => Array.isArray(w?.sessionIds) && w.sessionIds.includes(sessionId) && validPath(w?.path))
          if (owner) return validPath(owner.path)
        } else {
          const selectedWsId = wsSnap?.selectedId
            ?? wsSnap?.activeId
            ?? (typeof uiWs?.getSelectedWorkspaceId === 'function' ? uiWs.getSelectedWorkspaceId() : null)
            ?? (typeof uiWs?.getActiveWorkspaceId === 'function' ? uiWs.getActiveWorkspaceId() : null)
            ?? safeProp(uiWs, 'selectedWorkspaceId')
            ?? safeProp(uiWs, 'activeWorkspaceId')
            ?? safeProp(wsSvc, 'selectedId')
            ?? safeProp(wsSvc, 'activeId')
          if (selectedWsId) {
            const selectedWs = wsItems.find((w) => w?.id === selectedWsId && validPath(w?.path))
            if (selectedWs) return validPath(selectedWs.path)
          }
          const flaggedWs = wsItems.find((w) => (w?.selected === true || w?.active === true || w?.isSelected === true || w?.isActive === true) && validPath(w?.path))
          if (flaggedWs) return validPath(flaggedWs.path)
          const domPath = readDomActiveWorkspacePath()
          if (domPath) return domPath
        }

        if (byId) {
          const ids = Array.isArray(listSnap?.ids) ? listSnap.ids : Object.keys(byId)
          let fallbackCwd = ''
          let bestUpdated = -1
          for (const id of ids) {
            const row = byId[id]
            const rowCwd = validPath(row?.cwd)
            if (!rowCwd) continue
            if ((row?.retainedBy?.mainView ?? 0) > 0 || (row?.retainedBy?.main ?? 0) > 0) return rowCwd
            const ts = Number.isFinite(row?.updatedAt) ? row.updatedAt : 0
            if (ts >= bestUpdated) {
              bestUpdated = ts
              fallbackCwd = rowCwd
            }
          }
          if (fallbackCwd) return fallbackCwd
        }
        const activeWs = wsItems.find((w) => validPath(w?.path))
        if (activeWs) return validPath(activeWs.path)
        const domFallback = readDomActiveWorkspacePath()
        if (domFallback) return domFallback
      } catch {
        return ''
      }
      return ''
    }

    bridgeEffect('fleet: register workspace leading bridge slot', 'sidebar.session.row.leading', {
      name: 'sidebar.session.row.leading', id: 'fleet-bridge-leading', order: 10,
    }, FleetSidebarSessionLeading)
    bridgeEffect('fleet: register workspace trailing bridge slot', 'sidebar.session.row.trailing', {
      name: 'sidebar.session.row.trailing', id: 'fleet-bridge-trailing', order: 10,
    }, FleetSidebarSessionTrailing)
    bridgeEffect('fleet: register workspace menu bridge slot', 'sidebar.workspaces.session.menu.item', {
      name: 'sidebar.workspaces.session.menu.item', id: 'fleet-bridge-menu', order: 10,
    }, (props) => React.createElement(FleetSidebarSessionMenuItem, {
      ...props,
      onOpenInFleet: openBridgeInFleet,
      onOpenTerminal: openBridgeTerminal,
      onCreateCheckpoint: createSessionCheckpoint,
    }))
    bridgeEffect('fleet: register view options integrator overlay', 'shell.overlay', {
      name: 'shell.overlay', id: 'fleet-view-options-integrator', order: 20,
    }, () => React.createElement(React.Fragment, null,
      React.createElement(FleetViewOptionsIntegrator, { onOpenSyncHub: openSyncHub }),
      React.createElement(AcpHistoryPicker, null),
    ))
    bridgeEffect('fleet: register acp inline alert dock', 'conversation.input.dock', {
      name: 'conversation.input.dock', id: 'fleet-bridge-dock', order: 10,
      inject: (sessionId) => ({ sessionId }),
    }, (props) => React.createElement(AcpInlineAlert, {
      ...props,
      hasHostUserQuestions,
      onForkToNative: ({ contextText, cwd }) => startNativeDshSession(cwd || '', { prompt: contextText }),
    }))
    // V26 §3.3: ACP session header capsule (引擎 · 续聊等级 + 重连/导入历史/Git 快照; 0 DOM on non-ACP sessions).
    bridgeEffect('fleet: register acp session header badge', 'conversation.session.header.actions', {
      name: 'conversation.session.header.actions', id: 'fleet-acp-header', order: 85, label: () => 'ACP 引擎状态',
      inject: (sessionId) => ({ sessionId }),
    }, (props) => React.createElement(AcpSessionHeaderBadge, {
      ...props,
      onCreateCheckpoint: createSessionCheckpoint,
    }))
    // V26: a glance from any conversation — rendered only while some agent needs you (0 DOM otherwise).
    bridgeEffect('fleet: register needs-you header chip', 'conversation.session.header.actions', {
      name: 'conversation.session.header.actions', id: 'fleet-needs-you', order: 90, label: () => 'Agent 需要你',
    }, () => React.createElement(FleetNeedsYouChip, { onOpenInbox: () => openInboxPane(scope) }))
    bridgeEffect('fleet: register model selector engine options', 'conversation.input.model.options', {
      name: 'conversation.input.model.options', id: 'fleet-model-engine-options', order: 40,
      inject: (sessionId) => ({ sessionId, cwd: resolveSessionCwd(sessionId) }),
    }, (props) => React.createElement(FleetModelEngineOptions, {
      ...props,
      cwd: props.cwd || props.workspacePath || props.path || '',
      onSelectNativeDsh: startNativeDshSession,
      onOpenedSession: (sessionId) => {
        void openBridgedSession(sessionId)
      },
    }))
  })

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['modelDirectories'], (scope) => {
        const dispose = installModelDirectoryBridge(scope)
        if (typeof dispose === 'function') scope.effect?.(() => dispose, 'fleet: model directory per-session bridge')
      })
    } else if (ctx.modelDirectories) {
      installModelDirectoryBridge(ctx)
    }
  } catch (error) {
    console.warn('[dsh-fleet] optional modelDirectories bridge unavailable:', error)
  }

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['inputTriggers'], (scope) => {
        const dispose = registerAcpSlashTrigger(scope)
        if (typeof dispose === 'function') scope.effect?.(() => dispose, 'fleet: acp slash command trigger')
      })
    } else if (ctx.inputTriggers) {
      registerAcpSlashTrigger(ctx)
    }
  } catch (error) {
    console.warn('[dsh-fleet] optional inputTriggers bridge unavailable:', error)
  }

  const registerWorkspaceContextMenu = (contextMenus, scope) => {
    contextMenusService = contextMenus ?? null
    scope.effect?.(() => () => {
      if (contextMenusService === contextMenus) contextMenusService = null
    }, 'fleet: bind context menu service')
    try {
      const disposeWs = contextMenus?.register?.({
        id: 'fleet-bridge-workspace-menu',
        target: 'workspace',
        order: 20,
        resolve: ({ path }) => [
          {
            id: 'fleet-bridge-import-acp-history',
            label: '导入历史对话…',
            run: () => openAcpHistoryPicker({ workspacePath: path || '' }),
          },
          {
            id: 'fleet-bridge-locate-workspace',
            label: '在 Agent 舰队中定位',
            run: () => openMainFleet(scope),
          },
          ...(path ? [{
            id: 'fleet-bridge-hide-workspace',
            label: '在工作区中隐藏（不杀进程）',
            run: () => hideBridgedWorkspace(path),
          }] : []),
        ],
      })
      if (typeof disposeWs === 'function') scope.effect?.(() => disposeWs, 'fleet: workspace context menu')
      // V26: no `session` contribution — the session menu slot below already renders Git 快照 / 打开真终端 / 隐藏 /
      // 在舰队中查看 into the same popup, and registering both showed every entry twice.
    } catch (error) {
      console.warn('[dsh-fleet] optional workspace context menu unavailable:', error)
    }
  }
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['contextMenus'], (scope) => registerWorkspaceContextMenu(scope.contextMenus, scope))
    } else if (typeof ctx.contextMenus?.register === 'function') {
      registerWorkspaceContextMenu(ctx.contextMenus, ctx)
    }
  } catch (error) {
    console.warn('[dsh-fleet] optional context menu service unavailable:', error)
  }

  /* 3. Right Sidebar Resource Protocol (`dsh-resource://fleet/pane/<id>`) */
  ctx.inject(['resources'], (scope) => {
    scope.effect(() => scope.resources.register({
      protocol: 'fleet',
      async *open(address, { signal }) {
        const paneId = parseFleetPaneAddress(address)
        if (paneId === undefined) {
          yield { ok: false, error: { code: 'invalid-address', message: '无效的 Agent 面板地址' } }
          return
        }
        yield { ok: true, value: { paneId } }
        try {
          await waitForAbort(signal)
        } finally {
          void releaseViewportLeaseForPane(paneId)
        }
      },
    }), 'fleet: register fleet resource protocol')
  })

  /* 4. Right Sidebar Pane (`sidebar.right.pane.tab`) and Tab Title */
  ctx.inject(['sidebarRightTabs', 'sidebarRight', 'slots'], (scope) => {
    scope.effect(() => scope.sidebarRightTabs.register({
      id: FLEET_PANE_TAB_ID,
      kind: 'fleet-pane',
      patterns: [`${FLEET_PANE_PREFIX}**`],
      priority: 'extension',
      canOpen: (addr) => parseFleetPaneAddress(addr) !== undefined,
      title: (addr) => {
        const paneId = parseFleetPaneAddress(addr)
        const panes = getSharedFleetStore().getSnapshot().state?.panes ?? []
        const found = panes.find((p) => p.id === paneId)
        return found?.agent?.name || found?.agent?.display || found?.title || paneId || 'Agent 面板'
      },
    }), 'fleet: register right pane tab type')

    function RightPaneBody({ useTabInfo }) {
      const info = useTabInfo ? useTabInfo() : null
      const paneId = parseFleetPaneAddress(info?.tab?.contentId)
      const initialTab = parseFleetPaneTab(info?.tab?.contentId)
      return React.createElement(
        FleetErrorBoundary,
        null,
        React.createElement(FleetPaneView, {
          paneId: paneId ?? '',
          initialTab,
          onOpenMain: (id) => openMainFleet(scope, id),
          onOpenPane: (id) => openRightPane(scope, id),
          onHandoffContinue: handoffContinue(scope),
          onOpenOfficialTerminal: (pane) => openOfficialTerminal(scope, pane),
          onOpenDshFile: (absPath) => openDshFile(scope, absPath, { inSidebar: true }),
        }),
      )
    }

    function RightPaneTitle({ useTabInfo }) {
      const info = useTabInfo ? useTabInfo() : null
      const paneId = parseFleetPaneAddress(info?.tab?.contentId)
      return React.createElement(FleetPaneTitle, { paneId: paneId ?? '' })
    }

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab',
      key: FLEET_PANE_TAB_ID,
    }, RightPaneBody)), 'fleet: register right pane body')

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: FLEET_PANE_TAB_ID,
    }, RightPaneTitle)), 'fleet: register right pane title')

    /* V26: 「Agent 收件箱」— a right-sidebar page type offered on the guide page, kept mounted so its stream and
       screens survive tab switches. Older hosts without guide / keepMounted still get the plain page type. */
    const inboxDefinition = {
      id: FLEET_INBOX_TAB_ID,
      kind: FLEET_INBOX_KIND,
      priority: 'extension',
      keepMounted: true,
      title: () => 'Agent 收件箱',
      guide: [{
        id: 'fleet-inbox',
        order: 40,
        title: () => 'Agent 收件箱',
        description: () => '需要你审批或刚完成的 Agent，在这里就地处理',
        icon: IconBot,
      }],
    }
    scope.effect(() => {
      try {
        return scope.sidebarRightTabs.register(inboxDefinition)
      } catch (error) {
        const { guide: _guide, keepMounted: _keepMounted, ...plain } = inboxDefinition
        try {
          return scope.sidebarRightTabs.register(plain)
        } catch (fallbackError) {
          console.warn('[dsh-fleet] optional inbox page type unavailable:', fallbackError ?? error)
          return () => {}
        }
      }
    }, 'fleet: register inbox page type')

    function InboxBody() {
      return React.createElement(
        FleetErrorBoundary,
        null,
        React.createElement(FleetInboxPane, {
          onViewPane: (id) => openRightPane(scope, id),
          onOpenFleet: () => openMainFleet(scope),
        }),
      )
    }

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab',
      key: FLEET_INBOX_TAB_ID,
    }, InboxBody)), 'fleet: register inbox body')

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: FLEET_INBOX_TAB_ID,
    }, FleetInboxTitle)), 'fleet: register inbox title')
  })

  /* 5. `/fleet` Command & `⌘⌥A` Global Attention Jump Shortcut */
  ctx.inject(['commandUi', 'sidebarRight'], (scope) => {
    scope.effect(() => scope.commandUi.register({
      name: 'fleet',
      label: () => 'Agent 舰队',
      description: () => '打开 Agent 舰队指挥部主页面',
      available: () => true,
      ui: {
        kind: 'action',
        run: () => openMainFleet(scope),
      },
    }), 'fleet: register /fleet command')
  })

  ctx.inject(['shortcuts', 'sidebarRight'], (scope) => {
    scope.effect(() => {
      const shortcuts = scope.shortcuts
      // V26: V25 bound ⌘⌥A, which the host's own 「归档会话」 uses on web (⌘⇧A on desktop): it silently never
      // registered. Try candidates on this device and bind the first one the host accepts with no overlap.
      const picked = pickFreeBinding(shortcuts)
      if (picked === null) return undefined
      attentionShortcutKeys = picked.keys
      const binding = picked.binding
      const defaults = {
        'desktop:macos': binding,
        'desktop:windows': binding,
        'desktop:linux': binding,
        'web:macos': binding,
        'web:windows': binding,
      }
      const dispose = shortcuts.register({
        id: 'fleet.attention',
        label: () => 'Agent 舰队：下一个需要你处理的 Agent',
        aliases: ['fleet attention', 'next blocked agent', 'agent inbox'],
        defaults,
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: () => ({
          status: 'handled',
          run: () => {
            // On the Fleet page: select the next agent on the desk. Anywhere else: open the inbox beside the chat.
            const layout = layoutService ?? safeProp(scope, 'layout')
            let fleetVisible = false
            try { fleetVisible = layout?.getSelectedPanel?.() === FLEET_PANEL_KEY } catch { fleetVisible = false }
            if (fleetVisible) jumpBus.trigger()
            else openInboxPane(scope)
          },
        }),
      })
      return () => {
        attentionShortcutKeys = []
        if (typeof dispose === 'function') dispose()
      }
    }, 'fleet: register attention shortcut')
  })
}

export function apply(ctx, config) {
  // Legacy apply is intentionally UNWRAPPED so its errors surface to the host unchanged.
  const result = legacy.apply(ctx, config)
  try {
    registerFleet(ctx, config)
  } catch (error) {
    console.error('[dsh-fleet] failed to initialize Fleet UI:', error)
  }
  return result
}
