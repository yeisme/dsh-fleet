const priority = (item, selectedId) => (item.id === selectedId ? 100 : item.project?.tone === 'conflict' ? 60 : item.project?.tone === 'blocked' ? 45 : item.project?.tone === 'working' ? 20 : 8) + (item.screen?.scale || 0)

export function resolveLabels(projected = [], { selectedId = null, limit = 14 } = {}) {
  const accepted = []; const sorted = projected.slice().sort((a, b) => priority(b, selectedId) - priority(a, selectedId))
  for (const item of sorted) {
    if (accepted.length >= limit) break
    const width = Math.max(54, String(item.project?.name || item.id).length * 7 + 18); const height = 22
    const x = item.screen.sx + 10; const y = item.screen.sy - height - 6
    const box = { x, y, width, height }
    if (accepted.some((other) => box.x < other.x + other.width && box.x + box.width > other.x && box.y < other.y + other.height && box.y + box.height > other.y)) continue
    accepted.push({ ...item, box, label: item.project?.name || item.id })
  }
  return accepted
}
