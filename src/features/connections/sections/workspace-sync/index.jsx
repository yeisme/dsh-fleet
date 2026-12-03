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
import { errorText, isDevModeEnabled } from '../../model.js'
import { compactPath, normalizeCatalogPayload, planWorkspaceCleanup } from '../../workspace-model.js'
import { SectionSkeleton } from '../../ui.jsx'
import { WorkspaceManager } from './workspace-manager.jsx'

const ENGINE_FILTERS = [
  { value: 'all', label: '全部引擎' },
  { value: 'dsh', label: 'DSH' },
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
  hiddenWorkspaces: [],
  hiddenSessions: [],
  includedWorkspaces: [],
}

const PLAN_PREVIEW_LIMIT = 6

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
    <label className="connections-checkbox" data-sync-switch={testId}>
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

function PlanList({ title, items }) {
  const shown = items.slice(0, PLAN_PREVIEW_LIMIT)
  return (
    <div className="ws-plan">
      <strong>{title}</strong>
      <ul>
        {shown.map((item) => (
          <li key={item.id}>
            <span>{item.title}</span>
            <span className="connections-muted">{item.workspace || compactPath(item.path)}</span>
          </li>
        ))}
        {items.length > shown.length ? <li className="connections-muted">另有 {items.length - shown.length} 项</li> : null}
      </ul>
    </div>
  )
}

/** 清理前的预览：先列出预估会处理哪些项目，由用户在这里明确确认后才真正执行。 */
function CleanupPreview({ stage, plan, onCancel, onConfirm }) {
  const staleCount = plan ? plan.staleSessions.length : 0
  const emptyCount = plan ? plan.emptyWorkspaces.length : 0
  return (
    <div className="connections-card ws-cleanup" data-workspace-sync-cleanup-preview={stage}>
      <div className="connections-card-title">
        <IconTrash size={13} />
        <span>清理预览</span>
        <span className="connections-chip">预估</span>
      </div>
      {stage === 'loading' || !plan ? <SectionSkeleton rows={2} label="正在整理预览…" attr="data-ws-cleanup-skeleton" /> : null}
      {plan && !plan.known ? (
        <p className="connections-muted">
          当前数据源没有提供工作区清单，无法预估具体项目。确认后，后端会归档没有活动绑定的会话，并移除清理后已经为空、由 Fleet 创建的工作区。
        </p>
      ) : null}
      {plan && plan.known && staleCount + emptyCount === 0 ? (
        <p className="connections-muted">按当前数据，没有发现失效会话或空工作区。仍可以运行一次，让后端做完整扫描。</p>
      ) : null}
      {plan && plan.known && staleCount > 0 ? <PlanList title={`将归档 ${staleCount} 个失效会话`} items={plan.staleSessions} /> : null}
      {plan && plan.known && emptyCount > 0 ? <PlanList title={`将移除 ${emptyCount} 个空工作区`} items={plan.emptyWorkspaces} /> : null}
      <p className="connections-muted">预估基于当前列表，实际数量以清理完成后的结果为准。不会删除磁盘上的代码目录，也不会删除原生对话。</p>
      <div className="connections-actions">
        <button type="button" className="connections-link" data-workspace-sync-cleanup-cancel="true" disabled={stage === 'running'} onClick={onCancel}>取消</button>
        <button
          type="button"
          className="connections-link connections-danger"
          data-workspace-sync-cleanup-confirm="true"
          disabled={stage !== 'preview'}
          onClick={onConfirm}
        >
          {stage === 'running' ? <IconSpinner size={12} className="dsh-fleet-spin" /> : null}
          <span>{stage === 'running' ? '清理中…' : '确认清理'}</span>
        </button>
      </div>
    </div>
  )
}

