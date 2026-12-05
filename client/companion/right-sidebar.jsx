/**
 * DSH Right-Sidebar Light Companion (strictly 2 on-demand tab types):
 * 1. `fleet-pane`: single external agent viewport (reuses `<AgentViewport mode="compact" />`)
 * 2. `fleet-inbox`: "Agent 收件箱" (unified attention queue from `shared/attention.js`)
 */
import React, { useEffect, useMemo } from 'react'
import { classifyAgent, sortAgents, summarizeAttention } from '../../shared/attention.js'
import { useHerdrState } from '../herdr/store.js'
import { ensureStyles, IconAgents, IconEngine, IconRefresh, SafeBoundary } from '../ui/primitives.jsx'
import { AgentViewport } from '../ui/viewport.jsx'
import { buildFleetPaneAddress, parseFleetPaneAddress } from './resources.js'

const PANE_TAB_ID = 'dsh-fleet.pane'
const INBOX_TAB_ID = 'dsh-fleet.inbox'

export function installRightSidebarCompanion({
  ctx,
  herdrStore,
  acpStore,
  getUiWorkspace,
  getLayout,
  onSidebarRightReady,
}) {
  let sidebarRightRef = null

  try {
    ctx.inject?.(['sidebarRight'], (scope) => {
      sidebarRightRef = scope.sidebarRight
      onSidebarRightReady?.(sidebarRightRef)
      scope.effect?.(() => () => {
        if (sidebarRightRef === scope.sidebarRight) {
          sidebarRightRef = null
          onSidebarRightReady?.(null)
        }
      }, 'dsh-fleet: sidebarRight ref')
    })
  } catch {}

  try {
    ctx.inject?.(['sidebarRightTabs'], (scope) => {
      const reg = scope.sidebarRightTabs
      if (!reg || typeof reg.register !== 'function') return

      scope.effect?.(() => reg.register({
        id: PANE_TAB_ID,
        kind: 'fleet-pane',
        priority: 'extension',
        patterns: ['dsh-resource://fleet/pane/**'],
        canOpen: (address) => Boolean(parseFleetPaneAddress(address)),
        title: (address) => {
          const parsed = parseFleetPaneAddress(address)
          if (!parsed) return '外部 Agent'
          const found = herdrStore.getSnapshot().agents.find((a) => a.uid === parsed.uid)
          return found?.title || parsed.uid
        },
      }), 'dsh-fleet: tab def pane')

      scope.effect?.(() => reg.register({
        id: INBOX_TAB_ID,
        kind: 'fleet-inbox',
        priority: 'extension',
        keepMounted: true,
        title: () => 'Agent 收件箱',
        guide: [{
          id: 'fleet-inbox',
          order: 60,
          title: () => 'Agent 收件箱',
          description: () => '查看需要你确认或正在运行的外部 Agent',
          icon: IconAgents,
        }],
      }), 'dsh-fleet: tab def inbox')
    })
  } catch {}

  try {
    ctx.inject?.(['slots'], (scope) => {
      function FleetPaneTabBody({ useTabInfo }) {
        const info = typeof useTabInfo === 'function' ? useTabInfo() : null
        const snap = useHerdrState(herdrStore)
        const address = info?.tab?.navigation?.address || info?.tab?.contentId || ''
        const parsed = useMemo(() => parseFleetPaneAddress(address), [address])
        const meta = useMemo(
          () => (parsed ? snap.agents.find((a) => a.uid === parsed.uid) || null : null),
          [snap.agents, parsed],
        )

        useEffect(() => { ensureStyles() }, [])

        if (!parsed) {
          return (
            <div className="df-root">
              <div className="df-empty">无效的外部 Agent 地址</div>
            </div>
          )
        }

        return (
          <SafeBoundary>
            <div className="df-root">
              <AgentViewport
                uid={parsed.uid}
                agentMeta={meta}
                writePolicy={snap.writePolicy}
                sdk={herdrStore.sdk}
                mode="compact"
                initialTab={parsed.tab}
                onImportToDsh={async (uid) => {
                  const res = await herdrStore.sdk.importHerdrToDsh({ uid })
                  if (res?.binding) {
                    acpStore?.upsertBinding?.(res.binding)
                    getUiWorkspace?.()?.openSession?.(res.binding.sessionId)
                  }
                }}
                onStartDshSession={(prompt) => getUiWorkspace?.()?.startSession?.(undefined, { prompt, whenDraftExists: 'append' })}
                onMarkSeen={(uid, seq) => herdrStore.markSeen(uid, seq)}
              />
            </div>
          </SafeBoundary>
        )
      }

      function FleetPaneTabTitle({ useTabInfo }) {
        const info = typeof useTabInfo === 'function' ? useTabInfo() : null
        const snap = useHerdrState(herdrStore)
        const address = info?.tab?.navigation?.address || info?.tab?.contentId || ''
        const parsed = parseFleetPaneAddress(address)
        const found = parsed ? snap.agents.find((a) => a.uid === parsed.uid) : null
        const kind = classifyAgent(found, snap.seenMap)
        return (
          <span className="df-tab-title">
            <span className={`df-status-dot df-status-dot--${kind}`} />
            <span>{found?.title || parsed?.uid || '外部 Agent'}</span>
          </span>
        )
      }

      function FleetInboxTabBody({ useTabInfo }) {
        const info = typeof useTabInfo === 'function' ? useTabInfo() : null
        const snap = useHerdrState(herdrStore)

        useEffect(() => {
          ensureStyles()
          void herdrStore.refresh()
        }, [])

        const summary = useMemo(() => summarizeAttention(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])
        const sorted = useMemo(() => sortAgents(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])

        function openInRight(agent) {
          herdrStore.selectAgent(agent.uid)
          const addr = buildFleetPaneAddress(agent.uid, 'stream')
          if (info?.tab?.actions?.openResource) {
            info.tab.actions.openResource(addr)
          } else {
            sidebarRightRef?.openResource?.(addr)
          }
        }

        return (
          <SafeBoundary>
            <div className="df-root df-inbox">
              <div className="df-inbox-head">
                <div className="df-title">
                  <span>Agent 收件箱</span>
                  {summary.needsYou > 0 && <span className="df-badge df-badge--warn">{summary.needsYou} 待确认</span>}
                  {summary.running > 0 && <span className="df-badge df-badge--ok">{summary.running} 运行中</span>}
                </div>
                <div className="df-head-actions">
                  <button type="button" className="df-icon-btn" title="刷新" onClick={() => void herdrStore.refresh()}>
                    <IconRefresh size={13} />
                  </button>
                  <button type="button" className="df-btn" onClick={() => getLayout?.()?.selectPanel?.('fleet')}>
                    完整工作台
                  </button>
                </div>
              </div>

              <div className="df-roster-list">
                {sorted.length === 0 ? (
                  <div className="df-empty">
                    <strong>当前无活跃外部 Agent</strong>
                    <span>在 Herdr 本机或 SSH 远程主机运行 Agent 后会自动显示</span>
                  </div>
                ) : (
                  sorted.map((agent) => {
                    const kind = classifyAgent(agent, snap.seenMap)
                    return (
                      <button
                        key={agent.uid}
                        type="button"
                        className="df-roster-item"
                        onClick={() => openInRight(agent)}
                      >
                        <div className="df-roster-item-top">
                          <span className={`df-status-dot df-status-dot--${kind}`} />
                          <IconEngine family={agent.family} size={13} />
                          <span className="df-roster-item-title">{agent.title}</span>
                          <span className="df-row-tag">{agent.machineLabel}</span>
                        </div>
                        <div className="df-roster-item-sub">
                          <span>{agent.workspaceName || agent.paneId}</span>
                          {kind === 'needs-you' && <span className="df-tag-warn">需要你</span>}
                          {kind === 'unread-done' && <span className="df-tag-ok">新完成</span>}
                          {kind === 'running' && <span className="df-tag-ok">运行中</span>}
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </div>
          </SafeBoundary>
        )
      }

      scope.effect?.(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab',
        key: PANE_TAB_ID,
      }, FleetPaneTabBody)), 'dsh-fleet: right tab pane')

      scope.effect?.(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: PANE_TAB_ID,
      }, FleetPaneTabTitle)), 'dsh-fleet: right tab pane title')

      scope.effect?.(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab',
        key: INBOX_TAB_ID,
      }, FleetInboxTabBody)), 'dsh-fleet: right tab inbox')
    })
  } catch {}

  function openPaneBesideConversation(uid, tab = 'stream') {
    const sr = sidebarRightRef
    const addr = buildFleetPaneAddress(uid, tab)
    const mountedSession = sr?.mounted?.getSnapshot?.()
    if (sr && mountedSession) {
      sr.openResource(addr)
      return true
    }
    // Switch back to conversation panel first, then open right-sidebar tab once mounted
    const layout = getLayout?.()
    if (layout?.selectPanel && sr) {
      layout.selectPanel('conversation')
      setTimeout(() => {
        try {
          if (sr.mounted?.getSnapshot?.()) sr.openResource(addr)
        } catch {}
      }, 150)
      return true
    }
    return false
  }

  function openInboxOrAttention() {
    const snap = herdrStore.getSnapshot()
    const sorted = sortAgents(snap.agents, snap.seenMap)
    const firstNeedsYou = sorted.find((a) => classifyAgent(a, snap.seenMap) === 'needs-you')
    const sr = sidebarRightRef
    const mountedSession = sr?.mounted?.getSnapshot?.()

    if (sr && mountedSession) {
      if (firstNeedsYou) {
        sr.openResource(buildFleetPaneAddress(firstNeedsYou.uid, 'stream'))
      } else {
        sr.openTab('fleet-inbox')
      }
      return
    }
    if (firstNeedsYou) herdrStore.selectAgent(firstNeedsYou.uid)
    getLayout?.()?.selectPanel?.('fleet')
  }

  return { openPaneBesideConversation, openInboxOrAttention }
}
