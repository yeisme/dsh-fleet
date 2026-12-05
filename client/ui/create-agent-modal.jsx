/**
 * M7 Lightweight Create External Agent / Git Worktree modal inside Herdr workbench.
 * Strictly 0 DOM when closed. Uses custom pill selectors (zero native dropdown controls).
 */
import React, { useEffect, useState } from 'react'
import { IconClose } from './primitives.jsx'

const AGENT_KINDS = [
  { id: 'agy', label: 'AGY' },
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'pi', label: 'Pi' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'shell', label: '纯 Shell' },
]

export function CreateAgentModal({ open, onClose, machines = [], workspaces = [], sdk, onCreated }) {
  const [machineId, setMachineId] = useState('local')
  const [kind, setKind] = useState('agy')
  const [createWorktree, setCreateWorktree] = useState(false)
  const [cwd, setCwd] = useState('')
  const [branch, setBranch] = useState('')
  const [baseRef, setBaseRef] = useState('')
  const [name, setName] = useState('')
  const [initialPrompt, setInitialPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState(null)

  useEffect(() => {
    if (!open) return
    setError('')
    setReceipt(null)
    const firstWs = workspaces.find((w) => w.machineId === machineId && w.worktree?.repoRoot)
    if (firstWs && !cwd) setCwd(firstWs.worktree.repoRoot)
  }, [open, machineId])

  useEffect(() => {
    if (!open) return
    const onKey = (ev) => { if (ev.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const onlineMachines = machines.filter((m) => m.online)
  const hostChoices = onlineMachines.length > 0 ? onlineMachines : [{ id: 'local', label: '本机' }]

  async function handleSubmit(ev) {
    ev.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setReceipt(null)
    try {
      const res = await sdk.manageHerdr({
        action: 'create-agent',
        machineId,
        kind,
        name,
        cwd,
        createWorktree,
        branch,
        baseRef,
        initialPrompt,
      })
      setReceipt(res)
      if (res?.ok !== false) {
        onCreated?.(res)
        onClose?.()
      } else {
        setError(res.error || '部分步骤失败，已保留已创建的窗格/Worktree')
      }
    } catch (err) {
      setError(String(err?.message ?? err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="df-portal df-modal-backdrop"
      role="presentation"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose?.()
      }}
    >
      <div className="df-modal df-modal--compact" role="dialog" aria-modal="true" aria-label="新建外部 Agent">
        <div className="df-modal-head">
          <span className="df-title">新建 Herdr Agent / Worktree</span>
          <button type="button" className="df-icon-btn" aria-label="关闭" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </div>

        <form className="df-drawer-body" onSubmit={handleSubmit}>
          {error && <div className="df-modal-error">{error}</div>}
          {receipt?.paneId && receipt?.ok === false && (
            <div className="df-inline-bar df-inline-bar--muted">
              已创建窗格 {receipt.paneId}（工作区 {receipt.workspaceId || '—'}），可在名册中直接打开或重试启动。
            </div>
          )}

          <div className="df-set-sec">
            <div className="df-set-title">目标主机</div>
            <div className="df-pill-group">
              {hostChoices.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`df-pill${machineId === m.id ? ' is-active' : ''}`}
                  onClick={() => setMachineId(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="df-set-sec">
            <div className="df-set-title">Agent 类型</div>
            <div className="df-pill-group">
              {AGENT_KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  className={`df-pill${kind === k.id ? ' is-active' : ''}`}
                  onClick={() => setKind(k.id)}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </div>

          <div className="df-set-sec">
            <div className="df-set-title">工作目录与隔离</div>
            <div className="df-pill-group">
              <button type="button" className={`df-pill${!createWorktree ? ' is-active' : ''}`} onClick={() => setCreateWorktree(false)}>
                普通工作区
              </button>
              <button type="button" className={`df-pill${createWorktree ? ' is-active' : ''}`} onClick={() => setCreateWorktree(true)}>
                新建 Git Worktree
              </button>
            </div>
            <input
              className="df-input"
              placeholder={createWorktree ? 'Git 仓库路径（如 ~/workspace/dsh-fleet）' : '工作目录路径（留空默认主目录）'}
              value={cwd}
              required={createWorktree}
              onChange={(e) => setCwd(e.target.value)}
            />
            {createWorktree && (
              <>
                <input className="df-input" placeholder="新分支名（如 feat/my-task）" value={branch} required onChange={(e) => setBranch(e.target.value)} />
                <input className="df-input" placeholder="基准分支/Ref（可选，默认 HEAD）" value={baseRef} onChange={(e) => setBaseRef(e.target.value)} />
              </>
            )}
          </div>

          <div className="df-set-sec">
            <div className="df-set-title">名称与首条任务（可选）</div>
            <input className="df-input" placeholder="自定义名称（如 reviewer）" value={name} onChange={(e) => setName(e.target.value)} />
            {kind !== 'shell' && (
              <input className="df-input" placeholder="启动后立即发送的首条任务指令（可选）" value={initialPrompt} onChange={(e) => setInitialPrompt(e.target.value)} />
            )}
          </div>

          <div className="df-modal-foot-end">
            <button type="button" className="df-btn" onClick={onClose}>取消</button>
            <button type="submit" className="df-btn df-btn--primary" disabled={busy}>
              {busy ? '创建并启动中…' : '创建并启动'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
