import { useSyncExternalStore } from 'react'
import { pushDismissLayer } from '../primitives/dismiss-stack.js'
import { getDockEntry, registerDockEntry } from './registry.js'

let stack = []
const listeners = new Set()
const emit = () => listeners.forEach((listener) => listener())
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener) }
const snapshot = () => stack

export function current() { return stack.at(-1) || null }
export function push(entry) { if (!entry?.type) return null; stack = [...stack, entry]; emit(); return entry }
export function pop() { const item = stack.at(-1) || null; if (item) { stack = stack.slice(0, -1); emit() }; return item }
export function replace(entry) { stack = entry?.type ? [...stack.slice(0, -1), entry] : stack; emit(); return current() }
export function clear() { stack = []; emit() }
export function getStack() { return [...stack] }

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
export { registerDockEntry } from './registry.js'
