/**
 * LiveConsole — 实时运行 = 指挥台 (V26).
 *
 *   ┌ 舰队脉搏：需要你 · 运行中 · 刚完成 · 空闲 │ 本机 ▮▮▯ s101 ▮▯ │ 布局 [名册|拓扑|监看墙] ┐
 *   ├ 名册（需要你 → 刚完成 → 机器/工作区 → 可能卡住）│ AgentViewport（对话流/终端/Diff + 审批卡 + 回复）┤
 *
 * Selection is owned by the Fleet page (so 下一个待处理 and deep links keep working); everything else is local.
 * Keyboard (only when focus is not in an input): j/k or ↑/↓ move, Enter focuses the reply box, / focuses search,
 * Esc closes the topology drawer. A selection opens its viewport lease only after 250 ms, so scrolling with j/k
 * does not open a lease per row.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconLayoutGrid, IconNetwork, IconRows } from '../../ui/primitives/icons.jsx'
import { AgentViewport } from '../../ui/viewport/agent-viewport.jsx'
import { AgentRoster } from './agent-roster.jsx'
import { FleetPulse } from './fleet-pulse.jsx'
import { buildRoster, visibleOrder } from './roster-model.js'
import { WALL_MAX, WatchWall, suggestWall } from './watch-wall.jsx'

const LAYOUT_KEY = 'dsh-fleet:live-layout'
const WALL_KEY = 'dsh-fleet:watch-wall'
const COLLAPSE_KEY = 'dsh-fleet:roster-collapsed'
export const LIVE_LAYOUTS = Object.freeze([
  Object.freeze({ key: 'roster', label: '名册', Icon: IconRows }),
  Object.freeze({ key: 'topology', label: '拓扑', Icon: IconNetwork }),
  Object.freeze({ key: 'wall', label: '监看墙', Icon: IconLayoutGrid }),
])
const LAYOUT_KEYS = new Set(LIVE_LAYOUTS.map((layout) => layout.key))

function readJson(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)) } catch { /* private mode */ }
}

function isTyping(target) {
  const tag = String(target?.tagName ?? '').toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable === true
}

/**
 * @param {{
 *   panes: object[], summary: object, transport: object, seen: object, now: number, telemetry?: object,
 *   selectedId: string|null, onSelect: (id: string|null) => void, onMarkSeen: Function,
 *   onPinRight?: (id: string) => void, onHandoff?: (pane: object, text: string) => void,
 *   onOpenOfficialTerminal?: Function, onOpenDshFile?: Function,
 *   renderTopology?: (api: { onSelectPane: (id: string) => void }) => any, initialLayout?: string,
 * }} props
 */
