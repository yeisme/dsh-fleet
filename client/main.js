/**
 * dsh-fleet v0.2 client entry.
 * Exports strictly `{ inject, apply }` as a clean DSH web plugin.
 */
import React, { useEffect } from 'react'
import { createHandoffModalComponent } from './acp/handoff-modal.jsx'
import { createHistoryPickerComponent } from './acp/history-picker.jsx'
import { createInlineAlertComponent } from './acp/inline-alert.jsx'
import { installAcpModelBridge } from './acp/model-bridge.js'
import { createModelOptionsComponent } from './acp/model-options.jsx'
import { createSidebarLeadingComponent, createSidebarTrailingComponent } from './acp/sidebar-decorations.jsx'
import { installAcpSlashTrigger } from './acp/slash-trigger.js'
import { createAcpStore } from './acp/store.js'
import { createHeaderChipComponents } from './companion/header-chips.jsx'
import { installFleetResources } from './companion/resources.js'
import { installRightSidebarCompanion } from './companion/right-sidebar.jsx'
import { installFleetShortcut } from './companion/shortcuts.js'
import { createHerdrStore } from './herdr/store.js'
import { createFleetClient } from './sdk/client.js'
import { ExternalAgentsView } from './ui/external-view.jsx'
import { ensureStyles, IconAgents, SafeBoundary } from './ui/primitives.jsx'

export const inject = []

const PANEL_KEY = 'fleet'

