/**
 * Collapsible right inspector (V7) showing Session Identity (with inline rename),
 * Runtime Model/Mode & Swarm orchestration summary, Workspace/Branch coordinates,
 * and live session telemetry metrics. Zero gate clutter.
 */
import { useEffect, useState } from 'react'
import { formatElapsed } from '../../lib/fleet/attention.js'
import { formatTokensCompact } from './composer-helpers.js'
import {
  extractRuntimeBadge,
  extractSwarmSummary,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconGitBranch,
  IconLock,
  IconServer,
  IconSliders,
  IconTerminal,
  IconWorktree,
} from './icons.jsx'

const AGENT_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function resolveMetricsSummary(pane, metricsProp) {
  const src = (metricsProp && typeof metricsProp === 'object')
    ? metricsProp
    : (pane?.metrics && typeof pane.metrics === 'object' ? pane.metrics : null)
  const usage = src?.usage || pane?.usage || null
  const context = src?.context || pane?.context || null

  const turns = finite(src?.turns)
    ? src.turns
    : finite(usage?.turns)
      ? usage.turns
      : finite(pane?.turns)
        ? pane.turns
        : null

  const totalTokens = finite(usage?.totalTokens)
    ? usage.totalTokens
    : finite(src?.totalTokens)
      ? src.totalTokens
      : null

  let cacheHitPercent = null
  if (finite(usage?.cacheHitPercent)) {
    cacheHitPercent = Math.round(usage.cacheHitPercent)
  } else if (finite(src?.cacheHitPercent)) {
    cacheHitPercent = Math.round(src.cacheHitPercent)
  } else if (usage) {
    const cr = finite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
    const uc = finite(usage.uncachedInputTokens) ? usage.uncachedInputTokens : 0
    const cw = finite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0
    const denom = cr + uc + cw
    if (denom > 0) cacheHitPercent = Math.round((cr / denom) * 100)
  }

  let contextPercent = null
  if (finite(context?.percent)) contextPercent = Math.round(context.percent)
  else if (finite(context?.usedPercent)) contextPercent = Math.round(context.usedPercent)
  else if (finite(src?.contextPercent)) contextPercent = Math.round(src.contextPercent)
  else if (finite(pane?.contextPercent)) contextPercent = Math.round(pane.contextPercent)

  const latencyP50Ms = finite(src?.latencyP50Ms) ? Math.round(src.latencyP50Ms) : null
  const tokensPerSec = finite(src?.tokensPerSec)
    ? Math.round(src.tokensPerSec * 10) / 10
    : finite(usage?.tokensPerSec)
      ? Math.round(usage.tokensPerSec * 10) / 10
      : null

  const hasAny = (
    turns !== null ||
    totalTokens !== null ||
    cacheHitPercent !== null ||
    contextPercent !== null ||
    latencyP50Ms !== null ||
    tokensPerSec !== null
  )
  return hasAny ? { turns, totalTokens, cacheHitPercent, contextPercent, latencyP50Ms, tokensPerSec } : null
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

export function Inspector({ pane, now, metrics = null, onAct, onRenamePane = null, onClose }) {
  const initialTitle = pane ? (typeof onRenamePane === 'function' ? paneDisplayTitle(pane) : (pane.agent?.name ?? '')) : ''
  const [nameInput, setNameInput] = useState(initialTitle)
  const [renaming, setRenaming] = useState(false)
  const [renameMsg, setRenameMsg] = useState('')

  useEffect(() => {
    const nextVal = pane ? (typeof onRenamePane === 'function' ? paneDisplayTitle(pane) : (pane.agent?.name ?? '')) : ''
    setNameInput(nextVal)
    setRenameMsg('')
  }, [pane?.id, pane?.sessionTitle, pane?.title, pane?.agent?.name, onRenamePane])

  if (!pane) return null

  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const machine = paneMachineKey(pane)
  const isRemote = Boolean(pane.isRemote || machine !== 'local')
  const isBot = isBotPane(pane)
  const isShell = pane.agent === null
  const runtime = extractRuntimeBadge(pane, metrics)
  const swarm = extractSwarmSummary(pane, metrics)
  const metricsSummary = resolveMetricsSummary(pane, metrics)
  const supportsTitleRename = typeof onRenamePane === 'function'

  async function handleRename(e) {
    e.preventDefault()
    const next = nameInput.trim()
    if (!next) {
      setRenameMsg('名称不能为空')
      return
    }
    if (!supportsTitleRename && !AGENT_NAME_RE.test(next)) {
      setRenameMsg('名称需匹配 ^[a-z][a-z0-9_-]{0,31}$')
      return
    }
    setRenaming(true)
    setRenameMsg('')
    try {
      const res = supportsTitleRename
        ? await onRenamePane(pane.id, next)
        : await onAct?.({ verb: 'rename', pane: pane.id, name: next })
      if (!res || res.ok !== false) setRenameMsg('已更新名称')
      else setRenameMsg(res.message || res.reason || '重命名失败')
    } finally {
      setRenaming(false)
    }
  }

  return (
    <aside className="dsh-fleet-inspector" aria-label="面板详情">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span className="dsh-fleet-section-title">详情 · {pane.id}</span>
        {onClose && (
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onClose}>
            收起
          </button>
        )}
      </div>

      {/* 1. Session Identity */}
      <section className="dsh-fleet-section">
        <div className="dsh-fleet-section-title">会话身份</div>
        <div className="dsh-fleet-inspector-identity" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <span style={{ paddingTop: 2, flexShrink: 0 }}>
            {isShell ? (
              <IconTerminal size={15} style={{ color: 'var(--fleet-text-3)' }} />
            ) : (
              <AgentGlyph kind={pane.agent?.kind} isBot={isBot} isRemote={isRemote} size={16} />
            )}
          </span>
          <div style={{ minWidth: 0, flex: '1 1 auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
            <strong style={{ fontSize: 13, fontWeight: 600, wordBreak: 'break-word' }}>{title}</strong>
            {brief && (
              <span style={{ fontSize: 11.5, color: 'var(--fleet-text-2)', lineHeight: 1.4 }}>{brief}</span>
            )}
          </div>
        </div>

        <div className="dsh-fleet-kv">
          <span className="dsh-fleet-kv-k">类型</span>
          <span className="dsh-fleet-kv-v">{isShell ? 'Shell 终端' : (isBot ? '外部 Bot' : pane.agent.kind)}</span>
          {pane.agent?.display && (
            <>
              <span className="dsh-fleet-kv-k">展示名</span>
              <span className="dsh-fleet-kv-v">{pane.agent.display}</span>
            </>
          )}
          {pane.agent?.name && (
            <>
              <span className="dsh-fleet-kv-k">标识</span>
              <span className="dsh-fleet-kv-v" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>@{pane.agent.name}</span>
            </>
          )}
          {pane.agent?.session && (
            <>
              <span className="dsh-fleet-kv-k">会话来源</span>
              <span className="dsh-fleet-kv-v">{pane.agent.session.source} ({pane.agent.session.kind})</span>
            </>
          )}
          <span className="dsh-fleet-kv-k">写权限</span>
          <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {!pane.writable && <IconLock size={10} />}
            <span>{pane.writable ? '可写' : `只读 (${pane.writableReason ?? 'unknown'})`}</span>
          </span>
        </div>

        {(supportsTitleRename || (pane.agent && pane.writable)) && (
          <form onSubmit={handleRename} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            <label className="dsh-fleet-section-title" htmlFor={`fleet-rename-${pane.id}`}>
              {supportsTitleRename ? '重命名会话标题' : '重命名 Agent'}
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id={`fleet-rename-${pane.id}`}
                type="text"
                className="dsh-fleet-approval-input"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={supportsTitleRename ? '输入会话名称…' : 'my-agent-name'}
                disabled={renaming}
              />
              <button type="submit" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={renaming}>
                保存
              </button>
            </div>
            {renameMsg && (
              <span style={{ fontSize: 11, color: 'var(--fleet-text-2)' }}>{renameMsg}</span>
            )}
          </form>
        )}
      </section>

      {/* 2. Runtime Model / Mode & Swarm */}
      {(runtime || swarm || pane.agent) && (
        <section className="dsh-fleet-section">
          <div className="dsh-fleet-section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <IconSliders size={11} />
            <span>运行态与模型</span>
          </div>
          {runtime ? (
            <div className="dsh-fleet-kv">
              {runtime.mode && (
                <>
                  <span className="dsh-fleet-kv-k">模式</span>
                  <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: runtime.modeColor }} />
                    <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11.5 }}>{runtime.mode}</span>
                  </span>
                </>
              )}
              {runtime.profile && (
                <>
                  <span className="dsh-fleet-kv-k">角色</span>
                  <span className="dsh-fleet-kv-v">{runtime.profile}</span>
                </>
              )}
              {runtime.model && (
                <>
                  <span className="dsh-fleet-kv-k">模型</span>
                  <span className="dsh-fleet-kv-v" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11.5 }}>{runtime.model}</span>
                </>
              )}
              {runtime.effort && (
                <>
                  <span className="dsh-fleet-kv-k">推理强度</span>
                  <span className="dsh-fleet-kv-v">
                    <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5 }}>{runtime.effort}</span>
                  </span>
                </>
              )}
            </div>
          ) : (
            <div className="dsh-fleet-kv">
              <span className="dsh-fleet-kv-k">交互就绪</span>
              <span className="dsh-fleet-kv-v">
                {pane.agent?.interactiveReady === null || pane.agent?.interactiveReady === undefined
                  ? '未知'
                  : (pane.agent.interactiveReady ? '是' : '否')}
              </span>
            </div>
          )}

          {swarm && (
            <div
              className="dsh-fleet-inspector-swarm dsh-fleet-num"
              style={{
                marginTop: 6,
                padding: '7px 9px',
                borderRadius: 8,
                border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 28%, var(--fleet-border))',
                background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 6%, transparent)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11.5 }}>
                <strong style={{ fontWeight: 580 }}>{swarm.title}</strong>
                <span className="dsh-fleet-pill">{swarm.state}</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--fleet-text-2)' }}>
                {swarm.totalWorkers > 0 ? `成员 ${swarm.totalWorkers}（运行 ${swarm.activeWorkers} · 完成 ${swarm.doneWorkers}）` : 'Swarm 协作会话'}
                {swarm.posts !== null ? ` · Board ${swarm.posts} 帖` : ''}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 3. Workspace & Branch */}
      <section className="dsh-fleet-section">
        <div className="dsh-fleet-section-title">工作区与分支</div>
        <div className="dsh-fleet-kv">
          <span className="dsh-fleet-kv-k">主机</span>
          <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconServer size={11} />
            <span>{isRemote ? machine : '本机'}</span>
          </span>
          <span className="dsh-fleet-kv-k">工作区</span>
          <span className="dsh-fleet-kv-v">{pane.workspaceLabel} / {pane.tabLabel}</span>
          {pane.branch && (
            <>
              <span className="dsh-fleet-kv-k">分支</span>
              <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>
                <IconGitBranch size={11} />
                <span>{pane.branch}</span>
              </span>
            </>
          )}
          {pane.worktree && (
            <>
              <span className="dsh-fleet-kv-k">Worktree</span>
              <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>
                <IconWorktree size={11} />
                <span>{pane.worktree}</span>
              </span>
            </>
          )}
          <span className="dsh-fleet-kv-k">目录</span>
          <span className="dsh-fleet-kv-v" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>{pane.cwd}</span>
          <span className="dsh-fleet-kv-k">状态</span>
          <span className="dsh-fleet-kv-v">{pane.status}{pane.stalled ? '（停滞）' : ''}</span>
          <span className="dsh-fleet-kv-k">持续时长</span>
          <span className="dsh-fleet-kv-v dsh-fleet-num">{formatElapsed(now - pane.stateSince)}</span>
          <span className="dsh-fleet-kv-k">最近输出</span>
          <span className="dsh-fleet-kv-v dsh-fleet-num">
            {pane.outputAt !== null ? `${formatElapsed(now - pane.outputAt)} 前` : '—'}
          </span>
          <span className="dsh-fleet-kv-k">Revision</span>
          <span className="dsh-fleet-kv-v dsh-fleet-num">#{pane.revision}</span>
        </div>
      </section>

      {/* 4. Metrics Summary */}
      <section className="dsh-fleet-section">
        <div className="dsh-fleet-section-title">会话遥测摘要</div>
        {metricsSummary ? (
          <div className="dsh-fleet-inspector-metrics dsh-fleet-num" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="dsh-fleet-kv">
              {metricsSummary.turns !== null && (
                <>
                  <span className="dsh-fleet-kv-k">轮次</span>
                  <span className="dsh-fleet-kv-v">{metricsSummary.turns}</span>
                </>
              )}
              {metricsSummary.totalTokens !== null && (
                <>
                  <span className="dsh-fleet-kv-k">Token 总量</span>
                  <span className="dsh-fleet-kv-v">{formatTokensCompact(metricsSummary.totalTokens)}</span>
                </>
              )}
              {metricsSummary.cacheHitPercent !== null && (
                <>
                  <span className="dsh-fleet-kv-k">缓存命中</span>
                  <span
                    className="dsh-fleet-kv-v"
                    style={{
                      color: metricsSummary.cacheHitPercent >= 70
                        ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                        : 'var(--fleet-text)',
                    }}
                  >
                    {metricsSummary.cacheHitPercent}%
                  </span>
                </>
              )}
              {metricsSummary.tokensPerSec !== null && (
                <>
                  <span className="dsh-fleet-kv-k">生成速率</span>
                  <span className="dsh-fleet-kv-v">{metricsSummary.tokensPerSec} tok/s</span>
                </>
              )}
              {metricsSummary.latencyP50Ms !== null && (
                <>
                  <span className="dsh-fleet-kv-k">P50 响应</span>
                  <span className="dsh-fleet-kv-v">{formatElapsed(metricsSummary.latencyP50Ms)}</span>
                </>
              )}
            </div>

            {metricsSummary.contextPercent !== null && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--fleet-text-2)' }}>
                  <span>上下文窗口占用</span>
                  <strong
                    style={{
                      color: metricsSummary.contextPercent >= 80
                        ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                        : metricsSummary.contextPercent >= 65
                          ? 'var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked))'
                          : 'var(--fleet-text)',
                    }}
                  >
                    {metricsSummary.contextPercent}%
                  </strong>
                </div>
                <div style={{ height: 4, borderRadius: 999, background: 'var(--fleet-border)', overflow: 'hidden' }}>
                  <div
                    style={{
                      height: '100%',
                      width: `${Math.max(2, Math.min(100, metricsSummary.contextPercent))}%`,
                      background: metricsSummary.contextPercent >= 80
                        ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                        : metricsSummary.contextPercent >= 65
                          ? 'var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked))'
                          : 'var(--dsw-alias-state-business-primary, var(--fleet-accent))',
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>等待会话遥测样本</span>
        )}
      </section>
    </aside>
  )
}
