export function clampZoom(k, min = 0.25, max = 2.5) { return Math.max(min, Math.min(max, k)) }
export function viewportTransform(viewport = {}) { return 'translate(' + (viewport.x || 0) + ' ' + (viewport.y || 0) + ') scale(' + (viewport.k || 1) + ')' }
export function centerOn(target, frame, k = 1) { return { x: frame.width / 2 - (target.x + target.width / 2) * k, y: frame.height / 2 - (target.y + target.height / 2) * k, k } }
