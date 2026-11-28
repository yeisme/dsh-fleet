const entries = new Map()
let layers = []
const listeners = new Set()
const emit = () => listeners.forEach((listener) => listener())
export function registerDockEntry(type, Component) { if (!type || typeof Component !== 'function') throw new TypeError('dock entry requires a type and component'); entries.set(type, Component); return () => entries.delete(type) }
export function getDockEntry(type) { return entries.get(type) || null }
export function current() { return layers.at(-1) || null }
export function push(entry) { if (!entry?.type) return null; layers = [...layers, entry]; emit(); return entry }
export function pop() { const item = current(); if (item) layers = layers.slice(0, -1); emit(); return item }
export function replace(entry) { if (entry?.type) layers = [...layers.slice(0, -1), entry]; emit(); return current() }
export function clear() { layers = []; emit() }
export function getStack() { return [...layers] }
export function stack() { return getStack() }
export function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
