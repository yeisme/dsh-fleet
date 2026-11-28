/**
 * Pure JS Topology & Structure helpers (V8).
 * ZERO React / DOM imports so `node --test` imports and tests directly.
 *
 * Exports:
 *  - Pan & zoom canvas math: `createCanvasTransform`, `clampZoom`, `zoomAroundPoint`,
 *    `panTransform`, `fitCanvasTransform`
 *  - Status & Shell tone classification: `classifyNodeTone` (guarantees idle/raw shells
 *    `pane.agent === null` ALWAYS map to calm `'shell'` / `'slate'`, NEVER red/error)
 *  - Two-stage click state machine: `createInspectState`, `reduceInspectState`
 *    (1st click opens/switches NodeDetailSheet without navigation; same-node click or
 *    CLOSE dismisses; double-click or ENTER navigates to Workbench)
 *  - Preview & graph highlight helpers: `extractScreenPreviewLines`, `computeRelatedNodeIds`
 */
import { isStalled } from '../../shared/fleet/attention.js'
import { stripAnsi } from './ansi.js'

export const ZOOM_MIN = 0.45
export const ZOOM_MAX = 1.85
export const ZOOM_STEP = 0.15
export const LENS_STORAGE_KEY = 'dsh-fleet:structure-lens'
export const TOPOLOGY_LENSES = Object.freeze([
  'graph',
  '3d',
  'worktrees',
  'spatial',
  'hierarchy',
])

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/**
 * Clamp a zoom scale strictly to `[0.45, 1.85]`.
 * Non-finite or non-positive inputs safely fall back to `1`.
 */
export function clampZoom(scale) {
  if (!finite(scale) || scale <= 0) return 1
  const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, scale))
  return Math.round(clamped * 1000) / 1000
}

/**
 * Create a normalized 2D infinite canvas transform `{ x, y, scale }`.
 */
export function createCanvasTransform({ x = 0, y = 0, scale = 1 } = {}) {
  return {
    x: finite(x) ? Math.round(x * 100) / 100 : 0,
    y: finite(y) ? Math.round(y * 100) / 100 : 0,
    scale: clampZoom(scale),
  }
}

/**
 * Translate a canvas transform by `(dx, dy)` screen pixels.
 */
export function panTransform(transform, dx = 0, dy = 0) {
  const prev = createCanvasTransform(transform)
  const nextX = prev.x + (finite(dx) ? dx : 0)
  const nextY = prev.y + (finite(dy) ? dy : 0)
  return {
    x: Math.round(nextX * 100) / 100,
    y: Math.round(nextY * 100) / 100,
    scale: prev.scale,
  }
}

/**
 * Zoom smoothly around focal viewport coordinates `(cx, cy)` so the world point
 * directly beneath `(cx, cy)` stays stationary on screen.
 */
export function zoomAroundPoint(transform, nextScale, cx = 0, cy = 0) {
  const prev = createCanvasTransform(transform)
  const targetScale = clampZoom(nextScale)
  if (targetScale === prev.scale) return prev

  const focusX = finite(cx) ? cx : 0
  const focusY = finite(cy) ? cy : 0
  const ratio = targetScale / prev.scale
  const nextX = focusX - (focusX - prev.x) * ratio
  const nextY = focusY - (focusY - prev.y) * ratio

  return {
    x: Math.round(nextX * 100) / 100,
    y: Math.round(nextY * 100) / 100,
    scale: targetScale,
  }
}

/**
 * Compute a centered fit transform for placing `content` inside `viewport`.
 */
export function fitCanvasTransform(content, viewport, padding = 28) {
  const cw = finite(content?.width) && content.width > 0 ? content.width : 0
  const ch = finite(content?.height) && content.height > 0 ? content.height : 0
  const vw = finite(viewport?.width) && viewport.width > 0 ? viewport.width : 0
  const vh = finite(viewport?.height) && viewport.height > 0 ? viewport.height : 0
  if (cw <= 0 || ch <= 0 || vw <= 0 || vh <= 0) {
    return createCanvasTransform({ x: 0, y: 0, scale: 1 })
  }

  const pad = finite(padding) && padding >= 0 ? padding : 28
  const availW = Math.max(120, vw - pad * 2)
  const availH = Math.max(120, vh - pad * 2)
  const rawScale = Math.min(availW / cw, availH / ch, 1.05)
  const scale = clampZoom(rawScale)
  const x = Math.max(pad, (vw - cw * scale) / 2)
  const y = Math.max(pad, Math.min(pad * 1.5, (vh - ch * scale) / 2))

  return createCanvasTransform({ x, y, scale })
}

