/**
 * High-craft Agent Transcript Timeline for ACP & Multi-Agent sessions.
 *
 * Implements:
 *  - `AgentHandoffDivider`: centered hairline divider `─── [Glyph] A 切换至 [Glyph] B ───`
 *  - `ToolRunGroup`: collapsible aggregated tool execution group with rounded L-shaped tree connectors,
 *    middle-ellipsis paths, and right-aligned tabular durations (`15 毫秒`, `4.3 秒`, `43 秒`).
 *  - `InlineStepsRow`: compact `Steps · x/y` progress bar with expandable checklist.
 *  - `LiveThinkingIndicator`: live ticking `思考 ··· N 秒` indicator & collapsible past thinking.
 *  - `TurnScrubberRail`: minimalist left-edge vertical dash rail for quick turn navigation.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AgentGlyph,
  IconCheckCircle,
  IconChevronRight,
  IconEye,
  IconFile,
  IconTerminal,
} from '../ui/primitives/icons.jsx'

function IconSearchMini({ size = 13 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 10.5L13.8 13.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

export function formatDurationCompact(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} 毫秒`
  const secs = ms / 1000
  if (secs < 10) return `${secs.toFixed(1).replace(/\.0$/, '')} 秒`
  if (secs < 60) return `${Math.round(secs)} 秒`
  const mins = Math.floor(secs / 60)
  const rem = Math.round(secs % 60)
  return rem > 0 ? `${mins} 分 ${rem} 秒` : `${mins} 分`
}

export function compactMiddlePath(raw, maxLen = 42) {
  const value = String(raw ?? '').trim()
  if (!value || value.length <= maxLen) return value
  if (value.includes('/')) {
    const segs = value.split('/').filter(Boolean)
    if (segs.length >= 3) {
      const tail = segs.slice(-3).join('/')
      if (tail.length + 4 <= maxLen) return `.../${tail}`
      const tail2 = segs.slice(-2).join('/')
      if (tail2.length + 4 <= maxLen) return `.../${tail2}`
    }
  }
  return `${value.slice(0, maxLen - 1)}…`
}

function classifyStepCategory(step) {
  const explicit = String(step?.toolCategory ?? '').toLowerCase()
  if (['read', 'run', 'edit', 'search', 'other'].includes(explicit)) return explicit
  const combined = `${String(step?.verb ?? '')} ${String(step?.toolName ?? '')} ${String(step?.title ?? '')}`.toLowerCase()
  if (/\b(exec|execute|bash|shell|run|command|terminal|sh|zsh|cmd)\b/.test(combined)) return 'run'
  if (/\b(edit|write|patch|replace|create|delete|remove|rename|move|apply)\b/.test(combined)) return 'edit'
  if (/\b(search|grep|glob|find|ripgrep|rg|fetch|web|browse)\b/.test(combined)) return 'search'
  if (/\b(read|view|open|cat|inspect|list|ls|stat)\b/.test(combined) || step?.path) return 'read'
  return 'other'
}

export function summarizeToolGroup(steps = []) {
  const counts = { run: 0, read: 0, edit: 0, search: 0, other: 0 }
  let totalMs = 0
  let hasMs = false
  for (const step of steps) {
    const cat = classifyStepCategory(step)
    counts[cat] = (counts[cat] || 0) + 1
    if (typeof step.durationMs === 'number' && Number.isFinite(step.durationMs)) {
      totalMs += step.durationMs
      hasMs = true
    }
  }
  const parts = []
  if (counts.read > 0) parts.push(`查看了 ${counts.read} 个文件`)
  if (counts.run > 0) parts.push(`运行了 ${counts.run} 条命令`)
  if (counts.edit > 0) parts.push(`修改了 ${counts.edit} 个文件`)
  if (counts.search > 0) parts.push(`检索了 ${counts.search} 次`)
  if (counts.other > 0) parts.push(`执行了 ${counts.other} 个工具`)
  const summary = parts.length > 0 ? parts.join('，') : `执行了 ${steps.length} 个步骤`
  return {
    summary,
    stepCount: steps.length,
    totalMs: hasMs ? totalMs : null,
    primaryCategory: counts.run > 0 && counts.read === 0 ? 'run' : (counts.read > 0 ? 'read' : 'run'),
  }
}

function StepIcon({ category }) {
  if (category === 'read') return <IconEye size={13} />
  if (category === 'search') return <IconSearchMini size={13} />
  if (category === 'edit') return <IconFile size={13} />
  return <IconTerminal size={13} />
}

function stepVerbLabel(category) {
  if (category === 'read') return 'Read'
  if (category === 'run') return 'Run'
  if (category === 'edit') return 'Edit'
  if (category === 'search') return 'Search'
  return 'Tool'
}

const SUMMARY_BTN_STYLE = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  width: '100%',
  padding: '4px 2px',
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--fl-text-1)',
  font: '500 13px/1.45 inherit',
  textAlign: 'left',
  cursor: 'pointer',
}

const ROW_CLUSTER_STYLE = { display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }
const META_RIGHT_STYLE = { display: 'inline-flex', alignItems: 'center', gap: 7, flexShrink: 0, color: 'var(--fl-text-2)', fontSize: 12, fontWeight: 400 }
const DUR_STYLE = { fontVariantNumeric: 'tabular-nums', color: 'var(--fl-text-2)', whiteSpace: 'nowrap' }

export function AgentHandoffDivider({ from, to, contextTurns = 0 }) {
  const fromKind = from?.kind || 'acp'
  const toKind = to?.kind || 'acp'
  const fromLabel = from?.label || fromKind
  const toLabel = to?.label || toKind
  const title = contextTurns > 0
    ? `${fromLabel} 切换至 ${toLabel} · 已续接最近 ${contextTurns} 轮上下文`
    : `${fromLabel} 切换至 ${toLabel}`
  return (
    <div
      className="fl-at-handoff"
      role="separator"
      aria-label={title}
      title={title}
      data-agent-handoff="true"
      style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '8px 0' }}
    >
      <span style={{ flex: 1, height: 1, background: 'var(--fl-edge)' }} aria-hidden="true" />
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, whiteSpace: 'nowrap' }}>
        <AgentGlyph kind={fromKind} size={14} />
        <span style={{ fontWeight: 500, color: 'var(--fl-text-2)' }}>{fromLabel}</span>
        <span style={{ color: 'var(--fl-text-2)', fontSize: 12 }}>切换至</span>
        <AgentGlyph kind={toKind} size={14} />
        <span style={{ fontWeight: 600, color: 'var(--fl-text-1)' }}>{toLabel}</span>
      </span>
      <span style={{ flex: 1, height: 1, background: 'var(--fl-edge)' }} aria-hidden="true" />
    </div>
  )
}

export function InlineStepsRow({ entries = [], durationMs = null }) {
  const [open, setOpen] = useState(false)
  if (!Array.isArray(entries) || entries.length === 0) return null
  const completed = entries.filter((e) => e?.status === 'completed').length
  const active = entries.find((e) => e?.status === 'in_progress') ?? entries.find((e) => e?.status !== 'completed') ?? entries[0]
  const headline = String(active?.content ?? active?.text ?? '').trim()
  const dur = formatDurationCompact(durationMs)
  return (
    <div className="fl-at-steps" data-agent-steps="true">
      <button
        type="button"
        style={SUMMARY_BTN_STYLE}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span style={ROW_CLUSTER_STYLE}>
          <span style={{ display: 'inline-flex', color: 'var(--fl-text-2)', flexShrink: 0 }}><IconCheckCircle size={13} /></span>
          <strong style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>Steps · {completed}/{entries.length}</strong>
          {headline && (
            <span style={{ color: 'var(--fl-text-2)', fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {compactMiddlePath(headline, 46)}
            </span>
          )}
        </span>
        <span style={META_RIGHT_STYLE}>
          {dur && <span style={DUR_STYLE}>{dur}</span>}
          <IconChevronRight size={12} style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .14s' }} />
        </span>
      </button>
      {open && (
        <ul className="fl-at-tree">
          {entries.map((entry, idx) => {
            const st = String(entry?.status || 'pending').toLowerCase()
            const isDone = st === 'completed'
            const isActive = st === 'in_progress'
            return (
              <li
                key={idx}
                className="fl-at-tree-item"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  fontSize: 12.5,
                  color: isDone ? 'var(--fl-tone-ok, #16a34a)' : isActive ? 'var(--fl-text-1)' : 'var(--fl-text-2)',
                  fontWeight: isActive ? 500 : 400,
                }}
              >
                <span aria-hidden="true">{isDone ? '✓' : isActive ? '•' : '○'}</span>
                <span>{entry?.content ?? entry?.text ?? ''}</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function ToolRunGroup({ steps = [], defaultOpen = false, onOpenFile = null }) {
  const [open, setOpen] = useState(defaultOpen)
  const [expandedStepKey, setExpandedStepKey] = useState(null)
  const meta = useMemo(() => summarizeToolGroup(steps), [steps])
  if (!Array.isArray(steps) || steps.length === 0) return null
  const totalDur = formatDurationCompact(meta.totalMs)

  return (
    <div className="fl-at-tool-group" data-tool-group="true" data-step-count={meta.stepCount}>
      <button
        type="button"
        style={SUMMARY_BTN_STYLE}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span style={ROW_CLUSTER_STYLE}>
          <span style={{ display: 'inline-flex', color: 'var(--fl-text-2)', flexShrink: 0 }}><StepIcon category={meta.primaryCategory} /></span>
          <span>{meta.summary}</span>
        </span>
        <span style={META_RIGHT_STYLE}>
          {totalDur && <span style={DUR_STYLE}>{totalDur}</span>}
          <span style={{ whiteSpace: 'nowrap' }}>{meta.stepCount} 个步骤</span>
          <IconChevronRight size={12} style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .14s' }} />
        </span>
      </button>
      {open && (
        <ul className="fl-at-tree" data-tool-tree="true">
          {steps.map((step, idx) => {
            const key = step.id || `${idx}`
            const cat = classifyStepCategory(step)
            const verb = stepVerbLabel(cat)
            const rawTarget = step.path || step.toolName || step.title || ''
            const compactTarget = compactMiddlePath(rawTarget, 44)
            const dur = formatDurationCompact(step.durationMs)
            const isStepOpen = expandedStepKey === key
            const isErr = step.outcome === 'error' || step.toolStatus === 'failed' || step.toolStatus === 'error'
            const hasDetail = Boolean(step.text || step.diff?.patch)
            return (
              <li key={key} className="fl-at-tree-item">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 24 }}>
                  <button
                    type="button"
                    title={rawTarget}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1, padding: '2px 4px', border: 0, borderRadius: 5, background: 'transparent', color: 'var(--fl-text-1)', font: '12.5px/1.35 inherit', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => {
                      if (cat === 'read' && step.path && typeof onOpenFile === 'function') {
                        onOpenFile({ target: step.path, source: 'acp-tool-tree' })
                        return
                      }
                      if (hasDetail) setExpandedStepKey((prev) => (prev === key ? null : key))
                    }}
                  >
                    <span style={{ display: 'inline-flex', color: 'var(--fl-text-2)', flexShrink: 0 }}><StepIcon category={cat} /></span>
                    <strong style={{ fontWeight: 600, flexShrink: 0, color: isErr ? 'var(--fl-tone-blocked)' : 'inherit' }}>{verb}</strong>
                    <span style={{ color: 'var(--fl-text-2)', fontFamily: 'var(--fleet-mono, ui-monospace, monospace)', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {compactTarget}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-expanded={hasDetail ? isStepOpen : undefined}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: 0, background: 'transparent', color: 'var(--fl-text-2)', fontSize: 12, cursor: 'pointer', flexShrink: 0 }}
                    onClick={() => { if (hasDetail) setExpandedStepKey((prev) => (prev === key ? null : key)) }}
                  >
                    {dur && <span style={DUR_STYLE}>{dur}</span>}
                    <IconChevronRight size={11} style={{ transform: isStepOpen ? 'rotate(90deg)' : 'none', transition: 'transform .14s' }} />
                  </button>
                </div>
                {isStepOpen && hasDetail && (
                  <pre style={{ margin: '4px 0 4px 20px', padding: '8px 10px', border: '1px solid var(--fl-edge)', borderRadius: 7, background: 'var(--fl-bg-sheet)', fontFamily: 'var(--fleet-mono, ui-monospace, monospace)', fontSize: 11.5, lineHeight: 1.45, overflowX: 'auto', maxHeight: 220 }}>
                    {step.diff?.patch || step.text}
                  </pre>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function LiveThinkingIndicator({ active = false, startedAt = null, text = '', durationMs = null }) {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])

  const elapsedMs = active
    ? Math.max(1000, now - (typeof startedAt === 'number' && Number.isFinite(startedAt) ? startedAt : now))
    : durationMs
  const durLabel = formatDurationCompact(elapsedMs)

  if (!active && !text) return null

  return (
    <div data-thinking-indicator={active ? 'live' : 'done'}>
      <button
        type="button"
        aria-expanded={open}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 2px', border: 0, background: 'transparent', color: active ? 'var(--fl-text-1)' : 'var(--fl-text-2)', font: '500 12.5px inherit', cursor: 'pointer' }}
        onClick={() => { if (text) setOpen((v) => !v) }}
      >
        <span>{active ? '思考' : '已思考'}</span>
        {active && (
          <span style={{ display: 'inline-flex', gap: 2.5 }} aria-hidden="true">
            <i className="fl-at-dot" style={{ width: 3, height: 3, borderRadius: 9, background: 'currentColor' }} />
            <i className="fl-at-dot" style={{ width: 3, height: 3, borderRadius: 9, background: 'currentColor', animationDelay: '.2s' }} />
            <i className="fl-at-dot" style={{ width: 3, height: 3, borderRadius: 9, background: 'currentColor', animationDelay: '.4s' }} />
          </span>
        )}
        {durLabel && <span style={DUR_STYLE}>{durLabel}</span>}
        {text && <IconChevronRight size={11} style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .14s' }} />}
      </button>
      {open && text && (
        <div style={{ margin: '4px 0 0 8px', padding: '8px 10px', borderLeft: '2px solid var(--fl-edge-strong)', color: 'var(--fl-text-2)', fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {text}
        </div>
      )}
    </div>
  )
}

export function groupTranscriptBlocks(frames = []) {
  const blocks = []
  let pendingTools = []

  const flushTools = () => {
    if (pendingTools.length === 0) return
    blocks.push({
      type: 'tool-group',
      id: `tg-${pendingTools[0].id || blocks.length}`,
      steps: pendingTools,
      at: pendingTools[0].at ?? null,
    })
    pendingTools = []
  }

  for (let i = 0; i < (Array.isArray(frames) ? frames.length : 0); i += 1) {
    const f = frames[i]
    if (!f || typeof f !== 'object') continue
    const kind = String(f.kind || f.type || '').toLowerCase()

    if (kind === 'handoff') {
      flushTools()
      blocks.push({
        type: 'handoff',
        id: f.id || `handoff-${i}`,
        from: f.from,
        to: f.to,
        contextTurns: f.contextTurns ?? 0,
        at: f.at ?? null,
      })
      continue
    }

    if (kind === 'plan' || (Array.isArray(f.plan) && f.plan.length > 0)) {
      flushTools()
      blocks.push({
        type: 'steps',
        id: f.id || `steps-${i}`,
        entries: Array.isArray(f.plan) ? f.plan : [],
        durationMs: f.durationMs ?? f.ms ?? null,
        at: f.at ?? null,
      })
      continue
    }

    if (kind === 'tool_call' || kind === 'tool_result' || kind === 'tool' || kind === 'work' || kind === 'diff') {
      if (kind === 'work' && Array.isArray(f.rows) && f.rows.length > 0) {
        for (let r = 0; r < f.rows.length; r += 1) {
          const row = f.rows[r]
          pendingTools.push({
            id: `${f.id || i}-r${r}`,
            verb: row.verb,
            toolName: row.object || row.verb,
            path: row.path || null,
            outcome: row.outcome || null,
            durationMs: typeof row.ms === 'number' ? row.ms : null,
            toolCategory: row.toolCategory || null,
            at: f.at ?? null,
          })
        }
      } else {
        const callId = f.toolCallId || f.callId || f.id || `t-${i}`
        const prevIdx = pendingTools.findIndex((s) => s.toolCallId && s.toolCallId === callId)
        const step = {
          id: f.id || `t-${i}`,
          toolCallId: callId,
          verb: f.verb || f.toolKind || f.kind,
          toolName: f.toolName || f.title || f.path || 'tool',
          path: f.path || null,
          outcome: f.outcome || null,
          toolStatus: f.toolStatus || f.status || null,
          durationMs: typeof f.durationMs === 'number' ? f.durationMs : (typeof f.ms === 'number' ? f.ms : null),
          toolCategory: f.toolCategory || null,
          text: f.text || '',
          diff: f.diff || null,
          at: f.at ?? null,
        }
        if (prevIdx >= 0) {
          pendingTools[prevIdx] = { ...pendingTools[prevIdx], ...step }
        } else {
          pendingTools.push(step)
        }
      }
      continue
    }

    if (kind === 'thinking' || kind === 'reasoning' || kind === 'thought') {
      flushTools()
      blocks.push({
        type: 'thinking',
        id: f.id || `think-${i}`,
        text: String(f.text || ''),
        durationMs: f.durationMs ?? f.ms ?? null,
        at: f.at ?? null,
      })
      continue
    }

    if (kind === 'approval' || kind === 'permission_request' || kind === 'permissionrequest') {
      continue
    }

    flushTools()
    blocks.push({
      type: f.role === 'user' ? 'user' : 'assistant',
      id: f.id || `msg-${i}`,
      text: String(f.text || ''),
      at: f.at ?? null,
    })
  }
  flushTools()
  return blocks
}

export function TurnScrubberRail({ blocks = [], activeIndex = 0, onJump }) {
  const markers = useMemo(
    () => blocks
      .map((block, index) => ({ block, index }))
      .filter(({ block }) => block.type === 'user' || block.type === 'handoff' || block.type === 'tool-group' || block.type === 'steps'),
    [blocks],
  )
  if (markers.length < 3) return null
  return (
    <nav
      className="fl-at-scrubber"
      aria-label="对话节点导航"
      data-turn-scrubber="true"
      style={{ position: 'sticky', top: '38%', alignSelf: 'flex-start', marginLeft: -20, marginRight: 8, display: 'flex', flexDirection: 'column', gap: 5, padding: '4px 0' }}
    >
      {markers.map(({ block, index }) => {
        const isActive = index === activeIndex
        const isHandoff = block.type === 'handoff'
        const label = block.type === 'handoff'
          ? `${block.from?.label || ''} 切换至 ${block.to?.label || ''}`
          : block.type === 'tool-group'
            ? summarizeToolGroup(block.steps).summary
            : block.type === 'steps'
              ? `Steps · ${block.entries.length}`
              : (block.text || '用户消息').slice(0, 32)
        return (
          <button
            key={block.id || index}
            type="button"
            title={label}
            aria-label={label}
            style={{
              width: isActive ? 14 : 8,
              height: 2,
              padding: 0,
              border: 0,
              borderRadius: 9,
              background: isHandoff ? 'var(--fl-accent)' : isActive ? 'var(--fl-text-1)' : 'var(--fl-edge-strong)',
              cursor: 'pointer',
              transition: 'width .15s, background .15s',
            }}
            onClick={() => onJump?.(index)}
          />
        )
      })}
    </nav>
  )
}

export function AgentTranscript({
  frames = [],
  status = 'idle',
  workingSince = null,
  onOpenFile = null,
  renderMarkdown = null,
}) {
  const blocks = useMemo(() => groupTranscriptBlocks(frames), [frames])
  const [activeIdx, setActiveIdx] = useState(() => Math.max(0, blocks.length - 1))
  const itemRefs = useRef(new Map())
  const isWorking = String(status || '').toLowerCase() === 'working'

  const handleJump = (index) => {
    setActiveIdx(index)
    const el = itemRefs.current.get(index)
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
  }

  return (
    <div
      className="fl-at-root"
      data-agent-transcript="true"
      style={{ position: 'relative', display: 'flex', width: '100%', maxWidth: 860, margin: '0 auto', padding: '12px 20px 24px 28px', boxSizing: 'border-box' }}
    >
      <TurnScrubberRail blocks={blocks} activeIndex={activeIdx} onJump={handleJump} />
      <div className="fl-at-stream" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {blocks.map((block, index) => {
          const bindRef = (node) => {
            if (node) itemRefs.current.set(index, node)
            else itemRefs.current.delete(index)
          }
          if (block.type === 'handoff') {
            return (
              <div key={block.id} ref={bindRef}>
                <AgentHandoffDivider from={block.from} to={block.to} contextTurns={block.contextTurns} />
              </div>
            )
          }
          if (block.type === 'tool-group') {
            return (
              <div key={block.id} ref={bindRef}>
                <ToolRunGroup steps={block.steps} onOpenFile={onOpenFile} />
              </div>
            )
          }
          if (block.type === 'steps') {
            return (
              <div key={block.id} ref={bindRef}>
                <InlineStepsRow entries={block.entries} durationMs={block.durationMs} />
              </div>
            )
          }
          if (block.type === 'thinking') {
            return (
              <div key={block.id} ref={bindRef}>
                <LiveThinkingIndicator active={false} text={block.text} durationMs={block.durationMs} />
              </div>
            )
          }
          if (block.type === 'user') {
            return (
              <div key={block.id} ref={bindRef} className="fl-at-user-row" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <div
                  className="fl-at-user-bubble"
                  style={{ maxWidth: '78%', padding: '8px 14px', borderRadius: '16px 16px 4px 16px', border: '1px solid var(--fl-edge)', background: 'var(--fl-bg-sheet)', color: 'var(--fl-text-1)', fontSize: 13.5, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}
                >
                  {block.text}
                </div>
              </div>
            )
          }
          return (
            <div key={block.id} ref={bindRef} className="fl-at-assistant-row" style={{ color: 'var(--fl-text-1)', fontSize: 13.5, lineHeight: 1.6, whiteSpace: typeof renderMarkdown === 'function' ? 'normal' : 'pre-wrap' }}>
              {typeof renderMarkdown === 'function' ? renderMarkdown(block.text) : block.text}
            </div>
          )
        })}
        {isWorking && (
          <LiveThinkingIndicator active={true} startedAt={workingSince ?? Date.now()} />
        )}
      </div>
    </div>
  )
}
