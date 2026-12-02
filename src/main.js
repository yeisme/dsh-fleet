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
import { FleetComposerAlert, FleetComposerChip } from './fleet/composer-chip.jsx'
import { FleetErrorBoundary } from './fleet/error-boundary.jsx'
import { FleetShell } from './app/fleet-shell.jsx'
import { FleetNavIcon } from './fleet/nav-icon.jsx'
import {
  FLEET_PANE_PREFIX,
  FleetGuideCard,
  FleetPaneTitle,
  FleetPaneView,
  fleetPaneAddress,
  parseFleetPaneAddress,
} from './fleet/pane-view.jsx'
import { FleetPluginBadge, FleetPluginConfig } from './fleet/plugin-config.jsx'
import { resolveNativeSessionIdForPane } from './fleet/pane-helpers.js'
import { getSharedFleetStore } from './fleet/store-client.js'
import { FleetBridgeInputDock, FleetHerdrTerminalView } from './bridge/native-chat-bridge.jsx'
import { FleetModelEngineOptions } from './bridge/model-engine-options.jsx'
import { installModelDirectoryBridge } from './bridge/model-directory-bridge.js'
import { registerAcpSlashTrigger } from './bridge/acp-slash-trigger.js'
import { FleetSidebarSessionHover, FleetSidebarSessionLeading, FleetSidebarSessionMenuItem, FleetSidebarSessionTrailing, FleetViewOptionsIntegrator } from './bridge/sidebar-workspace-slots.jsx'
import {
  findBridgeSessionIdByPaneId,
  getBindingForSession,
  getBridgeSessionDescriptor,
  hideBridgedSession,
  hideBridgedWorkspace,
  isFleetBridgeSessionId,
  isHerdrBridgeSession,
  registerBridgeNativeDshStarter,
  registerBridgeNavigator,
} from './bridge/fleet-bridge-store.js'

/* global createLegacyPlugin -- defined by the classic prelude that scripts/build.mjs inlines
   (src/legacy/threads-btw.classic.js + glue), not imported. */
const legacy = createLegacyPlugin()

export const inject = legacy.inject

