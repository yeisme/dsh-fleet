import React, { useEffect, useState } from 'react'
import { GitDiffView } from '../fleet/diff-view.jsx'
import { RichMarkdown } from '../fleet/rich-render.jsx'
import { SessionSurface } from '../fleet/session-surface.jsx'
import { IconRefresh, IconTerminal } from '../fleet/icons.jsx'
import { answerBridgedSession, getBridgeDiff, getBridgeFrames, getBridgePane, getBridgeScreen, getBridgeTransport, interruptBridgedSession, sendBridgedPrompt, spawnBridgedSession, useFleetBinding } from './fleet-bridge-store.js'

function useBridgeData(sessionId, binding) {
  const [frames, setFrames] = useState([])
  const [screenData, setScreenData] = useState(null)
  const [diffData, setDiffData] = useState(null)
  useEffect(() => {
    let cancelled = false
    if (!binding) { setFrames([]); setScreenData(null); setDiffData(null); return () => { cancelled = true } }
    Promise.all([getBridgeFrames(sessionId), getBridgeScreen(sessionId), getBridgeDiff(sessionId)]).then(([frameResult, screenResult, diffResult]) => {
      if (cancelled) return
      setFrames(Array.isArray(frameResult?.frames) ? frameResult.frames : Array.isArray(frameResult?.items) ? frameResult.items : [])
      setScreenData(screenResult?.screen ?? screenResult?.value ?? screenResult ?? null)
      setDiffData(diffResult?.diff ?? diffResult?.value ?? diffResult ?? null)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, binding])
  return { frames, screenData, diffData }
}

function transcriptText(frames) {
  return (Array.isArray(frames) ? frames : []).map((frame) => {
    const role = frame?.role || frame?.speaker || 'assistant'
    const value = frame?.text ?? frame?.content ?? frame?.message ?? ''
    return value ? role + ': ' + value : ''
  }).filter(Boolean).join('\n\n')
}

const PANEL_BG = 'var(--fl-bg-panel-solid, var(--dsw-alias-bg-base, #ffffff))'
const CARD_BG = 'var(--fl-bg-card-solid, var(--dsw-alias-bg-elevated, #ffffff))'
const POPOVER_BG = 'var(--fl-bg-popover-solid, var(--dsw-alias-bg-elevated, #ffffff))'
const BORDER = 'var(--dsw-alias-border-subtle, var(--fleet-border, #d2d2d7))'
const TEXT = 'var(--dsw-alias-text-primary, var(--fleet-text, #1d1d1f))'
const TEXT_2 = 'var(--dsw-alias-text-secondary, var(--fleet-text-2, #636366))'
const TEXT_3 = 'var(--dsw-alias-text-tertiary, var(--fleet-text-3, #8e8e93))'

export function FleetNativeSessionView({ sessionId: propSessionId, useSession, onOpenInFleet, onOpenFile, onOpenOfficialTerminal }) {
  const hookSessionId = typeof useSession === 'function' ? useSession((s) => s?.id ?? s?.sessionId) : null
  const sessionId = propSessionId || hookSessionId || ''
  const binding = useFleetBinding(sessionId)
  const pane = binding?.pane ?? getBridgePane(sessionId)
  const { frames, screenData, diffData } = useBridgeData(sessionId, binding)
  const [activeTab, setActiveTab] = useState('transcript')
  const transport = getBridgeTransport()
  const answer = (approval) => answerBridgedSession(sessionId, 'y', approval?.revision)
  const send = (text) => sendBridgedPrompt(sessionId, text)
  if (!binding) return <div style={{ padding: 20, color: TEXT_2, background: PANEL_BG }}>这是普通 DSH 对话。请返回原生 Chat Tab。</div>
  return <div data-fleet-native-view={binding.sessionId} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', background: PANEL_BG, color: TEXT }}><SessionSurface pane={pane} frames={frames} screenData={screenData} transport={transport} activeTab={activeTab} onTabChange={setActiveTab} hostMode="native-chat" onSend={send} onInterrupt={() => interruptBridgedSession(sessionId)} onAnswer={answer} onApprove={answer} onOpenFile={onOpenFile} onOpenOfficialTerminal={onOpenOfficialTerminal} onJumpToFleet={() => onOpenInFleet?.(binding)} renderTranscript={() => <div style={{ padding: '10px 14px', overflow: 'auto', background: PANEL_BG }}><RichMarkdown text={transcriptText(frames) || binding.summary || '等待桥接会话输出…'} onOpenFile={onOpenFile} /></div>} renderDiff={() => <GitDiffView pane={pane} fixtureDiff={diffData} transport={transport} />} renderComposer={() => null} /></div>
}

export function FleetNativeComposer({ matched, sessionId, onOpenOfficialTerminal, onActivateFleetView }) {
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
  return <div data-fleet-native-composer={bridgedSessionId} style={{ padding: '8px 12px', borderTop: '1px solid ' + BORDER, background: PANEL_BG, color: TEXT }}><div style={{ display: 'flex', alignItems: 'flex-end', gap: 7 }}><textarea value={value} rows={1} aria-label="发送到桥接会话" onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void submit() } }} placeholder={binding.engine === 'acp' ? '发送到 ACP…' : '发送到 Herdr…'} style={{ flex: 1, resize: 'vertical', minHeight: 34, maxHeight: 120, border: '1px solid ' + BORDER, borderRadius: 9, padding: '8px 10px', background: CARD_BG, color: TEXT, font: 'inherit' }} /><button type="button" disabled={sending || !value.trim()} onClick={() => void submit()} style={{ border: 0, borderRadius: 8, padding: '8px 11px', background: 'var(--dsw-alias-accent, #0A84FF)', color: '#fff', cursor: 'pointer' }}>{sending ? '发送中…' : '发送'}</button><button type="button" aria-label="中断会话" onClick={() => interruptBridgedSession(bridgedSessionId)} style={{ border: '1px solid ' + BORDER, borderRadius: 8, padding: 8, background: CARD_BG, color: TEXT, cursor: 'pointer' }}><IconRefresh size={14} /></button><button type="button" aria-label="打开真终端" onClick={() => onOpenOfficialTerminal?.(binding)} style={{ border: '1px solid ' + BORDER, borderRadius: 8, padding: 8, background: CARD_BG, color: TEXT, cursor: 'pointer' }}><IconTerminal size={14} /></button></div><div style={{ marginTop: 4, fontSize: 10, color: TEXT_3 }}>⌘↵ 发送 · 输入直接进入 {binding.engine === 'acp' ? 'ACP' : 'Herdr'}</div></div>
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
  return <div style={{ position: 'relative', display: 'inline-flex' }}><button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} style={{ border: '1px solid ' + BORDER, borderRadius: 7, padding: '4px 8px', background: CARD_BG, color: TEXT, fontSize: 11, cursor: 'pointer' }}>{busy ? '创建中…' : '引擎: DSH'}</button>{open && <div role="dialog" aria-label="新建会话引擎" style={{ position: 'absolute', zIndex: 40, bottom: 'calc(100% + 6px)', left: 0, width: 250, padding: 10, display: 'grid', gap: 6, background: POPOVER_BG, border: '1px solid ' + BORDER, borderRadius: 10, color: TEXT, boxShadow: '0 10px 28px rgba(0,0,0,.18)' }}><EngineChoice label="DSH 原生" detail="继续使用原生 Chat 会话" onClick={() => void choose('dsh')} /><EngineChoice label="ACP" detail="OpenCode · Gemini · DSH · 自定义" onClick={() => void choose('acp')} /><EngineChoice label="Herdr 新开 Pane" detail="在当前工作区启动新的 Pane" onClick={() => void choose('herdr')} /></div>}</div>
}
