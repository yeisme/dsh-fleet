import { createPortal } from 'react-dom'
import { getPortalRoot } from '../../../ui/primitives/portal-root.js'

export function CommandPopover({ commands = [], onSelect }) {
  const root = getPortalRoot()
  if (!root || commands.length === 0) return null
  return createPortal(<div className="wb-composer-popover" role="listbox" aria-label="命令候选">{commands.map((command) => <button type="button" role="option" key={command.command ?? command.id} onClick={() => onSelect?.(command)}>{'/' + (command.command ?? command.id)}</button>)}</div>, root)
}
