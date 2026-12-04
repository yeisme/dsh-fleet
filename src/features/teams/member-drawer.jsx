/**
 * In-page right drawer that shows ONE team member in the shared AgentViewport (V26 §3.2): 看 / 批 / 回 / 停 without
 * leaving 团队协作. Same look as the command desk's topology drawer (`.fl-desk-drawer`); the viewport is the full density
 * one, owned by `teams-drawer` so its lease is released as soon as the drawer unmounts.
 *
 * Close with the viewport's × or Esc. Esc follows the desk's rule: ignored while an IME is composing, while another layer
 * already consumed it (a menu, the mention popup) and with modifiers held.
 */
import { useEffect } from 'react'
import { AgentViewport } from '../../ui/viewport/agent-viewport.jsx'

export function MemberDrawer({ pane, onClose, ...viewport }) {
  useEffect(() => {
    const doc = globalThis.document
    if (!doc || typeof onClose !== 'function') return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.isComposing || event.keyCode === 229) return
      onClose()
    }
    doc.addEventListener('keydown', onKeyDown)
    return () => doc.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="fl-desk-drawer" data-team-drawer="">
      <AgentViewport pane={pane} density="full" owner="teams-drawer" onClose={onClose} {...viewport} />
    </div>
  )
}
