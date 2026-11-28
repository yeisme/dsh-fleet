export const selectPane = (id) => (state) => state?.panes?.get?.(String(id)) ?? null
export const selectPaneIds = (filter = null) => (state) => {
  const ids = [...(state?.panes?.keys?.() ?? [])]
  return typeof filter === 'function' ? ids.filter((id) => filter(state.panes.get(id), id)) : ids
}
export const selectCounts = (state) => state?.counts ?? {}
export const selectPlanets = (state) => state?.planetaryState ?? null
export const selectPlanet = (id) => (state) => (state?.planetaryState?.projects ?? []).find((item) => String(item.id) === String(id)) ?? null
export const selectCapabilities = (state) => state?.capabilities ?? state?.planetaryState?.capabilities ?? {}
