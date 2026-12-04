/**
 * Fleet pulse — one quiet line above the command desk: the state counts that matter and a load bar per machine.
 * Everything BI-like (tokens, cost, cache, SSE, SSH mux) lives in 节点与引擎 → 诊断与用量.
 */
import { machineName } from './roster-model.js'

function MachineBar({ name, total, working, needs }) {
  const busy = total > 0 ? Math.min(1, (working + needs) / total) : 0
  return (
    <span className="fl-pulse-machine" title={`${name}：${total} 个 Agent，${working} 个运行中，${needs} 个需要你`}>
      <span className="fl-pulse-machine-name">{name}</span>
      <span className="fl-pulse-bar" aria-hidden="true">
        <span className="fl-pulse-bar-fill" data-needs={needs > 0 ? 'true' : 'false'} style={{ width: `${Math.round(busy * 100)}%` }} />
      </span>
      <span className="fl-pulse-machine-count">{total}</span>
    </span>
  )
}

/**
 * @param {{ summary: object, panes: object[], layout: string, onLayout: (l: string) => void,
 *   onFilterNeeds?: () => void, connected?: boolean }} props
 */
export function FleetPulse({ summary, panes = [], layout, onLayout, onFilterNeeds, layouts }) {
  const machines = new Map()
  for (const pane of panes) {
    if (!pane || pane.agent === null) continue
    const raw = pane.machine?.label ?? pane.machine ?? 'local'
    const key = typeof raw === 'string' && raw ? raw : 'local'
    const entry = machines.get(key) ?? { total: 0, working: 0, needs: 0 }
    entry.total += 1
    if (pane.status === 'working') entry.working += 1
    if (pane.status === 'blocked' || (pane.pendingPermission && typeof pane.pendingPermission === 'object')) entry.needs += 1
    machines.set(key, entry)
  }
  const ordered = [...machines.entries()].sort(([a], [b]) => (a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b)))
  return (
    <div className="fl-pulse" data-fleet-pulse="">
      <button type="button" className="fl-pulse-stat" data-tone={summary.needsYou > 0 ? 'needs-you' : 'calm'} onClick={onFilterNeeds} title="只看需要你处理的 Agent">
        <span className="fl-pulse-dot" />需要你 {summary.needsYou}
      </button>
      <span className="fl-pulse-stat" data-tone="working"><span className="fl-pulse-dot" />运行中 {summary.working + summary.stalled}</span>
      <span className="fl-pulse-stat" data-tone="unread"><span className="fl-pulse-dot" />刚完成 {summary.unread}</span>
      <span className="fl-pulse-stat" data-tone="idle"><span className="fl-pulse-dot" />空闲 {summary.idle + summary.done}</span>
      <span className="fl-pulse-sep" aria-hidden="true" />
      <span className="fl-pulse-machines">
        {ordered.map(([key, entry]) => <MachineBar key={key} name={machineName(key)} {...entry} />)}
      </span>
      <span className="fl-pulse-layout" role="tablist" aria-label="布局">
        {layouts.map(({ key, label, Icon }) => (
          <button key={key} type="button" role="tab" aria-selected={layout === key} data-live-layout={key} onClick={() => onLayout(key)} title={label}>
            <Icon size={12} />
            <span>{label}</span>
          </button>
        ))}
      </span>
    </div>
  )
}
