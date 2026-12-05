/**
 * dsh-fleet v0.2 client entry.
 * Exports strictly `{ inject, apply }` as a clean DSH web plugin.
 */
import React, { useEffect } from 'react'
import { createHistoryPickerComponent } from './acp/history-picker.jsx'
import { createInlineAlertComponent } from './acp/inline-alert.jsx'
import { installAcpModelBridge } from './acp/model-bridge.js'
import { createModelOptionsComponent } from './acp/model-options.jsx'
import { createSidebarLeadingComponent, createSidebarTrailingComponent } from './acp/sidebar-decorations.jsx'
import { installAcpSlashTrigger } from './acp/slash-trigger.js'
import { createAcpStore } from './acp/store.js'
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
  try {
    ctx.inject?.(['uiWorkspace'], (scope) => {
      uiWorkspaceService = scope.uiWorkspace
      scope.effect?.(() => () => {
        if (uiWorkspaceService === scope.uiWorkspace) uiWorkspaceService = null
      }, 'dsh-fleet: uiWorkspace')
    })
  } catch {}
  const getUiWorkspace = () => uiWorkspaceService

  // Per-session ACP ModelSelect / `/model` isolation & readonly composer blocks
  installAcpModelBridge(ctx, acpStore, sdk)

  // Native `/` slash-command trigger for ACP sessions
  installAcpSlashTrigger(ctx, acpStore)

  // Workspace context menu: 「导入历史对话…」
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
    })
  } catch {}

  // UI Slots
  ctx.inject?.(['slots'], (scope) => {
    const EngineModelOption = createModelOptionsComponent({ acpStore, getUiWorkspace })
    const AcpHistoryPicker = createHistoryPickerComponent({ acpStore, getUiWorkspace })
    const AcpInlineAlert = createInlineAlertComponent({ acpStore, getUiWorkspace })
    const AcpSessionLeading = createSidebarLeadingComponent({ acpStore })
    const AcpSessionTrailing = createSidebarTrailingComponent({ acpStore })

    // Native sidebar.panellist contract: slot supplies `label`, component renders ONLY the icon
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
  })
}
