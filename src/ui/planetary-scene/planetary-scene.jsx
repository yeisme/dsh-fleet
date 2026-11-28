import { useEffect, useRef } from 'react'
import { PlanetaryEngine } from './engine.js'
import { resolveLabels } from './labels.js'

export function PlanetaryScene({
  projects = [], links = [], selection = null, filters = {}, mode = 'monitor', height = 340,
  onSelect = null, onHover = null, onFocus = null, sceneRef = null, className = '',
}) {
  const hostRef = useRef(null); const engineRef = useRef(null)
  useEffect(() => {
    const engine = new PlanetaryEngine({ host: hostRef.current, mode, onSelect, onHover, onFocus })
    engineRef.current = engine; if (sceneRef) sceneRef.current = engine
    return () => { if (sceneRef) sceneRef.current = null; engine.dispose(); engineRef.current = null }
  }, [mode])
  useEffect(() => { engineRef.current?.setModel({ projects, links }) }, [projects, links])
  useEffect(() => { engineRef.current?.setSelection(selection) }, [selection])
  useEffect(() => { engineRef.current?.setFilter(filters) }, [filters])
  return <div ref={hostRef} className={`dsh-fleet-planetary-scene ${className}`.trim()} style={{ height, minHeight: 180 }} data-scene-mode={mode} data-label-count={resolveLabels(engineRef.current?.getProjected?.() || [], { selectedId: selection?.id }).length} />
}

export { PlanetaryEngine }
