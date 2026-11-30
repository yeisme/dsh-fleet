import React, { useEffect, useState } from 'react'
import { GitDiffView } from '../fleet/diff-view.jsx'
import { RichMarkdown } from '../fleet/rich-render.jsx'
import { SessionSurface } from '../fleet/session-surface.jsx'
import { IconRefresh, IconTerminal } from '../fleet/icons.jsx'
import { ensureFleetStyles } from '../ui/styles/index.js'
import { answerBridgedSession, getBridgeFrames, getBridgePane, getBridgeScreen, getBridgeTransport, interruptBridgedSession, sendBridgedPrompt, spawnBridgedSession, useFleetBinding } from './fleet-bridge-store.js'

function useBridgeData(sessionId, binding) {
  const [frames, setFrames] = useState([])
  const [screenData, setScreenData] = useState(null)
  useEffect(() => {
    let cancelled = false
    if (!binding) { setFrames([]); setScreenData(null); return () => { cancelled = true } }
    Promise.all([getBridgeFrames(sessionId), getBridgeScreen(sessionId)]).then(([frameResult, screenResult]) => {
      if (cancelled) return
      setFrames(Array.isArray(frameResult?.frames) ? frameResult.frames : Array.isArray(frameResult?.items) ? frameResult.items : [])
      setScreenData(screenResult?.screen ?? screenResult?.value ?? screenResult ?? null)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, binding])
  return { frames, screenData }
}

function groupTranscriptMessages(frames, fallbackSummary = '') {
  const list = Array.isArray(frames) ? frames : []
  const groups = []
  for (const frame of list) {
    const rawRole = String(frame?.role || frame?.speaker || 'assistant').toLowerCase()
    const role = rawRole === 'user' || rawRole === 'human' ? 'user' : 'assistant'
    const text = String(frame?.text ?? frame?.content ?? frame?.message ?? '').trim()
    if (!text) continue
    const prev = groups[groups.length - 1]
    if (prev && prev.role === role) prev.parts.push(text)
    else groups.push({ id: frame?.id || `${role}-${groups.length}`, role, parts: [text] })
  }
  if (groups.length === 0 && fallbackSummary) {
    groups.push({ id: 'summary-0', role: 'assistant', parts: [fallbackSummary] })
  }
  return groups
}

const PANEL_BG = 'var(--fl-bg-panel-solid, var(--dsw-alias-bg-base, #ffffff))'
const CARD_BG = 'var(--fl-bg-card-solid, var(--dsw-alias-bg-elevated, #ffffff))'
const POPOVER_BG = 'var(--fl-bg-popover-solid, var(--dsw-alias-bg-elevated, #ffffff))'
const BORDER = 'var(--dsw-alias-border-subtle, var(--fleet-border, #d2d2d7))'
const TEXT = 'var(--dsw-alias-text-primary, var(--fleet-text, #1d1d1f))'
const TEXT_2 = 'var(--dsw-alias-text-secondary, var(--fleet-text-2, #636366))'
const TEXT_3 = 'var(--dsw-alias-text-tertiary, var(--fleet-text-3, #8e8e93))'

export function FleetNativeSessionView({ sessionId: propSessionId, useSession, onOpenInFleet, onOpenFile, onOpenOfficialTerminal }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const hookSessionId = typeof useSession === 'function' ? useSession((s) => s?.id ?? s?.sessionId) : null
  const sessionId = propSessionId || hookSessionId || ''
  const binding = useFleetBinding(sessionId)
  const pane = binding?.pane ?? getBridgePane(sessionId)
  const { frames, screenData } = useBridgeData(sessionId, binding)
  const [activeTab, setActiveTab] = useState('transcript')
  const transport = getBridgeTransport()
  const answer = (approval) => answerBridgedSession(sessionId, 'y', approval?.revision)
  const send = (text) => sendBridgedPrompt(sessionId, text)
  if (!binding) return <div style={{ padding: 20, color: TEXT_2, background: PANEL_BG }}>这是普通 DSH 对话。请返回原生 Chat Tab。</div>
  const groups = groupTranscriptMessages(frames, binding.summary || '等待桥接会话输出…')
  return (
    <div className="dsh-fleet" data-fleet-native-view={binding.sessionId} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', background: PANEL_BG, color: TEXT }}>
      <SessionSurface
        pane={pane}
        frames={frames}
        screenData={screenData}
        transport={transport}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        hostMode="native-chat"
        onSend={send}
        onInterrupt={() => interruptBridgedSession(sessionId)}
        onAnswer={answer}
        onApprove={answer}
        onOpenFile={onOpenFile}
        onOpenOfficialTerminal={onOpenOfficialTerminal}
        onJumpToFleet={() => onOpenInFleet?.(binding)}
        renderTranscript={() => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 880, margin: '0 auto', padding: '16px 20px 24px', background: PANEL_BG }}>
            {groups.map((group) => (
              <div key={group.id} style={{ display: 'flex', justifyContent: group.role === 'user' ? 'flex-end' : 'flex-start' }}>
                <div style={{
                  maxWidth: group.role === 'user' ? '78%' : '100%',
                  width: group.role === 'user' ? 'auto' : '100%',
                  padding: group.role === 'user' ? '9px 14px' : '12px 16px',
                  borderRadius: 12,
                  border: '1px solid ' + (group.role === 'user' ? 'var(--dsw-alias-accent, #0A84FF)' : BORDER),
                  background: group.role === 'user' ? 'var(--dsw-alias-accent, #0A84FF)' : CARD_BG,
                  color: group.role === 'user' ? '#ffffff' : TEXT,
                }}>
                  <RichMarkdown text={group.parts.join('\n\n')} onOpenFile={onOpenFile} />
                </div>
              </div>
            ))}
          </div>
        )}
        renderDiff={() => <GitDiffView pane={pane} transport={transport} />}
        renderComposer={() => null}
      />
    </div>
  )
}

