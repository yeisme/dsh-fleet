import { createPortal } from 'react-dom'
import { getPortalRoot } from '../../../ui/primitives/portal-root.js'

export function MentionPopover({ items = [], onSelect }) {
  const root = getPortalRoot()
  if (!root || items.length === 0) return null
  return createPortal(<div className="wb-composer-popover" role="listbox" aria-label="引用候选">{items.map((item) => <button type="button" role="option" key={item.id} onClick={() => onSelect?.(item)}>{item.label}</button>)}</div>, root)
}
