export const MAX_BATCH_TARGETS = 20
export const KEY_CHORDS = Object.freeze(['cmd+f', 'shift+drag', 'shift+click', 'space+drag', 'esc', 'enter', 'space', 'shift+arrow'])
export function rectFromPoints(start, end) { return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) } }
export function pointInRect(point, rect) { return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height }
export function selectInRect(nodes, rect) { return nodes.filter((node) => pointInRect({ x: node.x + (node.width || 0) / 2, y: node.y + (node.height || 0) / 2 }, rect)).map((node) => node.id) }
export function clampBatchTargets(ids, max = MAX_BATCH_TARGETS) { return [...new Set(ids)].slice(0, max) }
