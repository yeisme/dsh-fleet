/**
 * V7 Context Compaction Divider Card & Agy Swarm Mission Overview Card.
 * - `parseCompactionSystemText`: re-exported pure helper from `./screen-digest.js`.
 * - `CompactionCard`: centered hairline divider with compact compression pill and
 *   smooth CSS Grid (`0fr -> 1fr`) accordion for the compaction summary.
 * - `SwarmMissionCard`: Apple/DSH-grade Swarm overview card compatible with
 *   `metrics.swarm` (`plan.json`), screen-parsed `{ title, state, posts }`, and
 *   inline swarm tool-call groups.
 */
import { useMemo, useState } from 'react'
import { IconChevronRight, IconContext, IconMessage, IconWorktree } from './icons.jsx'
import { normalizeSwarmData, parseCompactionSystemText } from './screen-digest.js'

export { parseCompactionSystemText }

const WORKER_STATUS_LABEL = {
  working: '运行中',
  waiting: '等待中',
  done: '已完成',
  killed: '已结束',
  error: '异常',
  idle: '空闲',
}

function workerDotClass(status) {
  if (status === 'working') return 'dsh-fleet-dot dsh-fleet-dot--working'
  if (status === 'done') return 'dsh-fleet-dot dsh-fleet-dot--success'
  if (status === 'error') return 'dsh-fleet-dot dsh-fleet-dot--error'
  return 'dsh-fleet-dot dsh-fleet-dot--idle'
}

function renderCompactionInline(text) {
  const source = String(text ?? '')
  const out = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let last = 0
  let m
  let key = 0
  while ((m = re.exec(source)) !== null) {
    if (m.index > last) out.push(source.slice(last, m.index))
    const seg = m[0]
    if (seg.startsWith('`')) {
      out.push(<code key={key++}>{seg.slice(1, -1)}</code>)
    } else if (seg.startsWith('**')) {
      out.push(<strong key={key++}>{seg.slice(2, -2)}</strong>)
    }
    last = re.lastIndex
  }
  if (last < source.length) out.push(source.slice(last))
  return out
}

function CompactionSummaryBody({ summary }) {
  const blocks = useMemo(() => {
    const lines = String(summary ?? '').replace(/\r\n/g, '\n').split('\n')
    const out = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      if (!line.trim()) {
        i += 1
        continue
      }
      if (/^#{1,4}\s+/.test(line)) {
        out.push({ type: 'heading', text: line.replace(/^#{1,4}\s+/, '').trim() })
        i += 1
        continue
      }
      if (/^[-*+]\s+/.test(line)) {
        const items = []
        while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^[-*+]\s+/, '').trim())
          i += 1
        }
        out.push({ type: 'ul', items })
        continue
      }
      const para = []
      while (
        i < lines.length
        && lines[i].trim() !== ''
        && !/^#{1,4}\s+/.test(lines[i])
        && !/^[-*+]\s+/.test(lines[i])
      ) {
        para.push(lines[i])
        i += 1
      }
      out.push({ type: 'p', text: para.join('\n') })
    }
    return out
  }, [summary])

  return (
    <div className="dsh-fleet-compaction-md dsh-fleet-md">
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          return <h4 key={idx}>{renderCompactionInline(block.text)}</h4>
        }
        if (block.type === 'ul') {
          return (
            <ul key={idx}>
              {block.items.map((item, ii) => (
                <li key={ii}>{renderCompactionInline(item)}</li>
              ))}
            </ul>
          )
        }
        return <p key={idx}>{renderCompactionInline(block.text)}</p>
      })}
    </div>
  )
}

/**
 * Centered hairline divider card for context compaction events across `agy`, `claude`, `codex`, `pi`.
 */
