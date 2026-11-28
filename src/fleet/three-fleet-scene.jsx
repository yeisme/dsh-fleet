/** Compatibility adapter for the shared persistent PlanetaryScene engine. */
import { useMemo, useRef } from 'react'
import { derivePlanets } from '../../shared/contracts/planet-kernel.js'
import { PlanetaryScene } from '../ui/planetary-scene/planetary-scene.jsx'

function toPlanetaryState(state, telemetry, now) {
  if (state?.planetaryState?.projects) return state.planetaryState
  if (state?.planets?.projects) return state.planets
  const panes = Array.isArray(state?.panes) ? state.panes : []
  return derivePlanets({ ...state, panes, now }, { now, source: 'client', telemetry })
}

export function ThreeFleetScene({
  state, telemetry = null, now = Date.now(), selectedId = null, mode = 'monitor', height = 340,
  activeMachine = null, onInspectPane = null, onOpenPane = null, onHoverPane = null, onSelect = null, onHover = null,
}) {
  const sceneRef = useRef(null)
  const planetaryState = useMemo(() => toPlanetaryState(state, telemetry, now), [state?.planetaryState, state?.planets, state?.panes, now, telemetry])
  const paneById = useMemo(() => new Map((Array.isArray(state?.panes) ? state.panes : []).map((pane) => [String(pane.id), pane])), [state?.panes])
  const selectedProject = selectedId
    ? planetaryState.projects.find((project) => project.satellites?.some((satellite) => String(satellite.paneId) === String(selectedId)))
    : null
  const selection = selectedProject ? { id: selectedProject.id } : null
  const filters = { machine: activeMachine, hiddenShells: true }
  return (
    <PlanetaryScene
      projects={planetaryState.projects}
      links={planetaryState.links}
      selection={selection}
      filters={filters}
      mode={mode}
      height={height}
      sceneRef={sceneRef}
      onSelect={(project) => {
        const satellite = project?.satellites?.find((item) => paneById.has(String(item.paneId)))
        const pane = satellite ? paneById.get(String(satellite.paneId)) : null
        onSelect?.(project)
        if (pane) onInspectPane?.(pane)
      }}
      onHover={(project) => {
        const satellite = project?.satellites?.[0]; const pane = satellite ? paneById.get(String(satellite.paneId)) : null
        onHover?.(project); onHoverPane?.(pane || null)
      }}
      onFocus={onSelect}
    />
  )
}

export { PlanetaryScene } from '../ui/planetary-scene/planetary-scene.jsx'
