import React, { useEffect, useImperativeHandle, useRef } from 'react'
import { PlanetaryEngine } from './engine.js'
import { resolveLabels } from './labels.js'

export const PlanetaryScene = React.forwardRef(function PlanetaryScene({
  projects = [], links = [], selection = null, filters = {}, mode = 'monitor', height = 340,
  onSelect = null, onHover = null, onFocus = null, sceneRef = null, className = '',
}, forwardedRef) {
  const hostRef = useRef(null); const engineRef = useRef(null)
  useEffect(() => {
    const engine = new PlanetaryEngine({ host: hostRef.current, mode, onSelect, onHover, onFocus })
    engineRef.current = engine; if (sceneRef) sceneRef.current = engine
    return () => { if (sceneRef) sceneRef.current = null; engine.dispose(); engineRef.current = null }
  }, [mode])
  useImperativeHandle(forwardedRef, () => ({
    flyTo: (...args) => engineRef.current?.flyTo?.(...args),
    pickRect: (...args) => engineRef.current?.pickRect?.(...args) || [],
    pause: () => engineRef.current?.pause?.(),
    resume: () => engineRef.current?.resume?.(),
  }), [])
  useEffect(() => { engineRef.current?.setModel({ projects, links }) }, [projects, links])
  useEffect(() => { engineRef.current?.setSelection(selection) }, [selection])
  useEffect(() => { engineRef.current?.setFilter(filters) }, [filters])
  return <div ref={hostRef} className={`dsh-fleet-planetary-scene ${className}`.trim()} style={{ height, minHeight: 180 }} data-scene-mode={mode} data-label-count={resolveLabels(engineRef.current?.getProjected?.() || [], { selectedId: selection?.id }).length} />
})

export { PlanetaryEngine }