const TONE_DEFS = Object.freeze({
  shell: Object.freeze({
    status: 'shell',
    tone: 'slate',
    iconTone: 'slate',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--shell dsh-fleet-dot--idle',
    color: 'var(--fleet-c-idle, #8e8e93)',
    label: 'Shell',
    isShell: true,
  }),
  working: Object.freeze({
    status: 'working',
    tone: 'blue',
    iconTone: 'blue',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--working',
    color: 'var(--dsw-alias-state-business-primary, var(--fleet-c-working, #0A84FF))',
    label: '运行中',
    isShell: false,
  }),
  blocked: Object.freeze({
    status: 'blocked',
    tone: 'amber',
    iconTone: 'amber',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--blocked',
    color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #FF9F0A)))',
    label: '待审批',
    isShell: false,
  }),
  done: Object.freeze({
    status: 'done',
    tone: 'emerald',
    iconTone: 'emerald',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--done',
    color: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30D158))',
    label: '已完成',
    isShell: false,
  }),
  stalled: Object.freeze({
    status: 'stalled',
    tone: 'coral',
    iconTone: 'coral',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--stalled',
    color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error, #FF453A))',
    label: '停滞',
    isShell: false,
  }),
  idle: Object.freeze({
    status: 'idle',
    tone: 'slate',
    iconTone: 'slate',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--idle',
    color: 'var(--fleet-c-idle, #8e8e93)',
    label: '空闲',
    isShell: false,
  }),
  offline: Object.freeze({
    status: 'offline',
    tone: 'slate',
    iconTone: 'slate',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--idle',
    color: 'var(--fleet-c-idle, #8e8e93)',
    label: '离线',
    isShell: false,
  }),
})

/**
 * Classify any pane into its semantic status, macOS IconTile tone, dot class, and color.
 * CRITICAL: Raw/idle shells (`pane.agent === null`) ALWAYS resolve to calm `'shell'` / `'slate'`
 * (`dsh-fleet-dot--shell dsh-fleet-dot--idle`) and NEVER show an error/coral red dot.
 */
export function classifyNodeTone(pane, now = Date.now()) {
  if (!pane || typeof pane !== 'object') return TONE_DEFS.idle
  if (pane.agent === null) return TONE_DEFS.shell

  if (pane.status === 'working' && (pane.stalled === true || isStalled(pane, now))) {
    return TONE_DEFS.stalled
  }
  if (pane.status === 'stalled') return TONE_DEFS.stalled
  if (pane.status === 'working') return TONE_DEFS.working
  if (pane.status === 'blocked') return TONE_DEFS.blocked
  if (pane.status === 'done') return TONE_DEFS.done
  if (pane.status === 'offline') return TONE_DEFS.offline
  return TONE_DEFS.idle
}

/**
 * Create initial state for the two-stage topology click state machine.
 */
export function createInspectState(initialPaneId = null) {
  const cleanId = typeof initialPaneId === 'string' && initialPaneId.trim() ? initialPaneId.trim() : null
  return {
    inspectedPaneId: cleanId,
    sheetOpen: Boolean(cleanId),
    navigatePaneId: null,
    lastInteraction: cleanId ? 'inspect' : null,
  }
}

/**
 * Pure two-stage click state machine shared across all 5 topology lenses:
 *  - `INSPECT`: 1st click opens/switches NodeDetailSheet WITHOUT navigation (`navigatePaneId: null`).
 *    Clicking the already-inspected node again (when `toggleSame !== false`) dismisses the sheet.
 *  - `CLOSE`: dismisses NodeDetailSheet cleanly.
 *  - `ENTER`: double-click or clicking `进入工作台对话` triggers navigation (`navigatePaneId: id`)
 *    and closes the sheet.
 *  - `CONSUME_NAVIGATION`: clears `navigatePaneId` after navigation callback runs.
 *  - `SYNC_PANES`: auto-closes sheet if the inspected pane no longer exists in live state.
 */
