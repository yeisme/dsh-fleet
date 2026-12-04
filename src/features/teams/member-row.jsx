/**
 * One compact row per team member (团队协作 · 总览).
 *
 *   ● Alice  [DSH 原生]  负责人   正在评审架构…        …/dsh-fleet/feat-x   上下文 42%   运行中 · 3 分钟
 *                                                  └ on hover / focus: [查看] [发消息] [中断]
 *
 * The row's primary click is 查看 (opens the in-page viewport drawer). 中断 is two-step: the parent arms it on the first
 * click (the label becomes 「再次点击确认中断」) and disarms it after 3 s, so an interrupt is never one stray click away.
 */
import { IconEye, IconMessage, IconStop } from '../../fleet/icons.jsx'

/** `/repo/demo/.worktrees/feat-x` → `…/.worktrees/feat-x` (last two segments). The full path belongs in `title`. */
export function shortPath(cwd) {
  const raw = String(cwd ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!raw) return ''
  const parts = raw.split('/').filter(Boolean)
  return parts.length <= 2 ? raw : `…/${parts.slice(-2).join('/')}`
}

/** 上下文 42% — only when the engine reports it. */
export function contextLabel(percent) {
  return typeof percent === 'number' && Number.isFinite(percent) ? `上下文 ${Math.round(percent)}%` : ''
}

export function MemberRow({
  member,
  engine,
  state,
  since = '',
  summary = '',
  viewable = false,
  viewing = false,
  canInterrupt = false,
  armed = false,
  costLabel = '',
  onView,
  onMessage,
  onInterrupt,
}) {
  const name = member.name || member.id
  const path = shortPath(member.cwd)
  const context = contextLabel(member.contextPercent)
  const act = (fn) => (event) => {
    event?.stopPropagation?.()
    fn?.(member, event)
  }
  return (
    <div
      className={`fl-team-member${viewing ? ' is-viewing' : ''}`}
      data-team-member={member.id || member.paneId}
      data-state={state.key}
      data-viewable={viewable ? 'true' : undefined}
      data-armed={armed ? 'true' : undefined}
      tabIndex={0}
      onClick={viewable ? (event) => onView?.(member, event) : undefined}
      onKeyDown={(event) => {
        if (!viewable || event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onView?.(member, event)
        }
      }}
    >
      <span className="fl-roster-dot" data-state={state.key} title={state.label} />
      <strong className="fl-team-t">{name}</strong>
      <span className={`fl-team-tag ${engine.tone}`}>{engine.label}</span>
      <span className="fl-team-d fl-team-t">{member.role === 'lead' ? '负责人' : '成员'}</span>
      <span className="fl-team-d fl-team-t fl-team-f1" title={summary}>{summary}</span>
      <span className="fl-team-end">
        <span className="fl-team-meta fl-team-d dsh-fleet-num">
          {path && <span className="fl-team-mono fl-team-t" title={member.cwd}>{path}</span>}
          {context && <span title={costLabel ? `上下文占用 · ${costLabel}` : '上下文占用'}>{context}</span>}
          <span>{[state.label, since].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="fl-team-acts">
          {viewable && (
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" data-team-act="view" onClick={act(onView)}>
              <IconEye size={11} /><span>查看</span>
            </button>
          )}
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" data-team-act="message" onClick={act(onMessage)}>
            <IconMessage size={11} /><span>发消息</span>
          </button>
          {canInterrupt && (
            <button
              type="button"
              className={`dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger${armed ? ' is-armed' : ''}`}
              data-team-act="interrupt"
              onClick={act(onInterrupt)}
            >
              <IconStop size={11} /><span>{armed ? '再次点击确认中断' : '中断'}</span>
            </button>
          )}
        </span>
      </span>
    </div>
  )
}
