let layers = Object.freeze([])
const listeners = new Set()
const emit = () => listeners.forEach((listener) => listener())
export function current() { return layers.at(-1) || null }
export function push(entry) { if (!entry?.type) return null; layers = Object.freeze([...layers, entry]); emit(); return entry }
export function pop() { const item = current(); if (item) layers = Object.freeze(layers.slice(0, -1)); emit(); return item }
export function replace(entry) { if (entry?.type) layers = Object.freeze([...layers.slice(0, -1), entry]); emit(); return current() }
export function clear() { if (!layers.length) return; layers = Object.freeze([]); emit() }
export function getStack() { return layers }
export function stack() { return layers }
export function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
export { registerDockEntry, getDockEntry } from './registry.js'
