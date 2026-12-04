/**
 * AgentRoster — the left column of 指挥台: who needs you first, then every agent by machine → workspace, each row with
 * a one-line live summary and a 60-minute status swimlane. Click = 查看 (select; the detail pane opens the viewport).
 */
import { useEffect, useMemo, useRef } from 'react'
import { AgentGlyph, IconChevronDown, IconSearch } from '../../ui/primitives/icons.jsx'
import { paneDisplayTitle } from '../../ui/primitives/hover-card.jsx'
import { formatSince, paneStateLabel } from '../../ui/viewport/agent-viewport.jsx'
import { laneSegments } from './roster-model.js'

const STATUS_WORD = { working: '运行中', blocked: '需要你', done: '已完成', idle: '空闲', unknown: '未知' }

function Swimlane({ lane, now }) {
  const segments = useMemo(() => laneSegments(lane, { now }), [lane, now])
  if (segments.length === 0) return <span className="fl-lane fl-lane--empty" aria-hidden="true" />
  return (
    <span className="fl-lane" role="img" aria-label="最近 60 分钟状态">
      {segments.map((segment) => (
        <span
          key={`${segment.from}-${segment.status}`}
          className="fl-lane-seg"
          data-status={segment.status}
          style={{ left: `${(segment.left * 100).toFixed(2)}%`, width: `${Math.max(segment.width * 100, 0.6).toFixed(2)}%` }}
          title={`${STATUS_WORD[segment.status] ?? segment.status} · ${formatSince(segment.to - segment.from) || '不到 1 分钟'}`}
        />
      ))}
    </span>
  )
}

function RosterRow({ pane, selected, seen, now, lane, onSelect, onAddToWall, inWall }) {
  const state = paneStateLabel(pane, { seen, now })
  const title = paneDisplayTitle(pane)
  const summary = typeof pane.summary === 'string' && pane.summary.trim() ? pane.summary.trim() : (pane.taskBrief || '')
  const since = Number.isFinite(pane.stateSince) ? formatSince(now - pane.stateSince) : ''
  const ref = useRef(null)
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])
  return (
    <div
      ref={ref}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      className={`fl-roster-row${selected ? ' is-selected' : ''}`}
      data-roster-pane={pane.id}
      data-state={state.key}
      onClick={() => onSelect(pane.id)}
    >
      <span className="fl-roster-dot" data-state={state.key} aria-label={state.label} />
      <AgentGlyph kind={pane.agent?.kind} isRemote={Boolean(pane.isRemote)} size={13} />
      <span className="fl-roster-main">
        <span className="fl-roster-title" title={title}>{title}</span>
        {summary && <span className="fl-roster-summary" title={summary}>{summary}</span>}
      </span>
      <span className="fl-roster-side">
        <span className="fl-roster-since">{state.key === 'needs-you' ? state.label : since}</span>
        <Swimlane lane={lane} now={now} />
      </span>
      {typeof onAddToWall === 'function' && (
        <button
          type="button"
          className="fl-roster-wall"
          data-roster-wall={inWall ? 'in' : 'out'}
          title={inWall ? '已在监看墙' : '加入监看墙'}
          aria-label={inWall ? '已在监看墙' : '加入监看墙'}
          onClick={(event) => { event.stopPropagation(); onAddToWall(pane.id) }}
        >
          {inWall ? '已上墙' : '上墙'}
        </button>
      )}
    </div>
  )
}

/**
 * @param {{ roster: object, selectedId: string|null, seen: object, now: number, lanes: Map<string, object>,
 *   collapsed: object, onToggle: (key: string) => void, onSelect: (id: string) => void, filter: string,
 *   onFilter: (f: string) => void, query: string, onQuery: (q: string) => void, searchRef?: object,
 *   wallIds?: string[], onAddToWall?: (id: string) => void }} props
 */
export function AgentRoster({
  roster, selectedId, seen, now, lanes, collapsed, onToggle, onSelect,
  filter, onFilter, query, onQuery, searchRef, wallIds = [], onAddToWall,
}) {
  const counts = roster.counts
  return (
    <aside className="fl-roster" aria-label="Agent 名册">
      <div className="fl-roster-tools">
        <label className="fl-roster-search">
          <IconSearch size={12} />
          <input
            ref={searchRef}
            value={query}
            placeholder="搜索 Agent、工作区、分支…"
            aria-label="搜索 Agent"
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') { onQuery(''); event.currentTarget.blur() } }}
          />
        </label>
        <div className="fl-roster-filters" role="tablist" aria-label="筛选">
          {[
            ['needs', `需要你 ${counts.needs + counts.unread}`],
            ['working', `运行中 ${counts.working + counts.stalled}`],
            ['all', `全部 ${counts.all}`],
          ].map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={filter === key} data-roster-filter={key} onClick={() => onFilter(key)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="fl-roster-list" role="listbox" aria-label="Agent 列表">
        {roster.sections.length === 0 && (
          <div className="fl-roster-empty">
            {query ? `没有匹配「${query}」的 Agent` : (filter === 'needs' ? '现在没有需要你处理的 Agent' : '还没有运行中的 Agent')}
          </div>
        )}
        {roster.sections.map((section) => {
          const sectionCollapsed = collapsed[section.id] ?? section.defaultCollapsed === true
          return (
            <section key={section.id} className="fl-roster-section" data-roster-section={section.tone}>
              <button
                type="button"
                className="fl-roster-section-head"
                aria-expanded={!sectionCollapsed}
                disabled={!section.collapsible}
                onClick={() => section.collapsible && onToggle(section.id)}
              >
                {section.collapsible && <IconChevronDown size={11} className={sectionCollapsed ? 'is-collapsed' : ''} />}
                <span>{section.title}</span>
                <span className="fl-roster-count">{section.panes.length}</span>
              </button>
              {!sectionCollapsed && (Array.isArray(section.groups)
                ? section.groups.map((group) => {
                  const groupKey = `${section.id}/${group.name}`
                  const groupCollapsed = collapsed[groupKey] === true
                  return (
                    <div key={groupKey} className="fl-roster-group">
                      <button type="button" className="fl-roster-group-head" aria-expanded={!groupCollapsed} onClick={() => onToggle(groupKey)}>
                        <IconChevronDown size={10} className={groupCollapsed ? 'is-collapsed' : ''} />
                        <span>{group.name}</span>
                        <span className="fl-roster-count">{group.panes.length}</span>
                      </button>
                      {!groupCollapsed && group.panes.map((pane) => (
                        <RosterRow key={pane.id} pane={pane} selected={pane.id === selectedId} seen={seen} now={now} lane={lanes.get(pane.id)} onSelect={onSelect} onAddToWall={onAddToWall} inWall={wallIds.includes(pane.id)} />
                      ))}
                    </div>
                  )
                })
                : section.panes.map((pane) => (
                  <RosterRow key={pane.id} pane={pane} selected={pane.id === selectedId} seen={seen} now={now} lane={lanes.get(pane.id)} onSelect={onSelect} onAddToWall={onAddToWall} inWall={wallIds.includes(pane.id)} />
                )))}
            </section>
          )
        })}
        {roster.shells > 0 && <div className="fl-roster-foot">另有 {roster.shells} 个普通终端未列出</div>}
      </div>
    </aside>
  )
}
