const entries = new Map()
export function registerDockEntry(type, Component) {
  if (!type || typeof Component !== 'function') throw new TypeError('dock entry requires a type and component')
  entries.set(type, Component)
  return () => entries.delete(type)
}
export function getDockEntry(type) { return entries.get(type) || null }
export function getDockRegistry() { return new Map(entries) }
