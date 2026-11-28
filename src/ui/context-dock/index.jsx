import { useSyncExternalStore } from 'react'
import { pushDismissLayer } from '../primitives/dismiss-stack.js'
import { getDockEntry, registerDockEntry } from './registry.js'
import { current, push, pop, replace, clear, getStack, subscribe } from './index.js'

const snapshot = getStack

export function ContextDock({ className = '' }) {
  const items = useSyncExternalStore(subscribe, snapshot, () => [])
  const item = items.at(-1)
  const Component = item ? getDockEntry(item.type) : null
  if (!item || !Component) return null
  return <aside className={("dsh-fleet-context-dock " + className).trim()} data-fleet-context-dock aria-label="上下文详情">
    <Component {...(item.props || {})} id={item.id} onClose={pop} />
  </aside>
}

export function dismissDock(triggerEl = null) {
  return pushDismissLayer({ id: 'context-dock', priority: 'dock', triggerEl, onDismiss: () => { pop(); return undefined } })
}
export function stack() { return getStack() }
export { current, push, pop, replace, clear, getStack, subscribe, registerDockEntry }
