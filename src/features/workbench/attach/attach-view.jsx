import { useMemo, useState } from 'react'
import { InteractiveTui } from '../../../fleet/interactive-tui.jsx'
import { composerMode } from '../composer/mode.js'
import { attachCapability } from './capability.js'

export function AttachView({ pane, transport = null, capabilities = {}, onStatusHint = null, onAttachChange = null }) {
  const supported = attachCapability(capabilities)
  const [active, setActive] = useState(false)
  const mode = useMemo(() => composerMode(pane, pane?.policy ?? 'all', { attachActive: active }), [pane, active])
  const start = () => {
    if (!supported) {
      onStatusHint?.('当前环境不支持 herdr agent attach，已回退到只读屏幕快照与 Composer')
      return
    }
    setActive(true)
    onAttachChange?.(true)
  }
  if (!active) {
    return <div className="wb-attach-view" data-fleet-terminal=""><p>原生 Attach 将连接当前 Agent 的 PTY 会话。</p><button type="button" disabled={!supported} onClick={start}>{supported ? 'Attach' : 'Attach 不可用'}</button>{!supported && <span role="status">能力位 pty.agentAttach 未启用</span>}</div>
  }
  return <div className="wb-attach-view" data-fleet-terminal=""><InteractiveTui pane={pane} transport={transport} initialMode="herdr-attach" onStatusHint={onStatusHint} /><span className="wb-attach-composer-lock" data-composer-mode={mode.kind}>Composer 只读 · Attach 中</span></div>
}