export function apply(ctx) {
  const sdk = createFleetClient()
  const acpStore = createAcpStore(sdk)
  const herdrStore = createHerdrStore(sdk)
  const stopAcp = acpStore.start()
  const stopHerdr = herdrStore.start()
  ctx.effect?.(() => () => {
    stopAcp()
    stopHerdr()
  }, 'dsh-fleet: stores')

  let uiWorkspaceService = null
  let layoutService = null
  try {
    ctx.inject?.(['uiWorkspace'], (scope) => {
      uiWorkspaceService = scope.uiWorkspace
      scope.effect?.(() => () => {
        if (uiWorkspaceService === scope.uiWorkspace) uiWorkspaceService = null
      }, 'dsh-fleet: uiWorkspace')
    })
  } catch {}
  try {
    ctx.inject?.(['layout'], (scope) => {
      layoutService = scope.layout
      scope.effect?.(() => () => {
        if (layoutService === scope.layout) layoutService = null
      }, 'dsh-fleet: layout')
    })
  } catch {}
  const getUiWorkspace = () => uiWorkspaceService
  const getLayout = () => layoutService

  // Track 1: Per-session ACP ModelSelect / `/model` isolation, readonly blocks, and `/` commands
  installAcpModelBridge(ctx, acpStore, sdk)
  installAcpSlashTrigger(ctx, acpStore)

  // Track 3: Resource protocol (`dsh-resource://fleet/pane/<uid>`), Right-Sidebar companion, and shortcut
  installFleetResources(ctx, sdk)
  const companion = installRightSidebarCompanion({
    ctx,
    herdrStore,
    acpStore,
    getUiWorkspace,
    getLayout,
  })
  installFleetShortcut(ctx, () => companion.openInboxOrAttention())

  // M5 Real executable command listeners (`/fleet-import`, `/fleet-handoff`, `/fleet-engine`)
  try {
    ctx.on?.('command/executed', (sessionId, commandName, result) => {
      if (result?.kind !== 'success') return
      const binding = sessionId ? acpStore.getBinding(sessionId) : null
      if (commandName === 'fleet-import') {
        const m = String(result.text || '').match(/筛选：([^）]+)/)
        acpStore.openHistoryPicker({
          workspaceId: binding?.workspaceId || null,
          cwd: binding?.cwd || '',
          query: m?.[1]?.trim() || '',
        })
      } else if (commandName === 'fleet-handoff' && sessionId) {
        acpStore.openHandoffModal({ sessionId, cwd: binding?.cwd || '' })
      } else if (commandName === 'fleet-engine' && sessionId) {
        const m = String(result.text || '').match(/引擎指令：(\S+)/)
        const target = (m?.[1] || '').toLowerCase()
        if (!target) {
          acpStore.openHandoffModal({ sessionId, cwd: binding?.cwd || '' })
          return
        }
        const presets = acpStore.getSnapshot().presets || []
        const matched = presets.find((p) => p.installed && (p.id === target || p.family === target || p.id.startsWith(`${target}-`)))
        if (target === 'dsh' || target === 'native') {
          if (binding?.shared) {
            void sdk.switchSessionEngine(sessionId, { targetEngine: 'dsh-native' }).then((res) => {
              if (res?.binding) acpStore.upsertBinding(res.binding)
            }).catch(() => {})
          } else {
            getUiWorkspace()?.startSession?.(binding?.workspaceId || undefined)
          }
        } else if (matched) {
          if (!sessionId.startsWith('fleet-acp-')) {
            void sdk.switchSessionEngine(sessionId, { targetEngine: matched.id }).then((res) => {
              if (res?.binding) acpStore.upsertBinding(res.binding)
            }).catch(() => sdk.forkAcpSession({
              sourceSessionId: sessionId,
              targetPresetId: matched.id,
              workspaceId: binding?.workspaceId || null,
              cwd: binding?.cwd || '',
            }).then((res) => {
              if (res?.binding) {
                acpStore.upsertBinding(res.binding)
                getUiWorkspace()?.openSession?.(res.binding.sessionId)
              }
            }).catch(() => {}))
          } else {
            void sdk.forkAcpSession({
              sourceSessionId: sessionId,
              targetPresetId: matched.id,
              workspaceId: binding?.workspaceId || null,
              cwd: binding?.cwd || '',
            }).then((res) => {
              if (res?.binding) {
                acpStore.upsertBinding(res.binding)
                getUiWorkspace()?.openSession?.(res.binding.sessionId)
              }
            }).catch(() => {})
          }
        }
      }
    })
  } catch {}

  // Context menus: workspace import + sessionHeader handoff (non-colliding with native `/export`)
  try {
    ctx.inject?.(['contextMenus'], (scope) => {
      const menus = scope.contextMenus
      if (!menus || typeof menus.register !== 'function') return
      scope.effect?.(() => menus.register({
        id: 'dsh-fleet:import-history',
        target: 'workspace',
        order: 45,
        resolve(target) {
          return [{
            id: 'dsh-fleet:import-history-action',
            label: '导入历史对话…',
            separatorBefore: true,
            run() {
              acpStore.openHistoryPicker({
                workspaceId: target?.workspaceId || null,
                cwd: target?.path || '',
              })
            },
          }]
        },
      }), 'dsh-fleet: workspace import menu')

      scope.effect?.(() => menus.register({
        id: 'dsh-fleet:session-handoff',
        target: 'sessionHeader',
        order: 150,
        resolve({ sessionId }) {
          if (!sessionId) return []
          return [{
            id: 'dsh-fleet:session-handoff-action',
            label: '交接与便携导出…',
            separatorBefore: true,
            run() {
              const binding = acpStore.getBinding(sessionId)
              acpStore.openHandoffModal({ sessionId, cwd: binding?.cwd || '' })
            },
          }]
        },
      }), 'dsh-fleet: session header handoff menu')
    })
  } catch {}

  // UI Slots
  ctx.inject?.(['slots'], (scope) => {
    const EngineModelOption = createModelOptionsComponent({ acpStore, getUiWorkspace })
    const AcpHistoryPicker = createHistoryPickerComponent({ acpStore, getUiWorkspace })
    const AcpHandoffModal = createHandoffModalComponent({ acpStore, herdrStore, getUiWorkspace })
    const AcpInlineAlert = createInlineAlertComponent({ acpStore, getUiWorkspace })
    const AcpSessionLeading = createSidebarLeadingComponent({ acpStore })
    const AcpSessionTrailing = createSidebarTrailingComponent({ acpStore })
    const { FleetNeedsYouChip, AcpHeaderBadge } = createHeaderChipComponents({
      acpStore,
      herdrStore,
      onOpenAttention: () => companion.openInboxOrAttention(),
    })

    // Native sidebar.panellist contract: slot metadata supplies `label`, component renders ONLY the icon
    function PanelIcon({ size }) {
      useEffect(() => { ensureStyles() }, [])
      return <IconAgents size={size ?? 16} />
    }

    function MainPanel() {
      return (
        <SafeBoundary>
          <ExternalAgentsView
            herdrStore={herdrStore}
            acpStore={acpStore}
            getUiWorkspace={getUiWorkspace}
            onOpenInRightSidebar={(uid, tab) => companion.openPaneBesideConversation(uid, tab)}
          />
        </SafeBoundary>
      )
    }

    scope.effect?.(() => scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_KEY,
      order: 25,
      label: '外部 Agent',
    }, PanelIcon)), 'dsh-fleet: nav')

    scope.effect?.(() => scope.slots.inject('main', () => scope.slots.register({
      name: 'main',
      key: PANEL_KEY,
    }, MainPanel)), 'dsh-fleet: main')

    scope.effect?.(() => scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
      name: 'conversation.input.model.options',
      id: 'dsh-fleet-engine',
      order: 90,
    }, EngineModelOption)), 'dsh-fleet: model options')

    scope.effect?.(() => scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock',
      id: 'dsh-fleet-acp-alert',
      order: 20,
    }, AcpInlineAlert)), 'dsh-fleet: acp inline alert')

    scope.effect?.(() => scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay',
      id: 'dsh-fleet-history-picker',
      order: 60,
    }, AcpHistoryPicker)), 'dsh-fleet: history picker')

    scope.effect?.(() => scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay',
      id: 'dsh-fleet-handoff-modal',
      order: 65,
    }, AcpHandoffModal)), 'dsh-fleet: handoff modal')

    scope.effect?.(() => scope.slots.inject('sidebar.session.row.leading', () => scope.slots.register({
      name: 'sidebar.session.row.leading',
      id: 'dsh-fleet-acp-leading',
      order: 10,
    }, AcpSessionLeading)), 'dsh-fleet: session leading')

    scope.effect?.(() => scope.slots.inject('sidebar.session.row.trailing', () => scope.slots.register({
      name: 'sidebar.session.row.trailing',
      id: 'dsh-fleet-acp-trailing',
      order: 20,
    }, AcpSessionTrailing)), 'dsh-fleet: session trailing')

    scope.effect?.(() => scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
      name: 'conversation.session.header.actions',
      id: 'dsh-fleet-acp-badge',
      order: 30,
    }, AcpHeaderBadge)), 'dsh-fleet: header acp badge')

    scope.effect?.(() => scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
      name: 'conversation.session.header.actions',
      id: 'dsh-fleet-needs-you',
      order: 40,
    }, FleetNeedsYouChip)), 'dsh-fleet: header needs-you chip')
  })
}
