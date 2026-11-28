import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFleetSelector, usePane, usePaneIds, useCapabilities } from '../../../state/hooks.js'
import { attentionGroup, ATTENTION_GROUPS, sortByAttention } from '../../../../shared/fleet/attention.js'
import { createFleetApiClient } from '../../../sdk/fleet-api-client.js'
import { archiveActionPlan, highlightParts, locateLivePane, matchesRosterQuery, parseRosterQuery, ROSTER_PAGE_SIZE, ROSTER_TAB_LABELS, ROSTER_TABS, shouldVirtualizeRows, virtualRows } from './model.js'
import { paneDisplayTitle } from '../../../ui/primitives/hover-card.jsx'

const api = createFleetApiClient()
function Highlight({ value, query }) { return <>{highlightParts(value, query).map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</> }
const LiveRow = memo(function LiveRow({ id, query, selectedId, onSelect }) {
  const pane = usePane(id)
  if (!pane) return null
  const label = paneDisplayTitle(pane)
  const statusClass = pane.status ? ' wb-roster-status--' + pane.status : ''
  return <button type="button" className={selectedId === id ? 'wb-roster-row is-selected' : 'wb-roster-row'} onClick={() => onSelect?.(id)} data-pane-id={id}><span className={'wb-roster-status' + statusClass} aria-hidden="true" /><span className="wb-roster-row-copy"><strong><Highlight value={label} query={query} /></strong><small>{pane.agent?.display || pane.agent?.kind || '终端'} · {pane.workspaceLabel || pane.cwd || '本机'}</small></span></button>
})
function ArchiveRow({ session, query, panes, capabilities, onLocate, onAction }) {
  const live = locateLivePane(session, panes)
  const resume = archiveActionPlan('resume', session, capabilities)
  const label = session.title || session.summary || session.id
  return <article className="wb-roster-row wb-roster-archive-row" data-session-id={session.id}><span className="wb-roster-status wb-roster-status--history" aria-hidden="true" /><span className="wb-roster-row-copy"><strong><Highlight value={label} query={query} /></strong><small>{session.agent || '未知 Agent'} · {session.project || session.cwd || '归档会话'}</small></span><span className="wb-roster-row-actions">{live ? <button type="button" onClick={() => onLocate?.(live)}>定位</button> : null}<button type="button" disabled={!resume.enabled} title={resume.enabled ? '先预览再确认' : resume.reason} onClick={() => onAction?.('resume', session, resume)}>Resume</button><button type="button" onClick={() => onAction?.('fork', session, archiveActionPlan('fork', session, capabilities))}>Fork</button></span></article>
}
export function RosterWorkbench({ selectedId = null, onSelect, onNavigate, sessionsApi = api.sessions, capabilities: capabilityProp, panes: paneProp, attentionPanes = null }) {
  const [tab, setTab] = useState('live')
  const [query, setQuery] = useState('')
  const [history, setHistory] = useState([])
  const [historyState, setHistoryState] = useState({ loading: false, nextCursor: null, error: null })
  const searchRef = useRef(null)
  const queryRef = useRef(query)
  queryRef.current = query
  const paneIds = usePaneIds()
  const capabilities = capabilityProp || useCapabilities() || {}
  const panesFromStore = useFleetSelector((snapshot) => [...(snapshot?.panes?.values?.() ?? [])])
  const panes = paneProp || panesFromStore
  const live = Array.isArray(panes) ? panes : []
  const attention = attentionPanes || sortByAttention(live.filter((pane) => attentionGroup(pane, { now: Date.now(), seen: {} }) <= ATTENTION_GROUPS.stalled), { now: Date.now(), seen: {} })
  const parsed = useMemo(() => parseRosterQuery(query), [query])
  const liveRows = useMemo(() => live.filter((pane) => matchesRosterQuery(pane, parsed)), [live, parsed])
  const attentionRows = useMemo(() => attention.filter((pane) => matchesRosterQuery(pane, parsed)), [attention, parsed])
  const visible = tab === 'live' ? virtualRows(liveRows) : tab === 'attention' ? virtualRows(attentionRows) : { rows: history, virtualized: shouldVirtualizeRows(history.length), offset: 0, total: history.length }
  const loadHistory = useCallback(async ({ cursor = null, replace = false, signal } = {}) => {
    if (capabilities['sessions.fts'] !== true) { setHistoryState({ loading: false, nextCursor: null, error: 'sessions.fts-unavailable' }); return }
    setHistoryState((current) => ({ ...current, loading: true, error: null }))
    const result = await sessionsApi.search?.({ q: queryRef.current, cursor, limit: ROSTER_PAGE_SIZE, signal })
    if (signal?.aborted) return
    const items = result?.items || result?.sessions || []
    setHistory((current) => replace ? items : [...current, ...items])
    setHistoryState({ loading: false, nextCursor: result?.nextCursor ?? result?.cursor ?? null, error: result?.ok === false ? result.reason : null })
  }, [capabilities, sessionsApi])
  useEffect(() => { if (tab !== 'history') return undefined; const controller = new AbortController(); const timer = setTimeout(() => void loadHistory({ replace: true, signal: controller.signal }), 120); return () => { clearTimeout(timer); controller.abort() } }, [tab, query, loadHistory])
  useEffect(() => { const onKeyDown = (event) => { if (event.key === '/' && !['INPUT', 'TEXTAREA'].includes(event.target?.tagName)) { event.preventDefault(); searchRef.current?.focus() }; if (event.key === 'Escape' && document.activeElement === searchRef.current) { if (queryRef.current) setQuery(''); else searchRef.current?.blur() } }; document.addEventListener('keydown', onKeyDown); return () => document.removeEventListener('keydown', onKeyDown) }, [])
  const onArchiveAction = async (action, session, plan) => { if (!plan?.enabled) return; const preview = action === 'resume' ? await sessionsApi.resume?.(session.id, plan.dryRun) : await sessionsApi.fork?.(session.id, plan.dryRun); if (preview?.ok === false) return; const confirmed = action === 'resume' ? await sessionsApi.resume?.(session.id, plan.confirm) : await sessionsApi.fork?.(session.id, plan.confirm); if (confirmed?.ok !== false) setHistory((current) => current.map((item) => item.id === session.id ? { ...item, lastAction: action } : item)) }
  return <aside className="wb-roster" aria-label="会话列表"><header className="wb-roster-header"><div className="wb-roster-title">会话</div><input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索 · / 聚焦" aria-label="搜索会话" /></header><nav className="wb-roster-tabs" aria-label="会话范围">{ROSTER_TABS.map((name) => <button key={name} type="button" className={tab === name ? 'is-active' : ''} onClick={() => setTab(name)}>{ROSTER_TAB_LABELS[name]}</button>)}</nav><div className="wb-roster-list" data-virtualized={visible.virtualized ? 'true' : 'false'}>{tab === 'history' && capabilities['sessions.fts'] !== true ? <p className="wb-roster-empty">历史检索暂不可用</p> : visible.rows.length === 0 ? <p className="wb-roster-empty">暂无会话</p> : visible.rows.map((item) => tab === 'history' ? <ArchiveRow key={item.id} session={item} query={query} panes={live} capabilities={capabilities} onLocate={(pane) => onNavigate?.({ view: 'workbench', paneId: pane.id })} onAction={onArchiveAction} /> : <LiveRow key={item.id} id={item.id} query={query} selectedId={selectedId} onSelect={onSelect} />)}</div>{tab === 'history' && historyState.nextCursor ? <button type="button" className="wb-roster-load-more" disabled={historyState.loading} onClick={() => void loadHistory({ cursor: historyState.nextCursor })}>加载更多</button> : null}</aside>
}
