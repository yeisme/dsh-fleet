/**
 * Shared Task Board for V19 Agent Teams.
 * 4-column hairline Kanban (待启动 / 就绪 / 进行中 / 已完成) with dependency chips,
 * writeScopes overlap warnings, AppleSelect owner assignment, and collapsible task form.
 */
import { useMemo, useState } from 'react'
import { AppleSelect } from '../../ui/primitives/apple-select.jsx'
import {
  IconCheck,
  IconClose,
  IconFile,
  IconGitConflict,
  IconLink,
  IconPlay,
  IconPlus,
  IconRefresh,
} from '../../fleet/icons.jsx'

// Dot colors follow the fleet state vocabulary: only a column that is actually running wears the working color, and the
// amber "blocked" dot is reserved for 需要你, never for work that is simply in progress.
const COLUMNS = Object.freeze([
  { id: 'pending', label: '待启动', dot: 'idle' },
  { id: 'ready', label: '就绪', dot: 'idle' },
  { id: 'in_progress', label: '进行中', dot: 'working' },
  { id: 'completed', label: '已完成', dot: 'success' },
])

function normalizeStatus(raw) {
  const s = String(raw || 'pending').toLowerCase()
  if (s === 'completed' || s === 'done' || s === 'closed') return 'completed'
  if (s === 'in_progress' || s === 'working' || s === 'running' || s === 'active') return 'in_progress'
  if (s === 'ready' || s === 'open') return 'ready'
  return 'pending'
}

function normalizeScope(p) {
  return String(p || '').trim().replace(/^\.\//, '').replace(/\/+$/, '')
}

function scopesOverlap(aRaw, bRaw) {
  const a = normalizeScope(aRaw)
  const b = normalizeScope(bRaw)
  if (!a || !b) return false
  if (a === b || a === '*' || b === '*') return true
  const baseA = a.replace(/\/?\*+$/, '')
  const baseB = b.replace(/\/?\*+$/, '')
  if (!baseA || !baseB || baseA === baseB) return true
  return baseA.startsWith(`${baseB}/`) || baseB.startsWith(`${baseA}/`)
}

function buildOverlapIndex(tasks = [], externalConflicts = []) {
  const byTask = new Map()
  const addHit = (taskId, path, peer) => {
    const key = String(taskId)
    let entry = byTask.get(key)
    if (!entry) {
      entry = { paths: new Set(), peers: new Set() }
      byTask.set(key, entry)
    }
    if (path) entry.paths.add(normalizeScope(path))
    if (peer) entry.peers.add(String(peer))
  }

  const active = tasks.filter((t) => normalizeStatus(t?.status) !== 'completed')
  for (let i = 0; i < active.length; i += 1) {
    const a = active[i]
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j]
      for (const sa of a?.writeScopes ?? []) {
        for (const sb of b?.writeScopes ?? []) {
          if (scopesOverlap(sa, sb)) {
            addHit(a.id, sa, b.id)
            addHit(b.id, sb, a.id)
          }
        }
      }
    }
  }

  for (const c of externalConflicts ?? []) {
    if (!c || typeof c !== 'object') continue
    const conflictPaths = Array.isArray(c.paths) ? c.paths : (c.path ? [c.path] : [])
    const involved = Array.isArray(c.taskIds) ? c.taskIds : []
    for (const tid of involved) {
      for (const p of conflictPaths) {
        addHit(tid, p, involved.find((o) => String(o) !== String(tid)) || c.detail || '另一任务')
      }
    }
    if (involved.length === 0 && conflictPaths.length > 0) {
      for (const t of active) {
        for (const sc of t.writeScopes ?? []) {
          if (conflictPaths.some((cp) => scopesOverlap(sc, cp))) addHit(t.id, sc, '冲突雷达')
        }
      }
    }
  }
  return byTask
}

function nextActionFor(status) {
  if (status === 'completed') return { next: 'in_progress', label: '重开', icon: IconRefresh }
  if (status === 'in_progress') return { next: 'completed', label: '完成', icon: IconCheck }
  return { next: 'in_progress', label: '开始', icon: IconPlay }
}

