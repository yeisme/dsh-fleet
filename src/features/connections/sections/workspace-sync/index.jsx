import React, { useEffect, useState } from 'react'
import { IconEye, IconRefresh, IconShield, IconTile } from '../../../../ui/primitives/icons.jsx'
import { AppleSelect } from '../../../../ui/primitives/apple-select.jsx'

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

const EMPTY = { enabled: true, syncMode: 'active-24h', hideShells: true, hideDormantHours: 24, engineFilter: 'all', activeOnly: false, hiddenWorkspaces: [], hiddenSessions: [], includedWorkspaces: [] }

export function WorkspaceSyncSection({ prefs = null, onLoad = null, onSave = null, onUnhide = null }) {
  const [draft, setDraft] = useState({ ...EMPTY, ...(prefs || {}) })
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (prefs) setDraft({ ...EMPTY, ...prefs }) }, [prefs])
  useEffect(() => { if (!prefs) void onLoad?.() }, [])
  const patch = (value) => setDraft((current) => ({ ...current, ...value }))
  async function save() { setBusy(true); try { await onSave?.(draft) } finally { setBusy(false) } }
  const hidden = [...new Set([...(draft.hiddenWorkspaces || []).map((key) => ({ key, kind: 'workspace' })), ...(draft.hiddenSessions || []).map((key) => ({ key, kind: 'session' }))])]
  return (
    <section className="connections-section" aria-labelledby="connections-workspace-sync-title">
      <header className="connections-section-head">
        <div className="connections-head-copy"><IconTile icon={IconEye} tone="blue" size={32} /><div><p className="connections-eyebrow">SECTION 1</p><h2 id="connections-workspace-sync-title">工作区同步与隐藏</h2><p className="connections-muted">DSH 左侧工作区默认同步策略。隐藏仅影响 DSH 左侧栏展示，不会终止后台进程。</p></div></div>
        <button type="button" className="connections-primary" onClick={() => void save()} disabled={busy}><IconRefresh size={12} /><span>{busy ? '保存中' : '保存策略'}</span></button>
      </header>
      <div className="connections-form connections-sync-form">
        <label>同步策略<AppleSelect value={draft.syncMode} onChange={(value) => patch({ syncMode: value })} ariaLabel="同步策略" options={SYNC_MODES} /></label>
        <label>引擎筛选<AppleSelect value={draft.engineFilter} onChange={(value) => patch({ engineFilter: value })} ariaLabel="引擎筛选" options={ENGINE_FILTERS} /></label>
        <label>闲置阈值（小时）<input type="number" min="0" value={draft.hideDormantHours} onChange={(event) => patch({ hideDormantHours: Number(event.target.value) })} /></label>
        <label className="connections-checkbox"><input type="checkbox" checked={draft.enabled !== false} onChange={(event) => patch({ enabled: event.target.checked })} />启用工作区同步</label>
        <label className="connections-checkbox"><input type="checkbox" checked={draft.hideShells !== false} onChange={(event) => patch({ hideShells: event.target.checked })} />默认隐藏纯 Shell</label>
        <label className="connections-checkbox"><input type="checkbox" checked={draft.activeOnly === true} onChange={(event) => patch({ activeOnly: event.target.checked })} />仅展示活跃面板</label>
      </div>
      <div className="connections-callout"><IconShield size={14} /><span>隐藏只改变展示层，后台会话、进程和任务继续运行。</span></div>
      <div className="connections-card"><div className="connections-card-title"><IconEye size={13} /><span>已隐藏项目 / 会话</span></div>{hidden.length === 0 ? <p className="connections-empty">暂无隐藏项目或会话</p> : <div className="connections-hidden-list">{hidden.map((item) => <div className="connections-row" key={item.kind + ':' + item.key}><strong>{item.key}</strong><span className="connections-chip">{item.kind === 'session' ? '会话' : '项目'}</span><button type="button" className="connections-link" onClick={() => onUnhide?.(item)}>一键恢复</button></div>)}</div>}</div>
    </section>
  )
}
