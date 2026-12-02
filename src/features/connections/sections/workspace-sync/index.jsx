import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconAlert,
  IconBolt,
  IconCacheHit,
  IconEye,
  IconGauge,
  IconQueue,
  IconRefresh,
  IconShield,
  IconSpinner,
  IconTile,
  IconTrash,
} from '../../../../ui/primitives/icons.jsx'
import { AppleSelect } from '../../../../ui/primitives/apple-select.jsx'
import { DshSwitch } from '../../../../ui/dsh-bridge.jsx'
import { setEngineSyncToggle } from '../../../../bridge/fleet-bridge-store.js'
import { connectionClient } from '../../api.js'
import { WorkspaceManager } from './workspace-manager.jsx'

const SYNC_MODES = [
  { value: 'active-24h', label: '仅活跃 24h' },
  { value: 'whitelist', label: '白名单' },
  { value: 'all', label: '全部' },
]
const ENGINE_FILTERS = [
  { value: 'all', label: '全部引擎' },
  { value: 'dsh', label: 'DSH' },
  { value: 'herdr', label: 'Herdr' },
  { value: 'acp', label: 'ACP' },
]

const EMPTY = {
  enabled: true,
  syncMode: 'active-24h',
  hideShells: true,
  hideDormantHours: 24,
  engineFilter: 'all',
  activeOnly: false,
  syncAcp: true,
  syncHerdr: true,
  hiddenWorkspaces: [],
  hiddenSessions: [],
  includedWorkspaces: [],
}

