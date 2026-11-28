import React, { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { PlanetaryEngine } from './engine.js'
import { resolveLabels } from './labels.js'

export const PlanetaryScene = React.forwardRef(function PlanetaryScene({
  projects = [], links = [], selection = null, filters = {}, mode = 'monitor', height = 340,
  onSelect = null, onHover = null, onFocus = null, sceneRef = null, className = '',
}, forwardedRef) {
  const hostRef = useRef(null)
  const engineRef = useRef(null)
  const [dust, setDust] = useState(false)
  const [layoutMode, setLayoutMode] = useState('galaxy')
  useEffect(() => {
    const engine = new PlanetaryEngine({ host: hostRef.current, mode, onSelect, onHover, onFocus })
    engineRef.current = engine
    if (sceneRef) sceneRef.current = engine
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
  return <div className={'dsh-fleet-planetary-shell ' + className.trim()} style={{ height, minHeight: 180 }}>
    <div className="dsh-fleet-three-topbar" role="toolbar" aria-label="空间控制台">
      <div className="dsh-fleet-three-hud-group"><button type="button" className="dsh-fleet-three-hud-btn" aria-pressed={layoutMode === 'galaxy'} onClick={() => { setLayoutMode('galaxy'); engineRef.current?.setLayoutMode('galaxy') }}>项目星系</button><button type="button" className="dsh-fleet-three-hud-btn" aria-pressed={layoutMode === 'sector'} onClick={() => { setLayoutMode('sector'); engineRef.current?.setLayoutMode('sector') }}>主机星区</button></div>
      <div className="dsh-fleet-three-hud-group"><button type="button" className="dsh-fleet-three-hud-btn" onClick={() => engineRef.current?.setLayoutMode('galaxy')}>全景</button><button type="button" className="dsh-fleet-three-hud-btn" onClick={() => engineRef.current?.setSelection(null)}>重置</button><button type="button" className="dsh-fleet-three-hud-btn" aria-pressed={dust} onClick={() => { const next = !dust; setDust(next); engineRef.current?.toggleDust(next) }}>显示微尘</button></div>
    </div>
    <div ref={hostRef} className={'dsh-fleet-planetary-scene ' + className.trim()} data-scene-mode={mode} data-label-count={resolveLabels(engineRef.current?.getProjected?.() || [], { selectedId: selection?.id }).length} />
  </div>
})

export { PlanetaryEngine }
