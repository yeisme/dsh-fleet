function list(value) { return Array.isArray(value) ? value : [] }
function paneFiles(pane) { return list(pane?.changedFiles ?? pane?.git?.changedFiles ?? pane?.files).filter(v => typeof v === 'string' && v.length > 0) }
export function detectConflicts(panes = [], now = Date.now()) {
  const groups = new Map()
  for (const pane of list(panes)) for (const file of paneFiles(pane)) { const key = String(pane?.worktree?.id ?? pane?.worktreeId ?? pane?.cwd ?? '') + ':' + file; const group = groups.get(key) ?? { paneIds: [], paths: [], since: now }; if (pane?.id && !group.paneIds.includes(pane.id)) group.paneIds.push(pane.id); if (!group.paths.includes(file)) group.paths.push(file); groups.set(key, group) }
  return [...groups.entries()].filter(([, group]) => group.paneIds.length >= 2).map(([key, group]) => ({ id: 'conflict-' + key.slice(0, 48), severity: 'high', kind: 'same-file-concurrent-write', paneIds: group.paneIds, paths: group.paths.slice(0, 5), since: group.since }))
}
export function conflictLinks(conflicts = [], now = Date.now()) { return conflicts.map(c => ({ id: c.id, kind: 'conflict', from: { paneId: c.paneIds[0] }, to: { paneId: c.paneIds[1] }, active: true, since: c.since ?? now, label: c.paths?.[0] ?? 'conflict' })) }