function SyncEngineSwitch({ label, checked, onChange, testId }) {
  const fallback = (
    <input
      type="checkbox"
      checked={checked}
      aria-label={label}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
  return (
    <label
      className="connections-checkbox"
      data-sync-switch={testId}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
    >
      <DshSwitch
        checked={checked}
        onCheckedChange={(next) => onChange(Boolean(next))}
        onChange={(next) => onChange(typeof next === 'boolean' ? next : Boolean(next?.target?.checked))}
        aria-label={label}
        fallback={fallback}
      />
      <span>{label}</span>
    </label>
  )
}
const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function resolveCleanupCount(numField, arrField) {
  if (typeof numField === 'number' && Number.isFinite(numField)) return Math.max(0, numField)
  if (typeof numField === 'string' && numField.trim() !== '' && Number.isFinite(Number(numField))) {
    return Math.max(0, Number(numField))
  }
  if (Array.isArray(arrField)) return arrField.length
  if (typeof arrField === 'number' && Number.isFinite(arrField)) return Math.max(0, arrField)
  if (typeof arrField === 'string' && arrField.trim() !== '' && Number.isFinite(Number(arrField))) {
    return Math.max(0, Number(arrField))
  }
  return 0
}

export function extractCleanupCounts(res) {
  if (!res || typeof res !== 'object') return { deletedWorkspaces: 0, archivedSessions: 0 }
  const deletedWorkspaces = resolveCleanupCount(
    res.removedCount ?? res.deletedWorkspaces,
    res.removedWorkspaces,
  )
  const archivedSessions = resolveCleanupCount(
    res.archivedCount ?? res.cleanedSessions,
    res.archivedSessions,
  )
  return { deletedWorkspaces, archivedSessions }
}

export function summarizeSyncDiagnostics(diagnostics = null) {
  const cacheStats = diagnostics?.cacheStats ?? diagnostics?.cache ?? null
  const schedulerStats = diagnostics?.schedulerStats ?? diagnostics?.scheduler ?? null

  let hitRatePct = null
  let savedSpawns = 0
  if (cacheStats && typeof cacheStats === 'object') {
    const hits = finite(cacheStats.hits) ? Math.max(0, cacheStats.hits) : 0
    const stale = finite(cacheStats.staleHits) ? Math.max(0, cacheStats.staleHits) : 0
    const coalesced = finite(cacheStats.coalesced) ? Math.max(0, cacheStats.coalesced) : 0
    const misses = finite(cacheStats.misses) ? Math.max(0, cacheStats.misses) : 0
    const total = hits + stale + coalesced + misses
    savedSpawns = finite(cacheStats.savedLoads)
      ? Math.max(0, Math.round(cacheStats.savedLoads))
      : finite(cacheStats.savedSpawns)
        ? Math.max(0, Math.round(cacheStats.savedSpawns))
        : hits + stale + coalesced
    if (finite(cacheStats.hitRate)) {
      hitRatePct = Math.round((cacheStats.hitRate <= 1 ? cacheStats.hitRate * 100 : cacheStats.hitRate) * 10) / 10
    } else if (total > 0) {
      hitRatePct = Math.round(((hits + stale + coalesced) / total) * 1000) / 10
    }
  }

  let activeSlots = 0
  let capacitySlots = 0
  let laneCount = 0
  const laneEntries = schedulerStats?.lanes
    ? (Array.isArray(schedulerStats.lanes) ? schedulerStats.lanes : Object.values(schedulerStats.lanes))
    : []
  for (const lane of laneEntries) {
    if (!lane || typeof lane !== 'object') continue
    laneCount += 1
    activeSlots += finite(lane.active) ? Math.max(0, lane.active) : 0
    capacitySlots += finite(lane.maxConcurrency ?? lane.capacity)
      ? Math.max(0, lane.maxConcurrency ?? lane.capacity)
      : 0
  }

  return {
    hitRatePct,
    savedSpawns,
    activeSlots,
    capacitySlots,
    laneCount,
    openCircuits: Array.isArray(schedulerStats?.openCircuits) ? schedulerStats.openCircuits.length : 0,
  }
}

export function WorkspaceSyncSection({
  prefs = null,
  onLoad = null,
  onSave = null,
  onUnhide = null,
  onCleanup = null,
  diagnostics: externalDiagnostics = null,
  onClearCache = null,
  onRefreshDiagnostics = null,
  api: externalApi = null,
  transport = null,
  baseUrl = '',
}) {
  const [draft, setDraft] = useState({ ...EMPTY, ...(prefs || {}) })
  const [busy, setBusy] = useState(false)
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupFeedback, setCleanupFeedback] = useState('')
  const [cleanupError, setCleanupError] = useState('')
  const [liveDiagnostics, setLiveDiagnostics] = useState(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagStatus, setDiagStatus] = useState('')
  const [catalogData, setCatalogData] = useState({ workspaceCatalog: null, bindings: [] })

  const api = useMemo(() => {
    if (externalApi && typeof externalApi === 'object') return externalApi
    try {
      return connectionClient({ transport, baseUrl })
    } catch {
      return null
    }
  }, [externalApi, transport, baseUrl])

  const loadCatalog = useCallback(async () => {
    const fn = api?.workspaceSync?.getBindings
    if (typeof fn !== 'function') return
    try {
      const res = await fn()
      if (res && res.ok !== false) {
        setCatalogData({
          workspaceCatalog: Array.isArray(res.workspaceCatalog) ? res.workspaceCatalog : null,
          bindings: Array.isArray(res.bindings) ? res.bindings : [],
        })
      }
    } catch { /* ignore when backend bindings endpoint is unavailable */ }
  }, [api])

  useEffect(() => { if (prefs) setDraft({ ...EMPTY, ...prefs }) }, [prefs])
  useEffect(() => { if (!prefs) void onLoad?.() }, [])
  useEffect(() => { void loadCatalog() }, [loadCatalog])

  const loadDiagnostics = useCallback(async () => {
    if (typeof onRefreshDiagnostics === 'function') {
      setDiagBusy(true)
      try {
        const res = await onRefreshDiagnostics()
        if (res && typeof res === 'object') setLiveDiagnostics(res)
        setDiagStatus('诊断已更新')
      } catch {
        setDiagStatus('诊断读取失败')
      } finally {
        setDiagBusy(false)
      }
      return
    }
    const diagApi = api?.diagnostics
    if (!diagApi || typeof diagApi.getDiagnostics !== 'function') return
    setDiagBusy(true)
    try {
      const res = await diagApi.getDiagnostics()
      if (res && typeof res === 'object') setLiveDiagnostics(res)
      setDiagStatus('')
    } catch {
      setDiagStatus('诊断接口暂不可用')
    } finally {
      setDiagBusy(false)
    }
  }, [api, onRefreshDiagnostics])

  useEffect(() => {
    if (externalDiagnostics) return
    if (typeof api?.diagnostics?.getDiagnostics === 'function') {
      void loadDiagnostics()
    }
  }, [externalDiagnostics, api, loadDiagnostics])

  const clearCache = useCallback(async () => {
    setDiagBusy(true)
    try {
      if (typeof onClearCache === 'function') {
        const res = await onClearCache()
        if (res && typeof res === 'object') setLiveDiagnostics((cur) => ({ ...(cur || {}), ...res }))
        setDiagStatus('缓存已清空')
      } else if (typeof api?.diagnostics?.clearCache === 'function') {
        const res = await api.diagnostics.clearCache()
        if (res && typeof res === 'object') setLiveDiagnostics((cur) => ({ ...(cur || {}), ...res }))
        setDiagStatus('缓存已清空')
      } else {
        setDiagStatus('诊断清理接口未启用')
      }
    } catch {
      setDiagStatus('清空缓存失败')
    } finally {
      setDiagBusy(false)
    }
  }, [api, onClearCache])

  const handleCleanup = useCallback(async () => {
    if (cleanupBusy) return
    setCleanupBusy(true)
    setCleanupError('')
    setCleanupFeedback('')
    try {
      let res
      if (typeof onCleanup === 'function') {
        res = await onCleanup()
      } else if (typeof api?.workspaceSync?.cleanupWorkspaces === 'function') {
        res = await api.workspaceSync.cleanupWorkspaces()
      } else {
        setCleanupError('当前后端暂未启用工作区清理接口')
        return
      }
      if (!res || res.ok === false) {
        setCleanupError(String(res?.message || res?.reason || '清理空工作区失败'))
        return
      }
      const { deletedWorkspaces, archivedSessions } = extractCleanupCounts(res)
      setCleanupFeedback(`已清理 ${deletedWorkspaces} 个空工作区，归档 ${archivedSessions} 个失效会话`)
    } catch (error) {
      setCleanupError(String(error?.message || error || '清理空工作区失败'))
    } finally {
      setCleanupBusy(false)
    }
  }, [api, cleanupBusy, onCleanup])

  const patch = (value) => setDraft((current) => ({ ...current, ...value }))
  async function save() { setBusy(true); try { await onSave?.(draft) } finally { setBusy(false) } }
  const hidden = [...new Set([...(draft.hiddenWorkspaces || []).map((key) => ({ key, kind: 'workspace' })), ...(draft.hiddenSessions || []).map((key) => ({ key, kind: 'session' }))])]
  const diagSummary = summarizeSyncDiagnostics(externalDiagnostics || liveDiagnostics)
  const canQueryDiag = Boolean(onRefreshDiagnostics || typeof api?.diagnostics?.getDiagnostics === 'function')

  return (
    <section className="connections-section" aria-labelledby="connections-workspace-sync-title">
      <header className="connections-section-head">
        <div className="connections-head-copy"><IconTile icon={IconEye} tone="blue" size={32} /><div><h2 id="connections-workspace-sync-title">工作区同步与管理</h2><p className="connections-muted">聚合管理 ACP 与 Herdr 工作区、标签库及工作区同步与隐藏策略。隐藏仅影响 DSH 左侧栏展示，不会终止后台进程。</p></div></div>
        <div className="connections-actions">
          <button type="button" className="connections-link" data-workspace-sync-cleanup="true" onClick={() => void handleCleanup()} disabled={cleanupBusy}>
            {cleanupBusy ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconTrash size={12} />}
            <span>{cleanupBusy ? '清理中…' : '清理空工作区与僵尸会话'}</span>
          </button>
          <button type="button" className="connections-primary" onClick={() => void save()} disabled={busy}><IconRefresh size={12} /><span>{busy ? '保存中' : '保存策略'}</span></button>
        </div>
      </header>

      {/* Aggregated Workspace & Tag Management Workbench */}
      <WorkspaceManager
        catalog={catalogData.workspaceCatalog}
        bindings={catalogData.bindings}
        prefs={draft}
        api={api}
        onRefresh={() => { void loadCatalog(); void onLoad?.() }}
        onUnhide={onUnhide}
      />

      <div className="connections-form connections-sync-form">
        <label>同步策略<AppleSelect value={draft.syncMode} onChange={(value) => patch({ syncMode: value })} ariaLabel="同步策略" options={SYNC_MODES} /></label>
        <label>引擎筛选<AppleSelect value={draft.engineFilter} onChange={(value) => patch({ engineFilter: value })} ariaLabel="引擎筛选" options={ENGINE_FILTERS} /></label>
        <label>闲置阈值（小时）<input type="number" min="0" value={draft.hideDormantHours} onChange={(event) => patch({ hideDormantHours: Number(event.target.value) })} /></label>
        <label className="connections-checkbox"><input type="checkbox" checked={draft.enabled !== false} onChange={(event) => patch({ enabled: event.target.checked })} />启用工作区同步</label>
        <SyncEngineSwitch
          label="同步 ACP 工作区"
          testId="sync-acp"
          checked={draft.syncAcp !== false}
          onChange={(next) => {
            patch({ syncAcp: next })
            setEngineSyncToggle('acp', next, { persist: false })
          }}
        />
        <SyncEngineSwitch
          label="同步 Herdr 工作区"
          testId="sync-herdr"
          checked={draft.syncHerdr !== false}
          onChange={(next) => {
            patch({ syncHerdr: next })
            setEngineSyncToggle('herdr', next, { persist: false })
          }}
        />
        <label className="connections-checkbox"><input type="checkbox" checked={draft.hideShells !== false} onChange={(event) => patch({ hideShells: event.target.checked })} />默认隐藏纯 Shell</label>
        <label className="connections-checkbox"><input type="checkbox" checked={draft.activeOnly === true} onChange={(event) => patch({ activeOnly: event.target.checked })} />仅展示活跃面板</label>
      </div>
      <div className="connections-callout"><IconShield size={14} /><span>隐藏只改变展示层，后台会话、进程和任务继续运行。清理空工作区不会删除磁盘代码目录或原生对话。</span></div>
      {cleanupFeedback && (
        <div className="connections-feedback" role="status" data-workspace-sync-cleanup-result="true">{cleanupFeedback}</div>
      )}
      {cleanupError && (
        <div className="connections-callout" role="alert" data-workspace-sync-cleanup-error="true" style={{ borderColor: 'var(--fl-tone-blocked)' }}>
          <IconAlert size={14} />
          <span>{cleanupError}</span>
        </div>
      )}

      {/* Runtime Self-Observability & Cache Diagnostics Solid Card */}
      <div className="connections-card" data-runtime-diagnostics-card="v13" aria-label="运行时自观测与缓存诊断">
        <div className="connections-card-title" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconTile icon={IconGauge} tone="emerald" size={22} />
            <span>运行时自观测与缓存诊断</span>
          </span>
          <span className="connections-actions">
            {diagStatus && <span className="connections-chip" role="status">{diagStatus}</span>}
            {canQueryDiag && (
              <button type="button" className="connections-link" disabled={diagBusy} onClick={() => void loadDiagnostics()}>
                <IconRefresh size={12} />
                <span>刷新</span>
              </button>
            )}
            <button type="button" className="connections-link" disabled={diagBusy} onClick={() => void clearCache()}>
              <IconTrash size={12} />
              <span>清空缓存</span>
            </button>
          </span>
        </div>
        <div className="connections-tool-grid">
          <div className="connections-capability">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconCacheHit size={13} />
              <span>缓存命中率</span>
            </span>
            <strong className={diagSummary.hitRatePct !== null ? 'connections-cap--on' : 'connections-cap--off'}>
              {diagSummary.hitRatePct !== null ? `${diagSummary.hitRatePct.toFixed(1)}%` : '—'}
            </strong>
            <small>L1 LRU + SWR 实时命中</small>
          </div>
          <div className="connections-capability">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconBolt size={13} />
              <span>节省子进程</span>
            </span>
            <strong className={diagSummary.savedSpawns > 0 ? 'connections-cap--on' : 'connections-cap--off'}>
              {diagSummary.savedSpawns} 次
            </strong>
            <small>请求合并与缓存免 Spawn</small>
          </div>
          <div className="connections-capability">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconQueue size={13} />
              <span>活跃并发车道</span>
            </span>
            <strong className={diagSummary.openCircuits > 0 ? 'connections-status-pill--warn' : 'connections-cap--on'}>
              {diagSummary.capacitySlots > 0
                ? `${diagSummary.activeSlots} / ${diagSummary.capacitySlots}`
                : `${diagSummary.activeSlots} 活跃`}
            </strong>
            <small>
              {diagSummary.laneCount > 0 ? `${diagSummary.laneCount} 条隔离舱壁车道` : '等待后端调度遥测'}
            </small>
          </div>
        </div>
      </div>

      <div className="connections-card"><div className="connections-card-title"><IconEye size={13} /><span>已隐藏项目 / 会话</span></div>{hidden.length === 0 ? <p className="connections-empty">暂无隐藏项目或会话</p> : <div className="connections-group connections-hidden-list">{hidden.map((item) => <div className="connections-row" key={item.kind + ':' + item.key}><strong>{item.key}</strong><span className="connections-chip">{item.kind === 'session' ? '会话' : '项目'}</span><button type="button" className="connections-link" onClick={() => onUnhide?.(item)}>一键恢复</button></div>)}</div>}</div>
    </section>
  )
}
