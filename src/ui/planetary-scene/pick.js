export function pickRect(rect, projected = []) {
  if (!rect) return null
  const left = Math.min(rect.x ?? rect.left ?? 0, rect.right ?? rect.x ?? 0); const right = Math.max(rect.x ?? rect.left ?? 0, rect.right ?? rect.x ?? 0)
  const top = Math.min(rect.y ?? rect.top ?? 0, rect.bottom ?? rect.y ?? 0); const bottom = Math.max(rect.y ?? rect.top ?? 0, rect.bottom ?? rect.y ?? 0)
  return projected.filter((item) => item.screen && item.screen.sx >= left && item.screen.sx <= right && item.screen.sy >= top && item.screen.sy <= bottom).map((item) => item.id)
}

export function pickPoint(x, y, projected = [], radius = 28) {
  let best = null; let bestDistance = Infinity
  for (const item of projected) {
    if (!item.screen) continue
    const distance = Math.hypot(item.screen.sx - x, item.screen.sy - y)
    if (distance <= Math.max(radius, item.radius * item.screen.scale) && distance < bestDistance) { best = item; bestDistance = distance }
  }
  return best
}