export function FleetNativeComposer({ matched, sessionId, onOpenOfficialTerminal, onActivateFleetView }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const observedBinding = useFleetBinding(sessionId ?? matched?.sessionId)
  const binding = matched ?? observedBinding
  const bridgedSessionId = sessionId ?? binding?.sessionId
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  useEffect(() => {
    if (bridgedSessionId && binding) onActivateFleetView?.(bridgedSessionId)
  }, [bridgedSessionId, Boolean(binding)])
  if (!binding) return null
  const submit = async () => {
    const text = value.trim()
    if (!text || sending) return
    setSending(true)
    try { await sendBridgedPrompt(bridgedSessionId, text); setValue('') } finally { setSending(false) }
  }
  return (
    <div className="dsh-fleet" data-fleet-native-composer={bridgedSessionId} style={{ padding: '10px 16px 12px', borderTop: '1px solid ' + BORDER, background: PANEL_BG, color: TEXT }}>
      <div style={{ maxWidth: 880, margin: '0 auto', border: '1px solid ' + BORDER, borderRadius: 14, background: CARD_BG, padding: '8px 10px', boxShadow: '0 2px 10px rgba(0, 0, 0, 0.04)' }}>
        <textarea
          value={value}
          rows={1}
          aria-label="发送到桥接会话"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void submit() } }}
          placeholder={binding.engine === 'acp' ? '发送到 ACP 会话…' : '发送到 Herdr 会话…'}
          style={{ width: '100%', resize: 'none', minHeight: 32, maxHeight: 120, border: 0, outline: 'none', background: 'transparent', color: TEXT, font: 'inherit', fontSize: 13, lineHeight: 1.5 }}
        />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, gap: 8 }}>
          <span style={{ fontSize: 11, color: TEXT_3 }}>⌘↵ 发送 · 输入直接进入 {binding.engine === 'acp' ? 'ACP' : 'Herdr'}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button type="button" aria-label="中断会话" title="中断会话" onClick={() => interruptBridgedSession(bridgedSessionId)} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: '1px solid ' + BORDER, borderRadius: 8, width: 30, height: 30, background: PANEL_BG, color: TEXT, cursor: 'pointer' }}><IconRefresh size={13} /></button>
            <button type="button" aria-label="打开真终端" title="打开官方终端" onClick={() => onOpenOfficialTerminal?.(binding)} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: '1px solid ' + BORDER, borderRadius: 8, width: 30, height: 30, background: PANEL_BG, color: TEXT, cursor: 'pointer' }}><IconTerminal size={13} /></button>
            <button type="button" disabled={sending || !value.trim()} onClick={() => void submit()} style={{ border: 0, borderRadius: 8, padding: '6px 14px', background: 'var(--dsw-alias-accent, #0A84FF)', color: '#fff', fontSize: 12, fontWeight: 500, cursor: sending || !value.trim() ? 'default' : 'pointer', opacity: sending || !value.trim() ? 0.55 : 1 }}>{sending ? '发送中…' : '发送'}</button>
          </div>
        </div>
      </div>
    </div>
  )
}

function EngineChoice({ label, detail, onClick }) {
  return <button type="button" onClick={onClick} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3, width: '100%', padding: '9px 10px', border: '1px solid ' + BORDER, borderRadius: 8, background: CARD_BG, color: TEXT, cursor: 'pointer', textAlign: 'left' }}><strong style={{ fontSize: 12 }}>{label}</strong><span style={{ fontSize: 11, color: TEXT_2 }}>{detail}</span></button>
}

export function FleetNewChatEnginePicker({ onOpenedSession, cwd = '' }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const choose = async (engine) => {
    if (engine === 'dsh') { setOpen(false); return }
    setBusy(true)
    try { const result = await spawnBridgedSession({ engine, cwd }); if (result?.sessionId) { setOpen(false); onOpenedSession?.(result.sessionId, result) } } finally { setBusy(false) }
  }
  return <div className="dsh-fleet" style={{ position: 'relative', display: 'inline-flex' }}><button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} style={{ border: '1px solid ' + BORDER, borderRadius: 7, padding: '4px 8px', background: CARD_BG, color: TEXT, fontSize: 11, cursor: 'pointer' }}>{busy ? '创建中…' : '引擎: DSH'}</button>{open && <div role="dialog" aria-label="新建会话引擎" style={{ position: 'absolute', zIndex: 40, bottom: 'calc(100% + 6px)', left: 0, width: 250, padding: 10, display: 'grid', gap: 6, background: POPOVER_BG, border: '1px solid ' + BORDER, borderRadius: 10, color: TEXT, boxShadow: '0 10px 28px rgba(0,0,0,.18)' }}><EngineChoice label="DSH 原生" detail="继续使用原生 Chat 会话" onClick={() => void choose('dsh')} /><EngineChoice label="ACP" detail="OpenCode · Gemini · DSH · 自定义" onClick={() => void choose('acp')} /><EngineChoice label="Herdr 新开 Pane" detail="在当前工作区启动新的 Pane" onClick={() => void choose('herdr')} /></div>}</div>
}
