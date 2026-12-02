/**
 * Opaque Slide-Over Team Launcher Drawer for V19 Agent Teams.
 */
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from '../../ui/primitives/portal-root.jsx'
import {
  IconCheck,
  IconClose,
  IconFolder,
  IconNetwork,
  IconPlay,
  IconWorktree,
} from '../../fleet/icons.jsx'

export const DEFAULT_TEAM_BLUEPRINTS = Object.freeze([
  {
    id: 'fullstack-squad',
    name: '全栈混编小队',
    description: 'DSH 原生 Lead 负责拆解调度，ACP 编码与调研并行推进，Herdr 独立审校。',
    members: [
      { id: 'lead', name: 'DSH 原生 Lead', role: 'lead', runtime: 'dsh-native', engineKind: 'dsh' },
      { id: 'coder', name: 'Codex ACP 编码手', role: 'teammate', runtime: 'acp', engineKind: 'codex' },
      { id: 'researcher', name: 'Claude Code ACP 调研手', role: 'teammate', runtime: 'acp', engineKind: 'claude' },
      { id: 'reviewer', name: 'Herdr 审校', role: 'teammate', runtime: 'herdr', engineKind: 'claude' },
    ],
  },
  {
    id: 'code-review-pair',
    name: '代码审校双人组',
    description: '由 ACP 编码手实现改动，Herdr Claude 实时把关测试与回归风险。',
    members: [
      { id: 'coder', name: 'OpenCode 编码手', role: 'lead', runtime: 'acp', engineKind: 'opencode' },
      { id: 'reviewer', name: 'Herdr Claude 审校', role: 'teammate', runtime: 'herdr', engineKind: 'claude' },
    ],
  },
  {
    id: 'parallel-research',
    name: '并行调研编队',
    description: 'DSH 原生 Lead 统筹问题拆解，两名子代理并行检索代码与外部资料。',
    members: [
      { id: 'lead', name: 'DSH 原生 Lead', role: 'lead', runtime: 'dsh-native', engineKind: 'dsh' },
      { id: 'scout-a', name: '并行调研专家 A', role: 'teammate', runtime: 'dsh-subagent', engineKind: 'dsh-subagent' },
      { id: 'scout-b', name: '并行调研专家 B', role: 'teammate', runtime: 'dsh-subagent', engineKind: 'dsh-subagent' },
    ],
  },
])

function runtimeTag(rt) {
  const s = String(rt || '').toLowerCase()
  if (s === 'dsh-native' || s === 'dsh') return { label: 'DSH 原生', tone: 'fl-team-ac' }
  if (s === 'dsh-subagent' || s === 'subagent') return { label: 'DSH 子代理', tone: 'fl-team-cy' }
  if (s === 'acp') return { label: 'ACP', tone: 'fl-team-tl' }
  return { label: 'Herdr', tone: 'fl-team-ok' }
}