export function reduceInspectState(state, action) {
  const prev = state && typeof state === 'object' ? state : createInspectState(null)
  if (!action || typeof action !== 'object') return prev

  switch (action.type) {
    case 'INSPECT': {
      const nextId = typeof action.paneId === 'string' && action.paneId.trim()
        ? action.paneId.trim()
        : null
      if (!nextId) {
        return {
          inspectedPaneId: null,
          sheetOpen: false,
          navigatePaneId: null,
          lastInteraction: 'dismiss',
        }
      }
      const toggleSame = action.toggleSame !== false
      if (toggleSame && prev.sheetOpen && prev.inspectedPaneId === nextId) {
        return {
          inspectedPaneId: null,
          sheetOpen: false,
          navigatePaneId: null,
          lastInteraction: 'dismiss',
        }
      }
      return {
        inspectedPaneId: nextId,
        sheetOpen: true,
        navigatePaneId: null,
        lastInteraction: 'inspect',
      }
    }

    case 'CLOSE':
      return {
        inspectedPaneId: null,
        sheetOpen: false,
        navigatePaneId: null,
        lastInteraction: 'dismiss',
      }

    case 'ENTER': {
      const targetId = (typeof action.paneId === 'string' && action.paneId.trim())
        ? action.paneId.trim()
        : prev.inspectedPaneId
      if (!targetId) return prev
      return {
        inspectedPaneId: null,
        sheetOpen: false,
        navigatePaneId: targetId,
        lastInteraction: 'enter',
      }
    }

    case 'CONSUME_NAVIGATION':
      if (!prev.navigatePaneId) return prev
      return { ...prev, navigatePaneId: null }

    case 'SYNC_PANES': {
      if (!prev.inspectedPaneId) return prev
      const ids = Array.isArray(action.paneIds)
        ? new Set(action.paneIds)
        : (action.paneIds instanceof Set ? action.paneIds : null)
      if (!ids || ids.has(prev.inspectedPaneId)) return prev
      return {
        inspectedPaneId: null,
        sheetOpen: false,
        navigatePaneId: null,
        lastInteraction: 'dismiss',
      }
    }

    default:
      return prev
  }
}

const PREVIEW_CHROME_PATTERNS = [
  /^[\u2500-\u257f=\-_~\s]+$/,
  /^\s*\?\s+for shortcuts\b/i,
  /\bfor agents\b.*\bfor shortcuts\b/i,
  /\bf2 to view\b/i,
  /^\s*esc to (?:cancel|interrupt|close)\b/i,
  /\bContext\s+\d{1,3}%/i,
  /\b\d{1,3}%\s+context\b/i,
  /^\s*(?:auto|plan|bypass)\s*\u00b7/i,
  /^\s*shift\+tab\b/i,
]

/**
 * Extract a clean N-line live terminal preview excerpt for `NodeDetailSheet`.
 * Strips ANSI codes, pure rule lines, and TUI footer chrome.
 */
export function extractScreenPreviewLines(rawScreenText, maxLines = 6) {
  if (typeof rawScreenText !== 'string' || !rawScreenText) return []
  const limit = finite(maxLines) && maxLines > 0 ? Math.floor(maxLines) : 6
  const plain = stripAnsi(rawScreenText).replace(/\r\n?/g, '\n')
  const cleaned = []
  for (const rawLine of plain.split('\n')) {
    const trimmed = rawLine.trimEnd()
    const compact = trimmed.trim()
    if (!compact) continue
    if (PREVIEW_CHROME_PATTERNS.some((re) => re.test(compact))) continue
    cleaned.push(trimmed)
  }
  if (cleaned.length <= limit) return cleaned
  return cleaned.slice(cleaned.length - limit)
}

/**
 * Compute all upstream & downstream connected node IDs and edge IDs for a focused
 * topology node (workspace `ws:...`, agent `node:...`, or swarm worker `swarm:...`).
 */
export function computeRelatedNodeIds(edges, focusNodeId) {
  const nodeIds = new Set()
  const edgeIds = new Set()
  if (!focusNodeId || !Array.isArray(edges) || edges.length === 0) {
    return { nodeIds, edgeIds }
  }

  nodeIds.add(focusNodeId)

  // Trace upstream (incoming edges -> parents)
  const upQueue = [focusNodeId]
  const upVisited = new Set([focusNodeId])
  while (upQueue.length > 0) {
    const cur = upQueue.shift()
    for (const edge of edges) {
      if (!edge || edge.to !== cur) continue
      edgeIds.add(edge.id)
      nodeIds.add(edge.from)
      if (!upVisited.has(edge.from)) {
        upVisited.add(edge.from)
        upQueue.push(edge.from)
      }
    }
  }

  // Trace downstream (outgoing edges -> children)
  const downQueue = [focusNodeId]
  const downVisited = new Set([focusNodeId])
  while (downQueue.length > 0) {
    const cur = downQueue.shift()
    for (const edge of edges) {
      if (!edge || edge.from !== cur) continue
      edgeIds.add(edge.id)
      nodeIds.add(edge.to)
      if (!downVisited.has(edge.to)) {
        downVisited.add(edge.to)
        downQueue.push(edge.to)
      }
    }
  }

  return { nodeIds, edgeIds }
}