export function LiveConsole({
  panes = [],
  summary,
  transport,
  seen = {},
  now = Date.now(),
  telemetry = null,
  selectedId = null,
  onSelect,
  onMarkSeen,
  onPinRight = null,
  onHandoff = null,
  onOpenOfficialTerminal = null,
  onOpenDshFile = null,
  renderTopology = null,
  initialLayout = null,
}) {
  const [layout, setLayoutState] = useState(() => {
    const saved = initialLayout ?? readJson(LAYOUT_KEY, 'roster')
    return LAYOUT_KEYS.has(saved) ? saved : 'roster'
  })
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(() => readJson(COLLAPSE_KEY, {}))
  const [wallIds, setWallIds] = useState(() => {
    const saved = readJson(WALL_KEY, [])
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string').slice(0, WALL_MAX) : []
  })
  const [drawerId, setDrawerId] = useState(null)
  const [focusSignal, setFocusSignal] = useState(0)
  const searchRef = useRef(null)

  useEffect(() => {
    if (initialLayout && LAYOUT_KEYS.has(initialLayout)) setLayoutState(initialLayout)
  }, [initialLayout])

  const setLayout = useCallback((next) => {
    if (!LAYOUT_KEYS.has(next)) return
    setLayoutState(next)
    writeJson(LAYOUT_KEY, next)
  }, [])

  const paneById = useMemo(() => new Map(panes.filter(Boolean).map((pane) => [pane.id, pane])), [panes])
  const roster = useMemo(() => buildRoster({ panes, seen, now, filter, query }), [panes, seen, now, filter, query])
  const order = useMemo(() => visibleOrder(roster, collapsed), [roster, collapsed])
  const lanes = useMemo(() => {
    const map = new Map()
    for (const lane of Array.isArray(telemetry?.lanes) ? telemetry.lanes : []) {
      if (lane?.paneId) map.set(lane.paneId, lane)
    }
    return map
  }, [telemetry?.lanes])

  // Keep a valid selection: the current one if it still exists, else the first agent that needs you.
  useEffect(() => {
    if (selectedId && paneById.has(selectedId)) return
    const first = roster.order[0] ?? null
    if (first !== selectedId) onSelect?.(first)
  }, [selectedId, paneById, roster.order, onSelect])

  // Wall ids that left the fleet are kept (the cell says so) until removed; persist edits.
  const updateWall = useCallback((next) => {
    const clean = [...new Set(next.filter(Boolean))].slice(0, WALL_MAX)
    setWallIds(clean)
    writeJson(WALL_KEY, clean)
  }, [])
  const toggleWall = useCallback((id) => {
    if (wallIds.includes(id)) updateWall(wallIds.filter((item) => item !== id))
    else updateWall([...wallIds, id].slice(-WALL_MAX))
  }, [wallIds, updateWall])
  useEffect(() => {
    if (layout === 'wall' && wallIds.length === 0 && roster.order.length > 0) {
      updateWall(suggestWall([], roster.order))
    }
  }, [layout, wallIds.length, roster.order, updateWall])

  const toggleCollapsed = useCallback((key) => {
    setCollapsed((prev) => {
      const section = roster.sections.find((item) => item.id === key)
      const current = prev[key] ?? (section?.defaultCollapsed === true)
      const next = { ...prev, [key]: !current }
      writeJson(COLLAPSE_KEY, next)
      return next
    })
  }, [roster.sections])

  const select = useCallback((id) => {
    onSelect?.(id)
    if (layout === 'topology') setDrawerId(id)
  }, [onSelect, layout])

  useEffect(() => {
    const doc = globalThis.document
    if (!doc) return undefined
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape' && drawerId) { setDrawerId(null); return }
      if (isTyping(event.target)) return
      if (event.key === '/') {
        event.preventDefault()
        searchRef.current?.focus?.()
        return
      }
      if (layout !== 'roster') return
      if (event.key === 'j' || event.key === 'ArrowDown' || event.key === 'k' || event.key === 'ArrowUp') {
        if (order.length === 0) return
        event.preventDefault()
        const step = event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1
        const index = order.indexOf(selectedId)
        const next = order[(index === -1 ? 0 : (index + step + order.length) % order.length)]
        onSelect?.(next)
        return
      }
      if (event.key === 'Enter' && selectedId) {
        event.preventDefault()
        setFocusSignal((n) => n + 1)
      }
    }
    doc.addEventListener('keydown', onKeyDown)
    return () => doc.removeEventListener('keydown', onKeyDown)
  }, [layout, order, selectedId, onSelect, drawerId])

  const selectedPane = selectedId ? (paneById.get(selectedId) ?? null) : null
  const drawerPane = drawerId ? (paneById.get(drawerId) ?? null) : null
  const viewportProps = {
    transport,
    seen,
    now,
    onMarkSeen,
    onPinRight,
    onHandoff,
    onOpenOfficialTerminal,
    onOpenDshFile,
  }

  return (
    <div className="fl-live" data-fleet-live-console="" data-live-layout={layout}>
      <FleetPulse
        summary={summary}
        panes={panes}
        layout={layout}
        layouts={LIVE_LAYOUTS}
        onLayout={setLayout}
        onFilterNeeds={() => { setLayout('roster'); setFilter('needs') }}
      />
      {layout === 'roster' && (
        <div className="fl-desk">
          <AgentRoster
            roster={roster}
            selectedId={selectedId}
            seen={seen}
            now={now}
            lanes={lanes}
            collapsed={collapsed}
            onToggle={toggleCollapsed}
            onSelect={select}
            filter={filter}
            onFilter={setFilter}
            query={query}
            onQuery={setQuery}
            searchRef={searchRef}
            wallIds={wallIds}
            onAddToWall={toggleWall}
          />
          <div className="fl-desk-detail">
            <AgentViewport
              pane={selectedPane}
              owner="live-detail"
              leaseDelayMs={250}
              focusSignal={focusSignal}
              {...viewportProps}
            />
          </div>
        </div>
      )}
      {layout === 'topology' && (
        <div className="fl-desk fl-desk--topology">
          <div className="fl-desk-canvas">
            {typeof renderTopology === 'function'
              ? renderTopology({ onSelectPane: (id) => select(typeof id === 'string' ? id : id?.id) })
              : <div className="fl-viewport-empty"><strong>拓扑不可用</strong></div>}
          </div>
          {drawerPane && (
            <div className="fl-desk-drawer" data-live-drawer="">
              <AgentViewport
                pane={drawerPane}
                owner="live-drawer"
                onClose={() => setDrawerId(null)}
                {...viewportProps}
              />
            </div>
          )}
        </div>
      )}
      {layout === 'wall' && (
        <WatchWall
          ids={wallIds}
          paneById={paneById}
          onRemove={(id) => updateWall(wallIds.filter((item) => item !== id))}
          onFocus={(id) => { onSelect?.(id); setLayout('roster') }}
          {...viewportProps}
        />
      )}
    </div>
  )
}