const FLEET_PANEL_KEY = 'fleet'
const FLEET_VIEW_NAMES = new Set(['monitor', 'topology', 'teams', 'connections'])
const FLEET_PANE_TAB_ID = '@local/dsh-threads/fleet-pane'
const FLEET_GUIDE_TAB_ID = '@local/dsh-threads/fleet-guide'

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
  const jumpBus = createSignalBus()
  const viewBus = createSignalBus()
  let pendingSelectedPaneId = null
  let pendingView = 'monitor'
  let openNativeSessionRef = null
  let layoutService = null
  let sidebarRightService = null
  let sessionsService = null
  let conversationService = null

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
  })

  const safeProp = (obj, prop) => {
    try { return obj?.[prop] ?? null } catch { return null }
  }

  const openMainFleet = (scope, paneIdOrView = null) => {
    let paneId = null
    if (typeof paneIdOrView === 'string' && FLEET_VIEW_NAMES.has(paneIdOrView)) {
      pendingView = paneIdOrView
      viewBus.trigger(paneIdOrView)
    } else if (paneIdOrView && typeof paneIdOrView === 'object') {
      if (typeof paneIdOrView.view === 'string' && FLEET_VIEW_NAMES.has(paneIdOrView.view)) {
        pendingView = paneIdOrView.view
        viewBus.trigger(paneIdOrView.view)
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

  const openRightPane = (scope, paneId) => {
    if (!paneId) return
    const addr = fleetPaneAddress(paneId)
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
      const [demoMode, setDemoMode] = useState(false)
      useEffect(() => jumpBus.subscribe(setJump), [])
      useEffect(() => viewBus.subscribe(setViewJump), [])
      const initialSelectedId = jump.payload || pendingSelectedPaneId
      const requestedView = viewJump.payload || pendingView || 'monitor'
      return React.createElement(
        FleetErrorBoundary,
        { onFallbackDemo: () => setDemoMode(true) },
        React.createElement(FleetShell, {
          initialMode: demoMode ? 'busy' : 'live',
          initialView: requestedView,
          requestedView,
          initialSelectedId,
          jumpSignal: jump.seq,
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

    /* 2. Global Fleet Status Tray (`conversation.input.left`) & Right Alert (`conversation.input.right`) */
    function ComposerLeftEntry(props) {
      return React.createElement(FleetComposerChip, {
        ...props,
        onOpenMain: (view) => openMainFleet(scope, view),
        onOpenPane: (paneId) => openRightPane(scope, paneId),
        onOpenNativeChat: openNativeChat,
        onAct: (req) => getSharedFleetStore().transport.act(req),
      })
    }

    function ComposerRightEntry(props) {
      return React.createElement(FleetComposerAlert, {
        ...props,
        onJumpNext: () => {
          openMainFleet(scope, 'monitor')
          jumpBus.trigger()
        },
      })
    }

    scope.effect(() => scope.slots.inject('conversation.input.left', () => scope.slots.register({
      name: 'conversation.input.left',
      id: 'fleet-target',
      order: 60,
      label: () => 'Agent 舰队',
    }, ComposerLeftEntry)), 'fleet: register composer left chip')

    scope.effect(() => scope.slots.inject('conversation.input.right', () => scope.slots.register({
      name: 'conversation.input.right',
      id: 'fleet-alert',
      order: 20,
      label: () => 'Agent 舰队提醒',
    }, ComposerRightEntry)), 'fleet: register composer right alert')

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
    let uiConversationService = null
    let uiWorkspaceService = null
    let workspacesService = null
    let clientSessionsService = null
    try {
      ctx.inject(['uiConversation'], (s) => {
        uiConversationService = s.uiConversation
        return () => { uiConversationService = null }
      })
    } catch { /* uiConversation is optional */ }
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
    const openBridgeInFleet = (binding) => openMainFleet(scope, binding?.paneId || binding?.sessionId)
    const openBridgeTerminal = (binding) => openOfficialTerminal(scope, binding)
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
    const clickConversationTabInDom = (label) => {
      try {
        const doc = globalThis.document
        if (!doc || typeof doc.querySelectorAll !== 'function') return false
        const tabs = doc.querySelectorAll('[data-conversation-tabs] [role="tab"], [role="tab"]')
        for (const tab of tabs) {
          const text = String(tab?.textContent ?? '').trim()
          if (text === label) {
            if (tab.getAttribute?.('aria-selected') === 'true') return true
            tab.click?.()
            return true
          }
        }
      } catch { /* DOM tab activation is best-effort */ }
      return false
    }
    const activateConversationView = (sessionId, viewId, domLabel = '') => {
      try {
        const uiConv = uiConversationService ?? scope.uiConversation ?? ctx.uiConversation
        uiConv?.binding?.(sessionId)?.activate?.(viewId)
      } catch { /* host uiConversation is optional */ }
      if (domLabel) clickConversationTabInDom(domLabel)
    }
    let disposeHerdrTerminalView = null
    const unregisterHerdrTerminalView = () => {
      if (typeof disposeHerdrTerminalView !== 'function') return
      const dispose = disposeHerdrTerminalView
      disposeHerdrTerminalView = null
      try { dispose() } catch { /* ignore */ }
    }
    const syncHerdrTerminalViewSlot = (isHerdr) => {
      if (!isHerdr) {
        unregisterHerdrTerminalView()
        return
      }
      if (disposeHerdrTerminalView) return
      try {
        const dispose = scope.slots.inject('conversation.view', () => scope.slots.register({
          name: 'conversation.view',
          id: 'fleet-terminal',
          order: 25,
          label: () => '终端',
          inject: (sessionId) => ({ sessionId }),
        }, (props) => React.createElement(FleetHerdrTerminalView, {
          ...props,
          onBackToChat: (sid) => activateConversationView(sid || props.sessionId, 'chat', '对话'),
          onPinToRightPane: (paneId) => openRightPane(scope, paneId),
          onOpenInFleet: openBridgeInFleet,
          onOpenOfficialTerminal: openBridgeTerminal,
          onOpenFile: (file) => openDshFile(scope, file?.target || file?.path || file),
        })))
        disposeHerdrTerminalView = typeof dispose === 'function' ? dispose : () => {}
      } catch (error) {
        console.warn('[dsh-fleet] optional bridge slot registration failed:', 'conversation.view', error)
      }
    }
    try {
      scope.effect?.(() => () => unregisterHerdrTerminalView(), 'fleet: herdr terminal view lifecycle')
    } catch { /* optional */ }
    const detectMainSessionId = () => {
      try {
        const sessSvc = clientSessionsService ?? sessionsService ?? safeProp(scope, 'sessions') ?? safeProp(ctx, 'sessions')
        const byId = sessSvc?.list?.getSnapshot?.()?.byId
        if (!byId || typeof byId !== 'object') return ''
        for (const row of Object.values(byId)) {
          if (!row || typeof row !== 'object') continue
          if ((row.retainedBy?.mainView ?? 0) > 0 || (row.retainedBy?.main ?? 0) > 0) {
            return String(row.id ?? '')
          }
        }
      } catch { /* ignore */ }
      return ''
    }
    const syncHerdrSlotFromMainSession = () => {
      const mainId = detectMainSessionId()
      syncHerdrTerminalViewSlot(Boolean(mainId && isHerdrBridgeSession(mainId)))
    }
    try {
      ctx.inject(['sessions'], (s) => {
        const unsub = typeof s.sessions?.list?.subscribe === 'function'
          ? s.sessions.list.subscribe(syncHerdrSlotFromMainSession)
          : null
        syncHerdrSlotFromMainSession()
        return () => {
          try { unsub?.() } catch { /* ignore */ }
        }
      })
    } catch { /* sessions list subscription is optional */ }
    const openHerdrTerminalTab = (sessionId) => {
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (!id || !isHerdrBridgeSession(id)) return
      syncHerdrTerminalViewSlot(true)
      activateConversationView(id, 'fleet-terminal', '终端')
      try {
        setTimeout(() => activateConversationView(id, 'fleet-terminal', '终端'), 40)
      } catch { /* timers optional */ }
    }
    const openBridgedSession = async (sessionId) => {
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (!id) return
      clearLegacyFleetViewPreference(id)
      syncHerdrTerminalViewSlot(isHerdrBridgeSession(id))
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
    const startNativeDshSession = (cwd = '') => {
      syncHerdrTerminalViewSlot(false)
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
        if (typeof uiWs?.startSession !== 'function') return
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
        if (matchedWs?.id) uiWs.startSession(matchedWs.id)
        else uiWs.startSession()
      } catch { /* host uiWorkspace.startSession is optional */ }
    }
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
    bridgeEffect('fleet: register workspace hover bridge slot', 'sidebar.session.row.hover', {
      name: 'sidebar.session.row.hover', id: 'fleet-bridge-hover', order: 10,
    }, FleetSidebarSessionHover)
    bridgeEffect('fleet: register workspace menu bridge slot', 'sidebar.workspaces.session.menu.item', {
      name: 'sidebar.workspaces.session.menu.item', id: 'fleet-bridge-menu', order: 10,
    }, (props) => React.createElement(FleetSidebarSessionMenuItem, {
      ...props,
      onOpenInFleet: openBridgeInFleet,
      onOpenTerminal: openBridgeTerminal,
    }))
    bridgeEffect('fleet: register view options integrator overlay', 'shell.overlay', {
      name: 'shell.overlay', id: 'fleet-view-options-integrator', order: 20,
    }, () => React.createElement(FleetViewOptionsIntegrator, { onOpenSyncHub: openSyncHub }))
    const insertTextIntoComposer = (sid, text) => {
      const snippet = String(text ?? '')
      if (!snippet) return
      try {
        const sessSvc = clientSessionsService ?? sessionsService ?? safeProp(scope, 'sessions') ?? safeProp(ctx, 'sessions')
        const convSvc = conversationService ?? safeProp(scope, 'conversation') ?? safeProp(ctx, 'conversation')
        const binding = sid ? sessSvc?.binding?.(sid) : null
        const inputHandle = binding?.ctx ? convSvc?.input?.for?.(binding.ctx) : null
        if (typeof inputHandle?.insertText === 'function') {
          inputHandle.insertText(snippet)
          return
        }
        if (typeof inputHandle?.setDraft === 'function') {
          inputHandle.setDraft(snippet)
          return
        }
      } catch { /* fall through to DOM / clipboard */ }
      try {
        const doc = globalThis.document
        const ta = doc?.querySelector?.('textarea:not([disabled]):not([readonly])')
        if (ta && typeof ta.focus === 'function') {
          ta.focus()
          const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLTextAreaElement?.prototype ?? {}, 'value')?.set
          const nextVal = `${snippet}${ta.value || ''}`
          if (setter) setter.call(ta, nextVal)
          else ta.value = nextVal
          ta.dispatchEvent(new Event('input', { bubbles: true }))
          return
        }
      } catch { /* fall through to clipboard */ }
      try {
        void globalThis.navigator?.clipboard?.writeText?.(snippet)
      } catch { /* ignore */ }
    }
    bridgeEffect('fleet: register native bridge input dock', 'conversation.input.dock', {
      name: 'conversation.input.dock', id: 'fleet-bridge-dock', order: 10,
      inject: (sessionId) => ({ sessionId }),
    }, (props) => React.createElement(FleetBridgeInputDock, {
      ...props,
      onInsertText: (text) => insertTextIntoComposer(props.sessionId, text),
      onOpenInFleet: openBridgeInFleet,
      onOpenTerminalTab: (sid) => openHerdrTerminalTab(sid || props.sessionId),
      onActiveSessionChange: (sid, desc) => {
        const mainId = detectMainSessionId()
        if (mainId && sid && mainId !== sid) return
        syncHerdrTerminalViewSlot(Boolean(sid && (desc?.engine === 'herdr' || isHerdrBridgeSession(sid))))
      },
    }))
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
    try {
      const disposeWs = contextMenus?.register?.({
        id: 'fleet-bridge-workspace-menu',
        target: 'workspace',
        order: 20,
        resolve: ({ path }) => [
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
      const disposeSess = contextMenus?.register?.({
        id: 'fleet-bridge-session-menu',
        target: 'session',
        order: 20,
        resolve: ({ sessionId }) => {
          const binding = getBindingForSession(sessionId) ?? (isFleetBridgeSessionId(sessionId) ? getBridgeSessionDescriptor(sessionId) : null)
          if (!binding) return []
          return [
            {
              id: 'fleet-bridge-session-terminal',
              label: '打开真终端',
              run: () => openOfficialTerminal(scope, binding),
            },
            {
              id: 'fleet-bridge-session-hide',
              label: '在工作区中隐藏（不杀进程）',
              run: () => hideBridgedSession(sessionId),
            },
            {
              id: 'fleet-bridge-session-locate',
              label: '在 Agent 舰队中定位',
              run: () => openMainFleet(scope, binding.paneId || binding.sessionId),
            },
          ]
        },
      })
      if (typeof disposeSess === 'function') scope.effect?.(() => disposeSess, 'fleet: session context menu')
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
        await waitForAbort(signal)
      },
    }), 'fleet: register fleet resource protocol')
  })

  /* 4. Right Sidebar Pane (`sidebar.right.pane.tab`), Tab Title, and `+` Guide Entry */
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

    scope.effect(() => scope.sidebarRightTabs.register({
      id: FLEET_GUIDE_TAB_ID,
      kind: 'fleet-guide',
      title: () => 'Agent 舰队',
      guide: [{
        id: 'fleet-agent-launchpad',
        order: 5,
        title: () => 'Agent 舰队',
        description: () => '打开全宽指挥部，或钉选正在运行的 Agent/Bot 到右栏',
      }],
    }), 'fleet: register right guide entry')

    function RightPaneBody({ useTabInfo }) {
      const info = useTabInfo ? useTabInfo() : null
      const paneId = parseFleetPaneAddress(info?.tab?.contentId)
      return React.createElement(
        FleetErrorBoundary,
        null,
        React.createElement(FleetPaneView, {
          paneId: paneId ?? '',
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

    function RightGuideCard() {
      return React.createElement(FleetGuideCard, {
        onOpenMain: () => openMainFleet(scope),
        onOpenPane: (paneId) => openRightPane(scope, paneId),
      })
    }

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab',
      key: FLEET_PANE_TAB_ID,
    }, RightPaneBody)), 'fleet: register right pane body')

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: FLEET_PANE_TAB_ID,
    }, RightPaneTitle)), 'fleet: register right pane title')

    scope.effect(() => scope.slots.inject('sidebar.right.tab.guide.entry', () => scope.slots.register({
      name: 'sidebar.right.tab.guide.entry',
      key: FLEET_GUIDE_TAB_ID,
    }, RightGuideCard)), 'fleet: register right guide card')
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
      const binding = { code: 'KeyA', modifiers: ['primary', 'alt'] }
      const { issue, conflicts } = shortcuts.describeBinding?.(binding) ?? { issue: null, conflicts: [] }
      if (issue !== null || (Array.isArray(conflicts) && conflicts.length > 0)) return undefined
      const defaults = {
        'desktop:macos': binding,
        'desktop:windows': binding,
        'desktop:linux': binding,
        'web:macos': binding,
        'web:windows': binding,
      }
      return shortcuts.register({
        id: 'fleet.attention',
        label: () => 'Agent 舰队：跳到下一个待处理 Agent',
        aliases: ['fleet attention', 'next blocked agent'],
        defaults,
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: () => ({
          status: 'handled',
          run: () => {
            openMainFleet(scope)
            jumpBus.trigger()
          },
        }),
      })
    }, 'fleet: register attention jump shortcut')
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
