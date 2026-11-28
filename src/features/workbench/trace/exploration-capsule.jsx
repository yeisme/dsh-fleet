import { useState } from 'react'
import { capsuleLabel } from './fold-trace.js'
const expanded = new Map()
export function ExplorationCapsule({ block, renderStep = (step) => <pre>{step.output || step.object || ''}</pre> }) {
  const [open, setOpen] = useState(Boolean(expanded.get(block.id)))
  const [showAll, setShowAll] = useState(false)
  const toggle = () => { const next = !open; expanded.set(block.id, next); setOpen(next) }
  const steps = showAll ? block.steps : block.steps.slice(0, 40)
  return <section className="wb-exploration-capsule" data-block-id={block.id}>
    <button type="button" aria-expanded={open} aria-controls={`${block.id}-body`} onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }}>
      <span>{capsuleLabel(block)}</span>{block.paths?.length ? <small>{block.paths.join(' · ')}</small> : null}
    </button>
    {open && <div id={`${block.id}-body`} role="region">{steps.map((step, index) => <div key={step.id || index}>{renderStep(step)}</div>)}{block.steps.length > steps.length && <button type="button" onClick={() => setShowAll(true)}>显示全部</button>}</div>}
  </section>
}