export function WorkspaceSyncSection({
  prefs = null,
  catalog: externalCatalog = undefined,
  catalogLoading = false,
  catalogError = null,
  onReloadCatalog = null,
  onLoad = null,
  onSave = null,
  onUnhide = null,
  onCleanup = null,
  diagnostics: externalDiagnostics = null,
  onClearCache = null,
  onRefreshDiagnostics = null,
  devMode = undefined,
  api: externalApi = null,
  transport = null,
  baseUrl = '',
}) {
  const [draft, setDraft] = useState({ ...EMPTY, ...(prefs || {}) })
  const [busy, setBusy] = useState(false)
  const [saveNote, setSaveNote] = useState(null)
  const [cleanup, setCleanup] = useState({ stage: 'idle', plan: null })
  const [cleanupFeedback, setCleanupFeedback] = useState('')
  const [cleanupError, setCleanupError] = useState('')
  const [liveDiagnostics, setLiveDiagnostics] = useState(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagStatus, setDiagStatus] = useState('')
  const [selfCatalog, setSelfCatalog] = useState({ workspaceCatalog: null, bindings: [], workspaces: null })
  const [selfState, setSelfState] = useState({ loading: true, error: '' })

  // 调用方（节点与引擎页）会把目录数据和读取状态传下来；单独使用时区块自己读取。
  const controlled = externalCatalog !== undefined
  const showDiag = isDevModeEnabled(devMode)

  const api = useMemo(() => {
    if (externalApi && typeof externalApi === 'object') return externalApi
    try {
      return connectionClient({ transport, baseUrl })
    } catch {
      return null
    }
  }, [externalApi, transport, baseUrl])

  const catalogData = useMemo(
    () => (controlled ? normalizeCatalogPayload(externalCatalog) : selfCatalog),
    [controlled, externalCatalog, selfCatalog],
  )

  const readCatalog = useCallback(async () => {
    const fn = api?.workspaceSync?.getBindings
    if (typeof fn !== 'function') return { supported: false, data: null, error: '' }
    try {
      const res = await fn()
      if (res && res.ok !== false) return { supported: true, data: normalizeCatalogPayload(res), error: '' }
      return { supported: true, data: null, error: errorText(res, '读取工作区目录失败') }
    } catch (caught) {
      return { supported: true, data: null, error: errorText(caught?.message ?? caught, '读取工作区目录失败') }
    }
  }, [api])

  const loadCatalog = useCallback(async () => {
    if (controlled) {
      void onReloadCatalog?.()
      return
    }
    const result = await readCatalog()
    if (result.data) setSelfCatalog(result.data)
    setSelfState({ loading: false, error: result.error })
  }, [controlled, onReloadCatalog, readCatalog])

  useEffect(() => { if (prefs) setDraft({ ...EMPTY, ...prefs }) }, [prefs])
  useEffect(() => { if (!prefs) void onLoad?.() }, [])
  useEffect(() => { if (!controlled) void loadCatalog() }, [controlled, loadCatalog])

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

  // 诊断卡只在开发者模式出现，也只有出现时才去读诊断数据。
  useEffect(() => {
    if (!showDiag || externalDiagnostics) return
    if (typeof api?.diagnostics?.getDiagnostics === 'function') {
      void loadDiagnostics()
    }
  }, [showDiag, externalDiagnostics, api, loadDiagnostics])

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

  const canCleanup = typeof onCleanup === 'function' || typeof api?.workspaceSync?.cleanupWorkspaces === 'function'

  // 第一步：只做预览，不改任何东西。
  const startCleanup = useCallback(async () => {
    if (cleanup.stage !== 'idle') return
    setCleanupError('')
    setCleanupFeedback('')
    if (!canCleanup) {
      setCleanupError('当前后端暂未启用工作区清理接口')
      return
    }
    setCleanup({ stage: 'loading', plan: null })
    const fresh = await readCatalog()
    const source = fresh.data ?? catalogData
    setCleanup({ stage: 'preview', plan: planWorkspaceCleanup({ workspaces: source.workspaces, bindings: source.bindings }) })
  }, [canCleanup, catalogData, cleanup.stage, readCatalog])

  // 第二步：用户在预览里明确确认后才执行；结果只在这里显示一次。
  const confirmCleanup = useCallback(async () => {
    if (cleanup.stage !== 'preview') return
    setCleanup((cur) => ({ ...cur, stage: 'running' }))
    try {
      const res = typeof onCleanup === 'function'
        ? await onCleanup()
        : await api.workspaceSync.cleanupWorkspaces()
      if (!res || res.ok === false) {
        setCleanupError(String(res?.message || res?.reason || '清理空工作区失败'))
      } else {
        const { deletedWorkspaces, archivedSessions } = extractCleanupCounts(res)
        setCleanupFeedback(`已清理 ${deletedWorkspaces} 个空工作区，归档 ${archivedSessions} 个失效会话`)
        void loadCatalog()
      }
    } catch (caught) {
      setCleanupError(String(caught?.message || caught || '清理空工作区失败'))
    } finally {
      setCleanup({ stage: 'idle', plan: null })
    }
  }, [api, cleanup.stage, loadCatalog, onCleanup])

  const patch = (value) => setDraft((current) => ({ ...current, ...value }))
  async function save() {
    setBusy(true)
    setSaveNote(null)
    try {
      const res = await onSave?.(draft)
      setSaveNote(res && res.ok === false
        ? { error: true, text: `保存失败：${errorText(res, '后端拒绝了这次修改')}` }
        : { error: false, text: '已保存' })
    } catch (caught) {
      setSaveNote({ error: true, text: `保存失败：${errorText(caught?.message ?? caught, '请求异常')}` })
    } finally {
      setBusy(false)
    }
  }
  const hidden = [...new Set([...(draft.hiddenWorkspaces || []).map((key) => ({ key, kind: 'workspace' })), ...(draft.hiddenSessions || []).map((key) => ({ key, kind: 'session' }))])]
  const diagSummary = summarizeSyncDiagnostics(externalDiagnostics || liveDiagnostics)
  const canQueryDiag = Boolean(onRefreshDiagnostics || typeof api?.diagnostics?.getDiagnostics === 'function')
  const loading = controlled ? Boolean(catalogLoading) : selfState.loading
  const loadError = controlled ? (catalogError || '') : selfState.error

  return (
    <section className="connections-section" aria-labelledby="connections-workspace-sync-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconEye} tone="blue" size={32} />
          <div>
            <h2 id="connections-workspace-sync-title">工作区与标签</h2>
            <p className="connections-muted">管理 ACP 工作区与标签；隐藏只改变展示，不会停止会话。Herdr 会话保持只读，不会写入 DSH 左侧栏。</p>
          </div>
        </div>
        <div className="connections-actions">
          <button type="button" className="connections-link" data-workspace-sync-cleanup="true" onClick={() => void startCleanup()} disabled={cleanup.stage !== 'idle'}>
            {cleanup.stage === 'running' ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconTrash size={12} />}
            <span>{cleanup.stage === 'running' ? '清理中…' : '清理空工作区与僵尸会话…'}</span>
          </button>
          <button type="button" className="connections-primary" onClick={() => void save()} disabled={busy}><IconRefresh size={12} /><span>{busy ? '保存中' : '保存策略'}</span></button>
        </div>
      </header>
      {saveNote ? (
        <div className={'connections-callout' + (saveNote.error ? ' connections-callout--error' : '')} role={saveNote.error ? 'alert' : 'status'} data-workspace-sync-save-note={saveNote.error ? 'error' : 'ok'}>
          {saveNote.error ? <IconAlert size={14} /> : null}
          <span>{saveNote.text}</span>
        </div>
      ) : null}
      {cleanup.stage !== 'idle' ? (
        <CleanupPreview
          stage={cleanup.stage}
          plan={cleanup.plan}
          onCancel={() => setCleanup({ stage: 'idle', plan: null })}
          onConfirm={() => void confirmCleanup()}
        />
      ) : null}
      {cleanupFeedback && (
        <div className="connections-feedback" role="status" data-workspace-sync-cleanup-result="true">{cleanupFeedback}</div>
      )}
      {cleanupError && (
        <div className="connections-callout connections-callout--error" role="alert" data-workspace-sync-cleanup-error="true">
          <IconAlert size={14} />
          <span>{cleanupError}</span>
        </div>
      )}

      {/* Aggregated Workspace & Tag Management Workbench */}
      <WorkspaceManager
        catalog={catalogData.workspaceCatalog}
        bindings={catalogData.bindings}
        prefs={draft}
        api={api}
        loading={loading}
        error={loadError}
        onRefresh={() => { void loadCatalog(); void onLoad?.() }}
        onUnhide={onUnhide}
      />

      <div className="connections-form connections-sync-form">
        <label>引擎筛选<AppleSelect value={draft.engineFilter} onChange={(value) => patch({ engineFilter: value })} ariaLabel="引擎筛选" options={ENGINE_FILTERS} /></label>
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
      </div>
      <div className="connections-callout"><IconShield size={14} /><span>隐藏只改变展示层，后台会话、进程和任务继续运行。清理空工作区不会删除磁盘代码目录或原生对话。</span></div>

      {/* Runtime Self-Observability & Cache Diagnostics Solid Card — developer mode only */}
      {showDiag && (
        <div className="connections-card" data-runtime-diagnostics-card="v13" aria-label="运行时自观测与缓存诊断">
          <div className="connections-card-title">
            <span className="ws-inline">
              <IconTile icon={IconGauge} tone="emerald" size={22} />
              <span>运行时自观测与缓存诊断</span>
            </span>
            <span className="connections-actions connections-end">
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
              <span className="ws-inline">
                <IconCacheHit size={13} />
                <span>缓存命中率</span>
              </span>
              <strong className={diagSummary.hitRatePct !== null ? 'connections-cap--on' : 'connections-cap--off'}>
                {diagSummary.hitRatePct !== null ? `${diagSummary.hitRatePct.toFixed(1)}%` : '—'}
              </strong>
              <small>L1 LRU + SWR 实时命中</small>
            </div>
            <div className="connections-capability">
              <span className="ws-inline">
                <IconBolt size={13} />
                <span>节省子进程</span>
              </span>
              <strong className={diagSummary.savedSpawns > 0 ? 'connections-cap--on' : 'connections-cap--off'}>
                {diagSummary.savedSpawns} 次
              </strong>
              <small>请求合并与缓存免 Spawn</small>
            </div>
            <div className="connections-capability">
              <span className="ws-inline">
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
      )}

      <div className="connections-card"><div className="connections-card-title"><IconEye size={13} /><span>已隐藏项目 / 会话</span></div>{hidden.length === 0 ? <p className="connections-empty">暂无隐藏项目或会话</p> : <div className="connections-group connections-hidden-list">{hidden.map((item) => <div className="connections-row" key={item.kind + ':' + item.key}><strong>{item.key}</strong><span className="connections-chip">{item.kind === 'session' ? '会话' : '项目'}</span><button type="button" className="connections-link" onClick={() => onUnhide?.(item)}>一键恢复</button></div>)}</div>}</div>
    </section>
  )
}