export function TeamTaskBoard({
  team,
  conflicts = [],
  onCreateTask,
  onUpdateTask,
  onOpenMember,
}) {
  const [showForm, setShowForm] = useState(false)
  const [subject, setSubject] = useState('')
  const [description, setDescription] = useState('')
  const [ownerId, setOwnerId] = useState('')
  const [writeScopesText, setWriteScopesText] = useState('')
  const [blockedByText, setBlockedByText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [busyTaskId, setBusyTaskId] = useState(null)
  const [errorText, setErrorText] = useState('')

  const tasks = Array.isArray(team?.tasks) ? team.tasks : []
  const members = Array.isArray(team?.members) ? team.members : []

  const memberById = useMemo(() => {
    const map = new Map()
    for (const m of members) {
      if (!m) continue
      if (m.id) map.set(String(m.id), m)
      if (m.paneId) map.set(String(m.paneId), m)
      if (m.sessionId) map.set(String(m.sessionId), m)
      if (m.name) map.set(String(m.name), m)
    }
    return map
  }, [members])

  const ownerOptions = useMemo(() => ([
    { value: '', label: '未分配' },
    ...members.map((m) => ({
      value: String(m.id || m.paneId || m.name),
      label: m.name || m.id,
      description: m.role === 'lead' ? '负责人' : (m.runtime || '成员'),
    })),
  ]), [members])

  const taskById = useMemo(() => {
    const map = new Map()
    for (const t of tasks) if (t?.id) map.set(String(t.id), t)
    return map
  }, [tasks])

  const overlapIndex = useMemo(() => buildOverlapIndex(tasks, conflicts), [tasks, conflicts])

  const grouped = useMemo(() => {
    const buckets = { pending: [], ready: [], in_progress: [], completed: [] }
    for (const t of tasks) if (t && typeof t === 'object') buckets[normalizeStatus(t.status)].push(t)
    return buckets
  }, [tasks])

  async function handleCreateSubmit(e) {
    e.preventDefault()
    const cleanSubject = subject.trim()
    if (!cleanSubject || submitting) { setErrorText('请输入任务标题'); return }
    setErrorText('')
    setSubmitting(true)
    try {
      const writeScopes = writeScopesText.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean)
      const blockedBy = blockedByText.split(/[,，\s]/).map((s) => s.trim()).filter(Boolean)
      const res = await onCreateTask?.({
        subject: cleanSubject,
        description: description.trim() || undefined,
        ownerId: ownerId || null,
        writeScopes,
        blockedBy,
      })
      if (res && res.ok === false) { setErrorText(res.message || '创建任务失败'); return }
      setSubject(''); setDescription(''); setOwnerId(''); setWriteScopesText(''); setBlockedByText(''); setShowForm(false)
    } catch (err) {
      setErrorText(err?.message || '创建任务失败')
    } finally {
      setSubmitting(false)
    }
  }

  async function handlePatchTask(taskId, patch) {
    if (!onUpdateTask || busyTaskId) return
    setBusyTaskId(String(taskId))
    setErrorText('')
    try {
      const res = await onUpdateTask(taskId, patch)
      if (res && res.ok === false) setErrorText(res.message || '更新任务失败')
    } catch (err) {
      setErrorText(err?.message || '更新任务失败')
    } finally {
      setBusyTaskId(null)
    }
  }

  return (
    <div className="fl-team-c fl-team-g">
      <div className="fl-team-b fl-team-w">
        <div className="fl-team-r fl-team-m dsh-fleet-num">
          <span>共 {tasks.length} 项任务</span>
          <span>已完成 {grouped.completed.length}</span>
          {overlapIndex.size > 0 && (
            <span className="fl-team-tag fl-team-er">
              <IconGitConflict size={11} />
              <span>{overlapIndex.size} 项写入范围重叠</span>
            </span>
          )}
        </div>
        <button
          type="button"
          className={`dsh-fleet-btn dsh-fleet-btn--sm${showForm ? '' : ' dsh-fleet-btn--primary'}`}
          onClick={() => { setShowForm((v) => !v); setErrorText('') }}
        >
          {showForm ? <IconClose size={12} /> : <IconPlus size={12} />}
          <span>{showForm ? '收起表单' : '新建任务'}</span>
        </button>
      </div>

      {errorText && <div className="fl-team-err fl-team-er" role="alert">{errorText}</div>}

      {showForm && (
        <form className="fl-team-x fl-team-p12 fl-team-c fl-team-g" onSubmit={handleCreateSubmit}>
          <div className="fl-team-fgrid">
            <label className="fl-team-c fl-team-m fl-team-wide">
              <span>任务标题</span>
              <input type="text" className="dsh-fleet-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="例如：补充轨迹异常检测单测" required />
            </label>
            <label className="fl-team-c fl-team-m">
              <span>负责人</span>
              <AppleSelect value={ownerId} options={ownerOptions} onChange={setOwnerId} placeholder="选择成员" ariaLabel="选择任务负责人" />
            </label>
            <label className="fl-team-c fl-team-m">
              <span>前置依赖 ID（逗号分隔）</span>
              <input type="text" className="dsh-fleet-input fl-team-mono" value={blockedByText} onChange={(e) => setBlockedByText(e.target.value)} placeholder={tasks.length ? tasks.slice(0, 2).map((t) => t.id).join(', ') : 't-1'} />
            </label>
            <label className="fl-team-c fl-team-m fl-team-wide">
              <span>写入范围（逗号分隔）</span>
              <input type="text" className="dsh-fleet-input fl-team-mono" value={writeScopesText} onChange={(e) => setWriteScopesText(e.target.value)} placeholder="src/features/teams/, test/" />
            </label>
            <label className="fl-team-c fl-team-m fl-team-wide">
              <span>任务说明（可选）</span>
              <input type="text" className="dsh-fleet-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="预期验收标准或上下文说明" />
            </label>
          </div>
          <div className="fl-team-b">
            <span />
            <div className="fl-team-r">
              <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => setShowForm(false)}>取消</button>
              <button type="submit" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary" disabled={submitting || !subject.trim()}>
                {submitting ? '创建中...' : '创建任务'}
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="fl-team-kanban">
        {COLUMNS.map((col) => {
          const items = grouped[col.id]
          return (
            <div key={col.id} className="fl-team-col fl-team-c" data-kanban-col={col.id}>
              <div className="fl-team-b">
                <strong className="fl-team-r">
                  <span className={`dsh-fleet-dot dsh-fleet-dot--${col.dot}`} />
                  <span>{col.label}</span>
                </strong>
                <span className="fl-team-d dsh-fleet-num">{items.length}</span>
              </div>

              {items.length === 0 ? (
                <div className="fl-team-d fl-team-e">暂无任务</div>
              ) : items.map((task) => {
                const status = normalizeStatus(task.status)
                const action = nextActionFor(status)
                const ActionIcon = action.icon
                const rawOwner = task.ownerId ?? task.owner ?? ''
                const ownerMember = rawOwner ? memberById.get(String(rawOwner)) : null
                const ownerVal = ownerMember ? String(ownerMember.id || ownerMember.paneId || ownerMember.name) : String(rawOwner || '')
                const deps = Array.isArray(task.blockedBy) ? task.blockedBy : []
                const scopes = Array.isArray(task.writeScopes) ? task.writeScopes : []
                const overlap = overlapIndex.get(String(task.id))
                const serverWarnings = Array.isArray(task.warnings) ? task.warnings : []
                const hasOverlap = Boolean(overlap?.paths?.size || serverWarnings.length > 0)
                const isBusy = busyTaskId === String(task.id)

                return (
                  <article key={task.id} className={`fl-team-task fl-team-c${hasOverlap ? ' is-hot' : ''}`}>
                    <div className="fl-team-b">
                      <span className="fl-team-d fl-team-mono">#{task.id}</span>
                      {typeof onUpdateTask === 'function' && (
                        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={isBusy} onClick={() => handlePatchTask(task.id, { status: action.next })}>
                          <ActionIcon size={11} />
                          <span>{action.label}</span>
                        </button>
                      )}
                    </div>

                    <strong>{task.subject || task.title || '未命名任务'}</strong>
                    {task.description && <div className="fl-team-m">{task.description}</div>}

                    {deps.length > 0 && (
                      <div className="fl-team-r fl-team-w">
                        {deps.map((depId) => {
                          const depTask = taskById.get(String(depId))
                          const done = depTask && normalizeStatus(depTask.status) === 'completed'
                          return (
                            <span key={depId} className={`fl-team-tag fl-team-t${done ? ' fl-team-ok' : ''}`} title={depTask ? `${depTask.subject} (${done ? '已完成' : '阻塞中'})` : `依赖任务 ${depId}`}>
                              <IconLink size={10} />
                              <span>依赖 #{depId}</span>
                            </span>
                          )
                        })}
                      </div>
                    )}

                    {(scopes.length > 0 || hasOverlap) && (
                      <div className="fl-team-r fl-team-w">
                        {scopes.map((sc) => {
                          const isHot = overlap?.paths?.has(normalizeScope(sc))
                          return (
                            <span key={sc} className={`fl-team-tag fl-team-mono fl-team-t${isHot ? ' fl-team-er' : ''}`} title={isHot ? `与任务 ${[...overlap.peers].join(', ')} 写入范围重叠` : sc}>
                              <IconFile size={10} />
                              <span>{sc}</span>
                            </span>
                          )
                        })}
                        {hasOverlap && (
                          <span className="fl-team-tag fl-team-er">
                            <IconGitConflict size={10} />
                            <span>{overlap?.peers?.size ? `与 #${[...overlap.peers][0]} 重叠` : (serverWarnings[0] || '写入范围重叠')}</span>
                          </span>
                        )}
                      </div>
                    )}

                    <div className="fl-team-b">
                      {ownerMember && typeof onOpenMember === 'function' ? (
                        <button type="button" className="dsh-fleet-ghost-btn fl-team-t" onClick={() => onOpenMember(ownerMember)} title={`查看成员：${ownerMember.name}`}>
                          <span className={`dsh-fleet-dot dsh-fleet-dot--${ownerMember.status === 'blocked' ? 'blocked' : ownerMember.status === 'working' ? 'working' : 'idle'}`} />
                          <span>{ownerMember.name}</span>
                        </button>
                      ) : (
                        <span className="fl-team-d">{ownerMember?.name || rawOwner || '待认领'}</span>
                      )}

                      {typeof onUpdateTask === 'function' && members.length > 0 && (
                        <AppleSelect
                          size="compact"
                          value={ownerVal}
                          options={ownerOptions}
                          disabled={isBusy}
                          placeholder="指派"
                          ariaLabel={`指派任务 ${task.id} 负责人`}
                          onChange={(nextOwner) => handlePatchTask(task.id, { ownerId: nextOwner || null })}
                        />
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default TeamTaskBoard
