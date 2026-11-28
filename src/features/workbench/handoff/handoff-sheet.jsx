import { useMemo, useState } from 'react'
import { registerDockEntry } from '../../../ui/context-dock/index.js'
import { HANDOFF_SECTION_LABELS, createHandoffPacket, redactHandoffText, validatePacketForSend } from './model.js'
const SECTION_KEYS = Object.keys(HANDOFF_SECTION_LABELS)
export function HandoffSheet({ pane = null, panes = [], onClose, handoffApi = null, onReceipt = null }) {
  const [targetId, setTargetId] = useState('')
  const [targetKind, setTargetKind] = useState('claude')
  const [targetHost, setTargetHost] = useState('local')
  const [targetCwd, setTargetCwd] = useState('/workspace/demo')
  const [targetWorktree, setTargetWorktree] = useState(false)
  const [text, setText] = useState('')
  const [expectRevision, setExpectRevision] = useState(Number.isInteger(pane?.revision) ? pane.revision : 0)
  const [selected, setSelected] = useState(() => Object.fromEntries(SECTION_KEYS.map((key) => [key, true])))
  const [forceWorking, setForceWorking] = useState(false)
  const [notice, setNotice] = useState(null)
  const target = useMemo(() => panes.find((item) => item?.id === targetId) || null, [panes, targetId])
  const spawn = targetId === '__spawn__' ? { kind: targetKind, hostKey: targetHost, cwd: targetCwd, ...(targetWorktree ? { worktree: true } : {}) } : null
  const targetSpec = spawn ? { spawn, writable: true, status: 'idle' } : target
  const preview = redactHandoffText(text)
  const packet = createHandoffPacket({ from: { paneId: pane?.id, agent: pane?.agent?.kind ?? null, hostKey: pane?.hostKey ?? 'local', cwd: pane?.cwd ?? '/workspace/demo' }, to: { paneId: target?.id, ...(spawn ? { spawn } : {}) }, sections: Object.fromEntries(SECTION_KEYS.map((key) => [key, selected[key] ? (key === 'taskBrief' ? pane?.taskBrief || pane?.summary || '' : key === 'changedFiles' ? pane?.changedFiles || [] : '') : (key === 'attachments' ? [] : '')])), text, expectRevision })
  const submit = async () => { const validation = validatePacketForSend(packet, forceWorking ? { ...targetSpec, status: 'idle' } : targetSpec); if (!validation.valid) { setNotice(validation.errors.join('、')); return }; const result = await handoffApi?.send?.(packet); if (result?.ok === false) { setNotice(result.reason || '交接发送失败'); return }; const receipt = result?.receipt || result; setNotice('已发送交接 ' + (receipt?.id || '')); onReceipt?.(receipt) }
  return <section className="wb-handoff-sheet" aria-label="跨 Agent 交接"><header><h2>交接</h2><button type="button" onClick={onClose} aria-label="关闭交接">关闭</button></header><label>目标<select value={targetId} onChange={(event) => setTargetId(event.target.value)}><option value="">选择可写面板</option>{panes.map((item) => <option key={item.id} value={item.id} disabled={item.writable === false}>{item.title || item.id}</option>)}<option value="__spawn__">新建会话</option></select></label>{spawn ? <div className="wb-handoff-spawn-fields"><label>Agent 类型<select value={targetKind} onChange={(event) => setTargetKind(event.target.value)}><option value="claude">claude</option><option value="codex">codex</option><option value="pi">pi</option><option value="agy">agy</option></select></label><label>主机<input value={targetHost} onChange={(event) => setTargetHost(event.target.value)} /></label><label>工作目录<input value={targetCwd} onChange={(event) => setTargetCwd(event.target.value)} /></label><label><input type="checkbox" checked={targetWorktree} onChange={(event) => setTargetWorktree(event.target.checked)} />隔离 worktree</label></div> : null}<fieldset><legend>内容包</legend>{SECTION_KEYS.map((key) => <label key={key}><input type="checkbox" checked={selected[key]} onChange={() => setSelected((current) => ({ ...current, [key]: !current[key] }))} />{HANDOFF_SECTION_LABELS[key]}</label>)}</fieldset><label>预览与编辑<textarea value={text} onChange={(event) => setText(event.target.value)} rows={8} /></label><p className="wb-handoff-redaction">已脱敏 {preview.hits} 处</p>{target?.status === 'working' ? <label><input type="checkbox" checked={forceWorking} onChange={(event) => setForceWorking(event.target.checked)} />仍然发送到运行中的面板</label> : null}<label>目标版本<input type="number" min="0" value={expectRevision} onChange={(event) => setExpectRevision(Number(event.target.value))} /></label><button type="button" disabled={!targetId} onClick={() => void submit()}>确认发送</button>{notice ? <p role="status">{notice}</p> : null}</section>
}
export function registerHandoffDockEntry() { return registerDockEntry('handoff', HandoffSheet) }
registerHandoffDockEntry()