export function CompactionCard({
  title = '上下文已压缩',
  stats = null,
  summary = '',
  defaultOpen = false,
  renderSummary = null,
}) {
  const cleanSummary = typeof summary === 'string' ? summary.trim() : ''
  const hasSummary = cleanSummary.length > 0
  const [open, setOpen] = useState(() => Boolean(defaultOpen && hasSummary))

  const statList = useMemo(() => {
    if (Array.isArray(stats)) {
      return stats.map((s) => String(s ?? '').trim()).filter(Boolean)
    }
    if (typeof stats === 'string' && stats.trim()) {
      return stats.split(/\s*[·•]\s*/).map((s) => s.trim()).filter(Boolean)
    }
    return []
  }, [stats])

  const pillContent = (
    <>
      <span className="dsh-fleet-compaction-icon">
        <IconContext size={12} />
      </span>
      <span className="dsh-fleet-compaction-title">{title || '上下文已压缩'}</span>
      {statList.length > 0 && (
        <span className="dsh-fleet-compaction-stats dsh-fleet-num">
          {statList.map((stat, idx) => (
            <span key={idx} className="dsh-fleet-compaction-stat">
              <span className="dsh-fleet-compaction-dot" aria-hidden="true">·</span>
              <span>{stat}</span>
            </span>
          ))}
        </span>
      )}
      {hasSummary && (
        <span className={`dsh-fleet-compaction-chev ${open ? 'dsh-fleet-compaction-chev--open' : ''}`}>
          <IconChevronRight size={11} />
        </span>
      )}
    </>
  )

  return (
    <section
      className={`dsh-fleet-compaction ${open ? 'dsh-fleet-compaction--open' : ''}`}
      aria-label={title || '上下文已压缩'}
    >
      <div className="dsh-fleet-compaction-divider">
        <span className="dsh-fleet-compaction-line" aria-hidden="true" />
        {hasSummary ? (
          <button
            type="button"
            className="dsh-fleet-compaction-pill dsh-fleet-compaction-pill--interactive"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            title={open ? '收起压缩摘要' : '展开压缩摘要'}
          >
            {pillContent}
          </button>
        ) : (
          <span className="dsh-fleet-compaction-pill">
            {pillContent}
          </span>
        )}
        <span className="dsh-fleet-compaction-line" aria-hidden="true" />
      </div>

      {hasSummary && (
        <div
          className={`dsh-fleet-accordion ${open ? 'dsh-fleet-accordion--open' : ''}`}
          style={{
            display: 'grid',
            gridTemplateRows: open ? '1fr' : '0fr',
          }}
        >
          <div className="dsh-fleet-accordion-inner" style={{ overflow: 'hidden', minHeight: 0 }}>
            <div className="dsh-fleet-compaction-body">
              {typeof renderSummary === 'function'
                ? renderSummary(cleanSummary)
                : <CompactionSummaryBody summary={cleanSummary} />}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

/**
 * Apple/DSH-grade Swarm orchestration overview card.
 * Compatible with `metrics.swarm` (`plan.json`), screen-parsed `{ title, state, posts }`,
 * and inline swarm tool-call groups.
 */
export function SwarmMissionCard({ swarm, compact = false, defaultOpen = false }) {
  const data = useMemo(() => normalizeSwarmData(swarm), [swarm])
  const hasDetails = Boolean(data && (data.threads.length > 0 || data.timeline.length > 0))
  const [open, setOpen] = useState(() => Boolean(defaultOpen && hasDetails))

  if (!data) return null

  const stateDot = data.state === 'working'
    ? 'dsh-fleet-dot dsh-fleet-dot--working'
    : data.state === 'done'
      ? 'dsh-fleet-dot dsh-fleet-dot--success'
      : data.state === 'error'
        ? 'dsh-fleet-dot dsh-fleet-dot--error'
        : 'dsh-fleet-dot dsh-fleet-dot--idle'

  const headerInner = (
    <>
      <span className="dsh-fleet-swarm-head-main">
        <span className="dsh-fleet-swarm-glyph" aria-hidden="true">
          <IconWorktree size={13} />
        </span>
        <span className="dsh-fleet-swarm-kicker">Swarm</span>
        <span className="dsh-fleet-swarm-title" title={data.title}>
          {data.title}
        </span>
      </span>

      <span className="dsh-fleet-swarm-head-meta">
        <span className={`dsh-fleet-swarm-state dsh-fleet-swarm-state--${data.state}`}>
          <span className={stateDot} />
          <span>{data.stateLabel}</span>
        </span>
        {data.posts !== null && (
          <span className="dsh-fleet-swarm-posts dsh-fleet-num" title={`Board 共 ${data.posts} 条消息`}>
            <IconMessage size={11} />
            <span>{data.posts} posts</span>
          </span>
        )}
        {hasDetails && (
          <span className={`dsh-fleet-swarm-chev ${open ? 'dsh-fleet-swarm-chev--open' : ''}`}>
            <IconChevronRight size={11} />
          </span>
        )}
      </span>
    </>
  )

  return (
    <section
      className={[
        'dsh-fleet-swarm-card',
        compact ? 'dsh-fleet-swarm-card--compact' : '',
        `dsh-fleet-swarm-card--${data.state}`,
        open ? 'dsh-fleet-swarm-card--open' : '',
      ].filter(Boolean).join(' ')}
      aria-label={`Swarm 编排：${data.title}`}
    >
      {hasDetails ? (
        <button
          type="button"
          className="dsh-fleet-swarm-head dsh-fleet-swarm-head--interactive"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {headerInner}
        </button>
      ) : (
        <div className="dsh-fleet-swarm-head">
          {headerInner}
        </div>
      )}

      {data.workers.length > 0 && (
        <div className="dsh-fleet-swarm-workers" role="list" aria-label="Swarm 成员状态">
          {data.workers.map((worker) => {
            const statusText = WORKER_STATUS_LABEL[worker.status] || worker.status
            const tooltip = [
              `${worker.name} · ${statusText}`,
              worker.model ? `[${worker.model}]` : '',
              worker.task || '',
            ].filter(Boolean).join(' — ')
            return (
              <span
                key={worker.name}
                role="listitem"
                className={`dsh-fleet-swarm-worker dsh-fleet-swarm-worker--${worker.status}`}
                title={tooltip}
              >
                <span className={workerDotClass(worker.status)} />
                <span className="dsh-fleet-swarm-worker-name">{worker.name}</span>
              </span>
            )
          })}
        </div>
      )}

      {hasDetails && (
        <div
          className={`dsh-fleet-accordion ${open ? 'dsh-fleet-accordion--open' : ''}`}
          style={{
            display: 'grid',
            gridTemplateRows: open ? '1fr' : '0fr',
          }}
        >
          <div className="dsh-fleet-accordion-inner" style={{ overflow: 'hidden', minHeight: 0 }}>
            <div className="dsh-fleet-swarm-details">
              {data.threads.length > 0 && (
                <div className="dsh-fleet-swarm-threads">
                  {data.threads.map((thread, idx) => (
                    <div key={idx} className="dsh-fleet-swarm-thread">
                      <span className={workerDotClass(thread.status)} />
                      <div className="dsh-fleet-swarm-thread-main">
                        <div className="dsh-fleet-swarm-thread-top">
                          <span className="dsh-fleet-swarm-thread-title">{thread.title}</span>
                          {thread.owner && (
                            <span className="dsh-fleet-swarm-thread-owner">@{thread.owner}</span>
                          )}
                        </div>
                        {thread.goal && (
                          <div className="dsh-fleet-swarm-thread-goal">{thread.goal}</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {data.timeline.length > 0 && (
                <div className="dsh-fleet-swarm-timeline">
                  {data.timeline.map((ev, idx) => (
                    <div key={idx} className="dsh-fleet-swarm-event">
                      <span className={workerDotClass(ev.status)} />
                      {ev.seq !== null && ev.seq !== undefined && (
                        <span className="dsh-fleet-swarm-seq dsh-fleet-num">#{ev.seq}</span>
                      )}
                      {ev.actor && (
                        <span className="dsh-fleet-swarm-actor">{ev.actor}</span>
                      )}
                      <span className="dsh-fleet-swarm-event-text" title={ev.text}>
                        {ev.text}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
