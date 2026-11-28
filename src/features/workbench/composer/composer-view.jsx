import { useState } from 'react'
import { ComposerEditor } from './composer-editor.jsx'
import { ContextRing } from './context-ring.jsx'
import { composerMode } from './mode.js'
import { interceptCommand, sendWithRevision } from './commands.js'

function ReadonlyComposer({ mode, pane, onAction }) {
  return <div className="wb-composer-status" role="status" data-composer-mode={mode.kind}><strong>{mode.kind === 'offline' ? '离线' : '只读'}</strong><span>{mode.label}</span><div className="wb-composer-status__actions"><button type="button" onClick={() => onAction?.('attach')}>Attach</button><button type="button" onClick={() => onAction?.('history')}>打开历史</button><button type="button" onClick={() => onAction?.('copy-pane-id')}>复制 pane id</button></div><span className="wb-composer-status__pane">{pane?.id}</span></div>
}

export function ComposerView({ pane = {}, policy = 'all', attachActive = false, onSend, onCommand, onAction, contextPercent = null, cost = null }) {
  const mode = composerMode(pane, policy, { attachActive })
  const [value, setValue] = useState('')
  const [revisionPrompt, setRevisionPrompt] = useState(null)
  if (mode.kind !== 'editable') return <ReadonlyComposer mode={mode} pane={pane} onAction={onAction} />
  const submit = async (event) => {
    event?.preventDefault?.()
    const command = interceptCommand(value, { agentKind: pane?.agent?.kind })
    if (command.intercepted) {
      onCommand?.(command)
      setValue('')
      return
    }
    const result = await sendWithRevision(onSend, { text: value, expectRevision: pane?.revision })
    if (result?.needsConfirmation) setRevisionPrompt(result)
    else if (result?.ok !== false) setValue('')
  }
  const onKeyDown = (event) => {
    if (event.key === 'Enter' && event.metaKey) { event.preventDefault(); void submit(event) }
    if (event.key === 'Enter' && event.shiftKey) return
  }
  return <div className="wb-composer"><ComposerEditor value={value} onChange={(event) => setValue(event.target.value)} onKeyDown={onKeyDown} onSend={submit} contextRing={<ContextRing contextPercent={contextPercent} cost={cost} />} />{revisionPrompt && <div className="wb-composer-revision" role="alert"><span>{revisionPrompt.message}</span><button type="button" onClick={() => { setRevisionPrompt(null); void onSend?.({ text: value, expectRevision: pane?.revision, confirmed: true }) }}>确认重发</button><button type="button" onClick={() => setRevisionPrompt(null)}>取消</button></div>}</div>
}
