import tokens from './00-tokens.css' with { type: 'text' }
import surfaces from './01-surfaces.css' with { type: 'text' }
import motion from './02-motion.css' with { type: 'text' }
import primitives from './03-primitives.css' with { type: 'text' }
import monitor from './10-monitor.css' with { type: 'text' }
import planetary from './10a-planetary.css' with { type: 'text' }
import topology from './11-topology.css' with { type: 'text' }
import workbench from './12-workbench.css' with { type: 'text' }
import roster from './12a-roster.css' with { type: 'text' }
import stageTrace from './12b-stage-trace.css' with { type: 'text' }
import preview from './12c-preview.css' with { type: 'text' }
import composer from './12d-composer.css' with { type: 'text' }
import delivery from './12e-delivery.css' with { type: 'text' }
import connections from './13-connections.css' with { type: 'text' }

export const FLEET_STYLE_ID = 'dsh-fleet-control-room-styles'
const groups = { base: [tokens, surfaces, motion, primitives], monitor: [monitor, planetary], topology: [topology], workbench: [workbench, roster, stageTrace, preview, composer, delivery], connections: [connections] }
export const FLEET_CSS = Object.values(groups).flat().join('\n')
const installed = new WeakMap()
export function ensureStyles(group = 'all', doc = globalThis.document) {
  if (!doc?.head) return
  const selected = group === 'all' ? Object.keys(groups) : [group]
  const active = installed.get(doc) ?? new Set()
  for (const name of selected) {
    if (!groups[name] || active.has(name)) continue
    const id = name === 'base' ? FLEET_STYLE_ID : FLEET_STYLE_ID + '-' + name
    const cssText = groups[name].join('\n')
    const matches = typeof doc.querySelectorAll === 'function' ? [...doc.querySelectorAll(`style#${id}`)] : []
    const existing = matches[0] ?? (typeof doc.getElementById === 'function' ? doc.getElementById(id) : null)
    for (let i = 1; i < matches.length; i += 1) matches[i].remove?.()
    const style = existing ?? doc.createElement('style')
    style.id = id
    style.setAttribute?.('data-fl-style', name)
    if (style.textContent !== cssText) style.textContent = cssText
    if (!existing || style.parentNode !== doc.head || group === 'all') doc.head.appendChild(style)
    active.add(name)
  }
  installed.set(doc, active)
}
export function ensureFleetStyles(doc = globalThis.document) { ensureStyles('all', doc) }
