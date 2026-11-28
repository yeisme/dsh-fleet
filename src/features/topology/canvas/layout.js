const idOf = (item) => String(item?.id ?? item?.projectId ?? item?.key ?? '')
export function projectGroups(panes = []) {
  const groups = new Map()
  const list = Array.isArray(panes) ? panes.filter(Boolean) : []
  for (const pane of list.filter((item) => item.agent !== null)) {
    const id = String(pane.projectId ?? pane.project ?? pane.workspaceId ?? 'project:default')
    const group = groups.get(id) ?? { id, label: pane.projectLabel ?? pane.workspaceLabel ?? id, panes: [], shells: 0 }
    group.panes.push(pane)
    groups.set(id, group)
  }
  for (const pane of list.filter((item) => item.agent === null)) {
    const preferred = String(pane.projectId ?? pane.project ?? pane.workspaceId ?? '')
    const group = groups.get(preferred) ?? (groups.size === 1 ? groups.values().next().value : null)
    if (group) group.shells += 1
  }
  return [...groups.values()]
}
export function layoutProjects(projects = [], previous = [], { width = 260, height = 150, gap = 28 } = {}) {
  const prior = new Map((Array.isArray(previous) ? previous : previous?.projects ?? []).map((item) => [idOf(item), item]))
  const sorted = [...(Array.isArray(projects) ? projects : [])].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')) || String(idOf(a)).localeCompare(idOf(b)))
  const result = []; const used = new Set(); let index = 0
  for (const project of sorted) { const old = prior.get(idOf(project)); if (old && Number.isFinite(old.x) && Number.isFinite(old.y)) { result.push({ ...project, id: idOf(project), x: old.x, y: old.y, width: old.width ?? width, height: old.height ?? height }); used.add(old.x + ':' + old.y) } }
  for (const project of sorted) { if (result.some((item) => item.id === idOf(project))) continue; let x; let y; do { x = (index % 4) * (width + gap); y = Math.floor(index / 4) * (height + gap); index += 1 } while (used.has(x + ':' + y)); used.add(x + ':' + y); result.push({ ...project, id: idOf(project), x, y, width, height }) }
  return result
}
export function canvasBounds(layout = []) { return layout.reduce((bounds, item) => ({ x: Math.min(bounds.x, item.x ?? 0), y: Math.min(bounds.y, item.y ?? 0), right: Math.max(bounds.right, (item.x ?? 0) + (item.width ?? 0)), bottom: Math.max(bounds.bottom, (item.y ?? 0) + (item.height ?? 0)) }), { x: 0, y: 0, right: 0, bottom: 0 }) }