export function TeamLauncherDrawer({
  blueprints = [],
  defaultCwd = '',
  initialBlueprintId = '',
  onLaunch,
  onClose,
}) {
  const catalog = useMemo(() => {
    const src = Array.isArray(blueprints) && blueprints.length > 0 ? blueprints : DEFAULT_TEAM_BLUEPRINTS
    return src.filter((bp) => bp && typeof bp === 'object')
  }, [blueprints])

  const [selectedId, setSelectedId] = useState(() => initialBlueprintId || catalog[0]?.id || 'fullstack-squad')
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState(() => defaultCwd || '')
  const [worktree, setWorktree] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState('')

  const activeBlueprint = useMemo(
    () => catalog.find((bp) => bp.id === selectedId) || catalog[0] || DEFAULT_TEAM_BLUEPRINTS[0],
    [catalog, selectedId],
  )

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function handleSubmit(e) {
    e.preventDefault()
    if (submitting) return
    const teamName = name.trim() || activeBlueprint?.name || '新建编队'
    setErrorText('')
    setSubmitting(true)
    try {
      const res = await onLaunch?.({
        name: teamName,
        blueprintId: activeBlueprint?.id || selectedId,
        cwd: cwd.trim() || undefined,
        worktree: Boolean(worktree),
        members: Array.isArray(activeBlueprint?.members) ? activeBlueprint.members : undefined,
      })
      if (res && res.ok === false) { setErrorText(res.message || res.error || '创建编队失败'); return }
      onClose?.()
    } catch (err) {
      setErrorText(err?.message || '创建编队失败')
    } finally {
      setSubmitting(false)
    }
  }

  const members = Array.isArray(activeBlueprint?.members) ? activeBlueprint.members : []

  const drawerContent = (
    <div className="fl-team-bd" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.() }}>
      <div className="fl-team-drawer fl-team-c" role="dialog" aria-modal="true" aria-label="新建 Agent 编队">
        <header className="fl-team-h fl-team-b">
          <strong className="fl-team-r">
            <IconNetwork size={15} />
            <span>新建 Agent 编队</span>
          </strong>
          <button type="button" className="dsh-fleet-ghost-btn" onClick={onClose} aria-label="关闭新建编队抽屉">
            <IconClose size={14} />
          </button>
        </header>

        <form className="fl-team-c fl-team-g" onSubmit={handleSubmit}>
          <div className="fl-team-c">
            <strong className="fl-team-m">选择编队模板</strong>
            {catalog.map((bp) => {
              const selected = bp.id === activeBlueprint?.id
              const bpMembers = Array.isArray(bp.members) ? bp.members : []
              return (
                <button
                  key={bp.id}
                  type="button"
                  className={`fl-team-bp fl-team-c${selected ? ' is-active' : ''}`}
                  onClick={() => setSelectedId(bp.id)}
                >
                  <div className="fl-team-b">
                    <strong>{bp.name}</strong>
                    <span className="fl-team-r fl-team-m dsh-fleet-num">
                      {selected && <IconCheck size={11} />}
                      <span>{bpMembers.length} 名成员</span>
                    </span>
                  </div>
                  {bp.description && <div className="fl-team-m">{bp.description}</div>}
                  <div className="fl-team-r fl-team-w">
                    {bpMembers.map((m, idx) => {
                      const rt = runtimeTag(m.runtime || m.engineKind)
                      return <span key={m.id || idx} className={`fl-team-tag ${rt.tone}`}>{rt.label}</span>
                    })}
                  </div>
                </button>
              )
            })}
          </div>

          <div className="fl-team-c">
            <label className="fl-team-c fl-team-m">
              <span>编队名称</span>
              <input type="text" className="dsh-fleet-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={activeBlueprint?.name || '例如：支付模块重构小队'} />
            </label>
            <label className="fl-team-c fl-team-m">
              <span className="fl-team-r"><IconFolder size={12} /><span>工作目录（cwd）</span></span>
              <input type="text" className="dsh-fleet-input fl-team-mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~/workspace/project" />
            </label>
            <label className="fl-team-sw">
              <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
              <span className="fl-team-c">
                <strong className="fl-team-r"><IconWorktree size={12} /><span>启用 Git Worktree 隔离</span></strong>
                <span className="fl-team-d">为跨引擎成员分配独立分支与工作目录，降低并行写文件冲突。</span>
              </span>
            </label>
          </div>

          <div className="fl-team-c">
            <strong className="fl-team-m">成员角色预览</strong>
            <div className="fl-team-x">
              {members.map((m, idx) => {
                const rt = runtimeTag(m.runtime || m.engineKind)
                const isLead = m.role === 'lead'
                return (
                  <div key={m.id || idx} className="fl-team-msg fl-team-b">
                    <span>{m.name || m.id}</span>
                    <span className="fl-team-r">
                      <span className={`fl-team-tag${isLead ? ' fl-team-ac' : ''}`}>{isLead ? 'Team Lead' : 'Teammate'}</span>
                      <span className={`fl-team-tag ${rt.tone}`}>{rt.label}</span>
                    </span>
                  </div>
                )
              })}
            </div>
          </div>

          {errorText && <div className="fl-team-err fl-team-er" role="alert">{errorText}</div>}

          <footer className="fl-team-b">
            <span />
            <div className="fl-team-r">
              <button type="button" className="dsh-fleet-btn" onClick={onClose} disabled={submitting}>取消</button>
              <button type="submit" className="dsh-fleet-btn dsh-fleet-btn--primary" disabled={submitting}>
                <IconPlay size={12} />
                <span>{submitting ? '启动中...' : '启动编队'}</span>
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  )

  const portalRoot = typeof document !== 'undefined' ? getPortalRoot() : null
  return portalRoot ? createPortal(drawerContent, portalRoot) : drawerContent
}

export default TeamLauncherDrawer
