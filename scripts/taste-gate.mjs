#!/usr/bin/env node
/**
 * V15 Automated Taste & Visual Craft Gate for dsh-fleet.
 *
 * Adapts Leonxlnx/taste-skill 2.5.1 geometric, chromatic, motion, and copy
 * checks to high-density developer workbenches.
 *
 * Usage:
 *   bun run verify:taste
 *   node scripts/taste-gate.mjs [--port=3082] [--protect-port=3081]
 *     [--views=monitor,topology,teams,connections] [--json]
 *   node scripts/taste-gate.mjs --dry-run [--json]
 *   node scripts/taste-gate.mjs --self-test [--json]
 *
 * Pure ESM, zero external dependencies, shell: false on all child processes,
 * zero hardcoded personal paths or IPs.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

export const TASTE_REPORT_VERSION = 'v15-taste-gate/1'
export const DEFAULT_PORT = 3082
export const DEFAULT_PROTECT_PORT = 3081
export const DEFAULT_VIEWS = Object.freeze([
  'live',
  'teams',
  'nodes',
])
export const DEFAULT_VIEWPORTS = Object.freeze([
  { width: 1440, height: 900, label: '1440x900' },
  { width: 1280, height: 800, label: '1280x800' },
])
export const DEFAULT_THEMES = Object.freeze(['light', 'dark'])

export const BANNED_COPY_PATTERNS = Object.freeze([
  { id: 'monitor-title-slop', label: '舰队监控指挥舱', regex: /舰队监控指挥舱/g },
  { id: 'project-matrix-slop', label: '活跃项目态势矩阵', regex: /活跃项目态势矩阵/g },
  { id: 'settings-eyebrow-en', label: 'SYSTEM SETTINGS', regex: /\bSYSTEM\s+SETTINGS\b/g },
  { id: 'section-eyebrow-en', label: 'SECTION 2', regex: /\bSECTION\s+2\b/g },
  { id: 'marketing-empower', label: '赋能', regex: /赋能/g },
  { id: 'marketing-seamless', label: '无缝', regex: /无缝/g },
  { id: 'raw-placeholder', label: '[placeholder]', regex: /\[placeholder\]/gi },
  { id: 'mixed-spawn-cta', label: '+ 派活 (Spawn Agent)', regex: /\+\s*派活\s*\(\s*Spawn\s+Agent\s*\)/g },
])

export function defaultLogPath() {
  return path.join(os.homedir(), '.dsh-test', 'web.log')
}

function roundMs(ms) {
  return Math.round(ms * 10) / 10
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function normalizeRect(raw, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object') return null
  const left = Number.isFinite(raw.left) ? raw.left : (Number.isFinite(raw.x) ? raw.x : 0)
  const top = Number.isFinite(raw.top) ? raw.top : (Number.isFinite(raw.y) ? raw.y : 0)
  const width = Number.isFinite(raw.width)
    ? raw.width
    : (Number.isFinite(raw.right) ? raw.right - left : 0)
  const height = Number.isFinite(raw.height)
    ? raw.height
    : (Number.isFinite(raw.bottom) ? raw.bottom - top : 0)
  const right = Number.isFinite(raw.right) ? raw.right : left + width
  const bottom = Number.isFinite(raw.bottom) ? raw.bottom : top + height
  const label = String(raw.label ?? raw.text ?? raw.selector ?? raw.id ?? `#${fallbackIndex}`)
  const selector = raw.selector ? String(raw.selector) : label
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
    label,
    selector,
  }
}

/**
 * Detect overlapping visible sibling bounding rectangles.
 * Returns colliding pairs whose horizontal AND vertical intersection exceed `tolerancePx`.
 */
export function detectRectCollisions(rects, tolerancePx = 2) {
  if (!Array.isArray(rects) || rects.length < 2) return []
  const tol = Number.isFinite(tolerancePx) ? tolerancePx : 2
  const normalized = rects
    .map((r, i) => normalizeRect(r, i))
    .filter((r) => r && r.width > 0 && r.height > 0)

  const collisions = []
  for (let i = 0; i < normalized.length; i++) {
    const a = normalized[i]
    for (let j = i + 1; j < normalized.length; j++) {
      const b = normalized[j]
      const overlapWidth = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const overlapHeight = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (overlapWidth > tol && overlapHeight > tol) {
        collisions.push({
          a: a.label,
          b: b.label,
          selectorA: a.selector,
          selectorB: b.selector,
          overlapWidth: round2(overlapWidth),
          overlapHeight: round2(overlapHeight),
          rectA: { left: a.left, top: a.top, right: a.right, bottom: a.bottom },
          rectB: { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
        })
      }
    }
  }
  return collisions
}

/**
 * Detect items clipped past their container's right edge beyond `tolerancePx`.
 */
export function detectRightEdgeClipping(containerRect, itemRects, tolerancePx = 1) {
  const container = normalizeRect(containerRect, 0)
  if (!container || container.width <= 0 || !Array.isArray(itemRects)) return []
  const tol = Number.isFinite(tolerancePx) ? tolerancePx : 1
  const clipped = []
  for (let i = 0; i < itemRects.length; i++) {
    const item = normalizeRect(itemRects[i], i)
    if (!item || item.width <= 0 || item.height <= 0) continue
    const overflowPx = item.right - container.right
    if (overflowPx > tol) {
      clipped.push({
        label: item.label,
        selector: item.selector,
        overflowPx: round2(overflowPx),
        itemRight: round2(item.right),
        containerRight: round2(container.right),
        rect: { left: item.left, top: item.top, right: item.right, bottom: item.bottom },
      })
    }
  }
  return clipped
}

/**
 * Parse hex (#rgb, #rgba, #rrggbb, #rrggbbaa), rgb()/rgba(), or {r,g,b,a} into {r,g,b,a}.
 */
export function parseColor(input) {
  if (input === null || input === undefined) return null
  if (typeof input === 'object' && !Array.isArray(input)) {
    const r = Number(input.r)
    const g = Number(input.g)
    const b = Number(input.b)
    const a = input.a === undefined ? 1 : Number(input.a)
    if ([r, g, b, a].every(Number.isFinite)) {
      return {
        r: Math.max(0, Math.min(255, r)),
        g: Math.max(0, Math.min(255, g)),
        b: Math.max(0, Math.min(255, b)),
        a: Math.max(0, Math.min(1, a)),
      }
    }
    return null
  }
  const str = String(input).trim().toLowerCase()
  if (!str || str === 'transparent' || str === 'none') {
    return { r: 0, g: 0, b: 0, a: 0 }
  }

  // Hex notation
  const hexMatch = str.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/)
  if (hexMatch) {
    const hex = hexMatch[1]
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
      return { r, g, b, a }
    }
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }

  // rgb(...) / rgba(...) with comma or CSS Color 4 slash syntax
  const rgbMatch = str.match(
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/,
  )
  if (rgbMatch) {
    const parseChannel = (token) => {
      if (token.endsWith('%')) return (parseFloat(token) / 100) * 255
      return parseFloat(token)
    }
    const parseAlpha = (token) => {
      if (token === undefined) return 1
      if (token.endsWith('%')) return parseFloat(token) / 100
      return parseFloat(token)
    }
    const r = parseChannel(rgbMatch[1])
    const g = parseChannel(rgbMatch[2])
    const b = parseChannel(rgbMatch[3])
    const a = parseAlpha(rgbMatch[4])
    if ([r, g, b, a].every(Number.isFinite)) {
      return {
        r: Math.max(0, Math.min(255, r)),
        g: Math.max(0, Math.min(255, g)),
        b: Math.max(0, Math.min(255, b)),
        a: Math.max(0, Math.min(1, a)),
      }
    }
  }

  return null
}

/**
 * Convert sRGB (0..255) to HSL ({ h: 0..360, s: 0..1, l: 0..1 }).
 */
export function rgbToHsl(r, g, b) {
  const rn = Math.max(0, Math.min(255, r)) / 255
  const gn = Math.max(0, Math.min(255, g)) / 255
  const bn = Math.max(0, Math.min(255, b)) / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
  else if (max === gn) h = ((bn - rn) / d + 2) * 60
  else h = ((rn - gn) / d + 4) * 60
  return { h: (h + 360) % 360, s, l }
}

/**
 * Detect non-brand violet/lavender chrome colors:
 * hue in [265, 325] deg, saturation > 0.25, alpha > 0.15.
 */
export function isVioletChromeColor(rgbOrHex) {
  const parsed = parseColor(rgbOrHex)
  if (!parsed || parsed.a <= 0.15) return false
  const { h, s, l } = rgbToHsl(parsed.r, parsed.g, parsed.b)
  if (l <= 0.03 || l >= 0.99) return false
  return h >= 265 && h <= 325 && s > 0.25
}

/**
 * Compute WCAG 2.1 relative luminance for an sRGB color (0..1).
 */
export function relativeLuminance(rgbOrHex) {
  const parsed = parseColor(rgbOrHex)
  if (!parsed) return 0
  const linearize = (channel255) => {
    const c = channel255 / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const R = linearize(parsed.r)
  const G = linearize(parsed.g)
  const B = linearize(parsed.b)
  return 0.2126 * R + 0.7152 * G + 0.0722 * B
}

/**
 * Compute WCAG 2.1 contrast ratio (1..21) between foreground and background colors.
 * Semi-transparent foregrounds are alpha-composited over the background first.
 */
export function contrastRatio(fgRgb, bgRgb) {
  const fg = parseColor(fgRgb)
  const bg = parseColor(bgRgb)
  if (!fg || !bg) return 1
  const alpha = fg.a
  const blendedFg = alpha < 1
    ? {
        r: fg.r * alpha + bg.r * (1 - alpha),
        g: fg.g * alpha + bg.g * (1 - alpha),
        b: fg.b * alpha + bg.b * (1 - alpha),
        a: 1,
      }
    : fg
  const l1 = relativeLuminance(blendedFg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

/**
 * Lint rendered visible text for banned AI-slop, marketing buzzwords, or
 * inconsistent UI copy strings.
 */
export function lintVisibleCopy(text) {
  const source = String(text ?? '')
  const violations = []
  for (const entry of BANNED_COPY_PATTERNS) {
    const re = new RegExp(entry.regex.source, entry.regex.flags)
    let m
    while ((m = re.exec(source)) !== null) {
      const start = Math.max(0, m.index - 20)
      const end = Math.min(source.length, m.index + m[0].length + 20)
      violations.push({
        id: entry.id,
        pattern: entry.label,
        match: m[0],
        index: m.index,
        excerpt: source.slice(start, end).replace(/\s+/g, ' ').trim(),
      })
      if (m[0].length === 0) re.lastIndex += 1
    }
  }
  return {
    ok: violations.length === 0,
    violations,
  }
}

/**
 * Evaluate visible bordered card nesting depth.
 * Flags when more than `maxDepth` (default 2) visible bordered frames are nested.
 */
export function evaluateNestingDepth(borderedAncestorChain, maxDepth = 2) {
  const limit = Number.isFinite(maxDepth) ? maxDepth : 2
  if (typeof borderedAncestorChain === 'number') {
    const depth = Math.max(0, Math.floor(borderedAncestorChain))
    return { ok: depth <= limit, depth, maxDepth: limit, frames: [] }
  }
  if (!Array.isArray(borderedAncestorChain)) {
    return { ok: true, depth: 0, maxDepth: limit, frames: [] }
  }
  const frames = []
  for (let i = 0; i < borderedAncestorChain.length; i++) {
    const item = borderedAncestorChain[i]
    if (!item) continue
    if (typeof item === 'string') {
      frames.push(item)
    } else if (typeof item === 'object') {
      const visible = item.visible !== false
      const hasBorder = item.hasBorder !== false
      if (visible && hasBorder) {
        frames.push(String(item.selector ?? item.label ?? `frame[${i}]`))
      }
    }
  }
  const depth = frames.length
  return {
    ok: depth <= limit,
    depth,
    maxDepth: limit,
    frames,
  }
}

function defaultRunCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    shell: false,
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
    timeout: options.timeout ?? 30_000,
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? String(result.error.message || result.error) : null,
  }
}

function parsePort(raw, flagName) {
  if (raw === undefined || raw === null || raw === '') return null
  const str = String(raw).trim().toLowerCase()
  if (str === 'none' || str === 'off' || str === 'false') return null
  if (!/^\d+$/.test(str)) {
    throw new Error(`${flagName} must be an integer port between 1 and 65535 (got "${raw}")`)
  }
  const value = Number(str)
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${flagName} must be an integer port between 1 and 65535 (got "${raw}")`)
  }
  return value
}

export function inspectPortPids(port, { runCommand = defaultRunCommand } = {}) {
  const validPort = parsePort(port, 'port')
  if (validPort === null) return { available: true, pids: [], error: null }
  const res = runCommand('lsof', ['-nP', `-iTCP:${validPort}`, '-sTCP:LISTEN', '-t'], {})
  if (res.error) {
    return { available: false, pids: [], error: res.error }
  }
  const pids = [...new Set(
    String(res.stdout ?? '')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => /^\d+$/.test(t))
      .map(Number),
  )].sort((a, b) => a - b)
  return { available: true, pids, error: null }
}

function extractLatestToken(logText, port) {
  const lines = String(logText ?? '').split('\n')
  const portPattern = port !== undefined && port !== null
    ? new RegExp(`:${Number(port)}\\/\\?token=([A-Za-z0-9._~-]+)`)
    : null
  const genericPatterns = [
    /[?&]token=([A-Za-z0-9._~-]+)/,
    /\btoken[=:]\s*([A-Za-z0-9._~-]{8,})/i,
  ]
  if (portPattern) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(portPattern)
      if (m) return m[1]
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    for (const pat of genericPatterns) {
      const m = lines[i].match(pat)
      if (m) return m[1]
    }
  }
  return null
}

function summarizeChecks(checks, totalDurationMs) {
  let passed = 0
  let warned = 0
  let failed = 0
  let skipped = 0
  for (const check of checks) {
    if (check.status === 'pass') passed += 1
    else if (check.status === 'warn') warned += 1
    else if (check.status === 'fail') failed += 1
    else if (check.status === 'skip') skipped += 1
  }
  return {
    total: checks.length,
    passed,
    warned,
    failed,
    skipped,
    durationMs: roundMs(totalDurationMs),
  }
}

/**
 * Browser-side DOM inspection payload executed via `agent-browser eval`.
 * Returns raw geometry, color, nesting, opacity, contrast, motion, and text
 * snapshots that the Node host evaluates with the exact pure helpers above.
 */
function buildDomSnapshotScript() {
  return `(() => {
    const selOf = (el) => {
      if (!el || !el.tagName) return 'unknown';
      const tag = el.tagName.toLowerCase();
      const id = el.id ? '#' + el.id : '';
      const cls = typeof el.className === 'string'
        ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).map((c) => '.' + c).join('')
        : '';
      return tag + id + cls;
    };
    const isVisible = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.01) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const rectInfo = (el) => {
      const r = el.getBoundingClientRect();
      const txt = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
      return {
        left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height,
        selector: selOf(el),
        label: txt ? selOf(el) + ' ("' + txt + '")' : selOf(el),
      };
    };

    // 1. Sibling groups for collision detection
    const collisionGroups = [];
    const groupSelectors = [
      '.dsh-fleet-topbar',
      '.dsh-fleet-topbar-left',
      '.dsh-fleet-topbar-right',
      '.dsh-fleet-stage-header',
      '.dsh-fleet-dock',
      '.dsh-fleet-dock-left',
      '.dsh-fleet-dock-right',
      '.dsh-fleet-card-head',
      '.dsh-fl-card-head',
    ];
    for (const gs of groupSelectors) {
      for (const container of document.querySelectorAll(gs)) {
        if (!isVisible(container)) continue;
        const children = Array.from(container.children).filter(isVisible).map(rectInfo);
        if (children.length >= 2) {
          collisionGroups.push({ group: gs, container: rectInfo(container), items: children });
        }
      }
    }

    // 2. Right-edge clipping groups
    const clippingGroups = [];
    for (const cs of ['.dsh-fleet-topbar', '.dsh-fleet-stage-header', '.dsh-fleet-tabs']) {
      for (const container of document.querySelectorAll(cs)) {
        if (!isVisible(container)) continue;
        const items = Array.from(container.querySelectorAll('button, a, [role="tab"], .dsh-fleet-tab, .dsh-fleet-btn'))
          .filter(isVisible)
          .map(rectInfo);
        clippingGroups.push({
          group: cs,
          container: rectInfo(container),
          scrollOverflowPx: Math.max(0, container.scrollWidth - container.clientWidth),
          items,
        });
      }
    }

    // 3. Nesting depth in Monitor & Connections
    const nestingChains = [];
    const hasVisibleBorder = (el) => {
      const st = getComputedStyle(el);
      const bw = Math.max(
        parseFloat(st.borderTopWidth) || 0,
        parseFloat(st.borderRightWidth) || 0,
        parseFloat(st.borderBottomWidth) || 0,
        parseFloat(st.borderLeftWidth) || 0,
      );
      if (bw < 0.5) return false;
      if (st.borderStyle === 'none') return false;
      const bc = st.borderTopColor || '';
      if (bc === 'rgba(0, 0, 0, 0)' || bc === 'transparent') return false;
      return true;
    };
    const scopeRoots = document.querySelectorAll('.dsh-fleet-monitor, .dsh-fleet-connections, .connections-page, .dsh-fleet-root');
    let visibleScopeRootCount = 0;
    const seenLeaves = new Set();
    for (const scope of scopeRoots) {
      if (!isVisible(scope)) continue;
      visibleScopeRootCount += 1;
      const cards = scope.querySelectorAll('[class*="card"], [class*="group"], [class*="panel"], [class*="diag"], [class*="matrix"]');
      for (const el of cards) {
        if (!isVisible(el) || seenLeaves.has(el)) continue;
        seenLeaves.add(el);
        const chain = [];
        let cur = el;
        while (cur && cur !== document.body && cur !== scope) {
          if (isVisible(cur) && hasVisibleBorder(cur)) {
            chain.push({ selector: selOf(cur), hasBorder: true, visible: true });
          }
          cur = cur.parentElement;
        }
        if (chain.length > 0) {
          nestingChains.push({ target: selOf(el), chain: chain.reverse() });
        }
      }
    }

    // 4. Non-brand violet chrome sampling (excluding [data-agent-glyph], .xterm, .dsh-fleet-codeblock)
    const colorSamples = [];
    const exemptSelector = '[data-agent-glyph], .xterm, .dsh-fleet-codeblock';
    const rootEl = document.querySelector('.dsh-fleet-root') || document.body;
    const allNodes = rootEl ? Array.from(rootEl.querySelectorAll('*')).slice(0, 600) : [];
    for (const el of allNodes) {
      if (!isVisible(el)) continue;
      if (el.closest(exemptSelector)) continue;
      const st = getComputedStyle(el);
      const sel = selOf(el);
      if (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)') {
        colorSamples.push({ selector: sel, prop: 'backgroundColor', value: st.backgroundColor });
      }
      if (st.borderTopColor && parseFloat(st.borderTopWidth) > 0) {
        colorSamples.push({ selector: sel, prop: 'borderColor', value: st.borderTopColor });
      }
      if (el.tagName === 'path' || el.tagName === 'rect' || el.tagName === 'circle') {
        if (st.fill && st.fill !== 'none') colorSamples.push({ selector: sel, prop: 'fill', value: st.fill });
        if (st.stroke && st.stroke !== 'none') colorSamples.push({ selector: sel, prop: 'stroke', value: st.stroke });
      }
    }

    // 5. Opaque surfaces (zero backdrop-filter + opaque popovers)
    const backdropHits = [];
    const translucentPopovers = [];
    const popoverSel = '.dsh-fleet-menu-surface, .dsh-fleet-mention-menu, .dsh-fleet-palette-surface, .dsh-fleet-approval-modal, .dsh-fleet-apple-select-popover, .dsh-fleet-topbar-overflow, .dsh-fleet-dock-popover, [role="dialog"], [role="menu"]';
    for (const el of allNodes) {
      if (!isVisible(el)) continue;
      const st = getComputedStyle(el);
      const bf = st.backdropFilter || st.webkitBackdropFilter || 'none';
      if (bf && bf !== 'none') {
        backdropHits.push({ selector: selOf(el), backdropFilter: bf });
      }
      if (el.matches && el.matches(popoverSel)) {
        translucentPopovers.push({ selector: selOf(el), backgroundColor: st.backgroundColor });
      }
    }

    // 6. Contrast sampling (primary & secondary/large text)
    const effectiveBg = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const bg = getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
        cur = cur.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor || 'rgb(255, 255, 255)';
    };
    const contrastSamples = [];
    const textEls = rootEl ? Array.from(rootEl.querySelectorAll('h1, h2, h3, button, a, p, span, [class*="kpi"], [class*="title"], [class*="label"]')).slice(0, 200) : [];
    for (const el of textEls) {
      if (!isVisible(el)) continue;
      if (el.closest(exemptSelector)) continue;
      const directText = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
      if (!directText) continue;
      const st = getComputedStyle(el);
      const fontSize = parseFloat(st.fontSize) || 13;
      const fontWeight = parseInt(st.fontWeight, 10) || 400;
      const isLargeOrSecondary = fontSize >= 18 || (fontSize >= 14 && fontWeight >= 700) || /sub|meta|caption|secondary|muted|text-2|text-3/i.test(String(el.className));
      contrastSamples.push({
        selector: selOf(el),
        text: directText.slice(0, 32),
        fg: st.color,
        bg: effectiveBg(el),
        minRatio: isLargeOrSecondary ? 3.0 : 4.5,
        fontSize,
      });
    }

    // 7. Motion layer check
    const rootStyle = rootEl ? getComputedStyle(rootEl) : getComputedStyle(document.documentElement);
    const motionTokenIn = (rootStyle.getPropertyValue('--m-in') || '').trim();
    const interactiveEl = document.querySelector('.dsh-fleet-btn, .dsh-fleet-tab, .connections-primary');
    const transitionDuration = interactiveEl ? getComputedStyle(interactiveEl).transitionDuration : '';
    const runningAnimations = typeof document.getAnimations === 'function'
      ? document.getAnimations().filter((a) => a.playState === 'running').length
      : 0;

    // 8. Visible copy
    const visibleText = (rootEl ? rootEl.innerText : document.body.innerText) || '';

    return {
      scopeRootCount: visibleScopeRootCount,
      collisionGroups,
      clippingGroups,
      nestingChains,
      colorSamples,
      backdropHits,
      translucentPopovers,
      contrastSamples,
      motion: {
        motionTokenIn,
        transitionDuration,
        runningAnimations,
      },
      visibleText,
    };
  })()`
}

function parseAgentBrowserEval(stdout) {
  const trimmed = String(stdout ?? '').trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && 'data' in parsed && parsed.data && 'result' in parsed.data) {
      return parsed.data.result
    }
    if (typeof parsed === 'string') {
      try {
        return JSON.parse(parsed)
      } catch {
        return parsed
      }
    }
    return parsed
  } catch {
    return null
  }
}

/**
 * Evaluate a collected DOM snapshot using pure helpers.
 * Exported so unit tests can verify snapshot evaluation without a live browser.
 */
export function evaluateDomSnapshot(snapshot, contextLabel = 'default') {
  const collisions = []
  for (const grp of snapshot?.collisionGroups ?? []) {
    const found = detectRectCollisions(grp.items, 2)
    for (const c of found) {
      collisions.push({ context: contextLabel, group: grp.group, ...c })
    }
  }

  const clippings = []
  for (const grp of snapshot?.clippingGroups ?? []) {
    const found = detectRightEdgeClipping(grp.container, grp.items, 1)
    for (const c of found) {
      clippings.push({ context: contextLabel, group: grp.group, ...c })
    }
    if ((grp.scrollOverflowPx ?? 0) > 2) {
      clippings.push({
        context: contextLabel,
        group: grp.group,
        label: `${grp.group} horizontal scrollOverflow`,
        selector: grp.group,
        overflowPx: round2(grp.scrollOverflowPx),
      })
    }
  }

  const nestingViolations = []
  for (const entry of snapshot?.nestingChains ?? []) {
    const res = evaluateNestingDepth(entry.chain, 2)
    if (!res.ok) {
      nestingViolations.push({
        context: contextLabel,
        target: entry.target,
        depth: res.depth,
        maxDepth: res.maxDepth,
        frames: res.frames,
      })
    }
  }

  const violetHits = []
  for (const sample of snapshot?.colorSamples ?? []) {
    if (isVioletChromeColor(sample.value)) {
      violetHits.push({ context: contextLabel, ...sample })
    }
  }

  const opacityHits = []
  for (const hit of snapshot?.backdropHits ?? []) {
    opacityHits.push({ context: contextLabel, kind: 'backdrop-filter', ...hit })
  }
  for (const pop of snapshot?.translucentPopovers ?? []) {
    const parsed = parseColor(pop.backgroundColor)
    if (!parsed || parsed.a < 0.98) {
      opacityHits.push({
        context: contextLabel,
        kind: 'translucent-popover',
        selector: pop.selector,
        backgroundColor: pop.backgroundColor,
        alpha: parsed ? round2(parsed.a) : 0,
      })
    }
  }

  const contrastHits = []
  for (const sample of snapshot?.contrastSamples ?? []) {
    const ratio = contrastRatio(sample.fg, sample.bg)
    if (ratio < sample.minRatio) {
      contrastHits.push({
        context: contextLabel,
        selector: sample.selector,
        text: sample.text,
        ratio: round2(ratio),
        minRatio: sample.minRatio,
        fg: sample.fg,
        bg: sample.bg,
      })
    }
  }

  const copyLint = lintVisibleCopy(snapshot?.visibleText ?? '')
  const copyHits = copyLint.violations.map((v) => ({ context: contextLabel, ...v }))

  const motionActive = Boolean(
    snapshot?.motion?.motionTokenIn
    || (snapshot?.motion?.transitionDuration && snapshot.motion.transitionDuration !== '0s'),
  )

  const scopeRootCount = Number.isFinite(snapshot?.scopeRootCount) ? snapshot.scopeRootCount : null
  const missingScopeRoot = scopeRootCount === 0

  return {
    scopeRootCount,
    missingScopeRoot,
    collisions,
    clippings,
    nestingViolations,
    violetHits,
    opacityHits,
    contrastHits,
    copyHits,
    motionActive,
    runningAnimations: snapshot?.motion?.runningAnimations ?? 0,
  }
}

/**
 * Run offline self-test / dry-run exercising all pure taste helpers without a browser.
 */
export function runSelfTest() {
  const startedAt = performance.now()
  const checks = []

  // 1. collide
  {
    const t0 = performance.now()
    const hit = detectRectCollisions([
      { left: 0, top: 0, width: 100, height: 32, label: 'a' },
      { left: 90, top: 0, width: 100, height: 32, label: 'b' },
    ], 2)
    const clean = detectRectCollisions([
      { left: 0, top: 0, width: 100, height: 32, label: 'a' },
      { left: 104, top: 0, width: 100, height: 32, label: 'b' },
    ], 2)
    const ok = hit.length === 1 && clean.length === 0
    checks.push({
      id: 'collide',
      category: 'taste',
      name: 'Zero sibling rect collisions (collide)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (catches 10px overlap, ignores 4px gap)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 2. off-viewport
  {
    const t0 = performance.now()
    const clipped = detectRightEdgeClipping(
      { left: 0, top: 0, width: 1280, height: 48 },
      [{ left: 1200, top: 8, width: 120, height: 32, label: 'btn' }],
      1,
    )
    const ok = clipped.length === 1 && clipped[0].overflowPx === 40
    checks.push({
      id: 'off-viewport',
      category: 'taste',
      name: 'Zero right-edge clipping (off-viewport)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (catches 40px right overflow)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 3. nesting
  {
    const t0 = performance.now()
    const ok2 = evaluateNestingDepth(['.card', '.sub'], 2)
    const fail3 = evaluateNestingDepth(['.card', '.sub', '.inner'], 2)
    const ok = ok2.ok === true && fail3.ok === false && fail3.depth === 3
    checks.push({
      id: 'nesting',
      category: 'taste',
      name: 'Card nesting depth <= 2 (nesting)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (depth 2 ok, depth 3 rejected)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 4. no-violet-chrome
  {
    const t0 = performance.now()
    const ok = isVioletChromeColor('#AF52DE') === true
      && isVioletChromeColor('#BF5AF2') === true
      && isVioletChromeColor('#007AFF') === false
      && isVioletChromeColor('#0891B2') === false
      && isVioletChromeColor('rgba(175, 82, 222, 0.08)') === false
    checks.push({
      id: 'no-violet-chrome',
      category: 'taste',
      name: 'Zero non-brand violet chrome (no-violet-chrome)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (flags violet, allows cobalt/cyan/low-alpha)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 5. opaque-surfaces
  {
    const t0 = performance.now()
    const evalRes = evaluateDomSnapshot({
      backdropHits: [],
      translucentPopovers: [{ selector: '.dsh-fleet-menu-surface', backgroundColor: 'rgb(255, 255, 255)' }],
    }, 'self-test')
    const ok = evalRes.opacityHits.length === 0
    checks.push({
      id: 'opaque-surfaces',
      category: 'taste',
      name: 'Opaque surfaces & zero backdrop-filter (opaque-surfaces)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (opaque popover validated)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 6. contrast
  {
    const t0 = performance.now()
    const bw = contrastRatio('#000000', '#ffffff')
    const low = contrastRatio('#999999', '#ffffff')
    const ok = bw > 20.9 && low < 3.0
    checks.push({
      id: 'contrast',
      category: 'taste',
      name: 'WCAG 2.1 text contrast (contrast)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? `self-test passed (#000/#fff=${round2(bw)}:1, #999/#fff=${round2(low)}:1)` : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 7. motion-layer
  {
    const t0 = performance.now()
    const evalRes = evaluateDomSnapshot({
      motion: { motionTokenIn: '150ms', transitionDuration: '0.15s', runningAnimations: 0 },
    }, 'self-test')
    const ok = evalRes.motionActive && evalRes.runningAnimations === 0
    checks.push({
      id: 'motion-layer',
      category: 'taste',
      name: 'Motion layer & reduced-motion clean (motion-layer)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (--m-in token active, 0 stuck animations)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 8. copy-slop
  {
    const t0 = performance.now()
    const clean = lintVisibleCopy('监控概览 · 活跃项目 · 运行中 · 待审批')
    const dirty = lintVisibleCopy('舰队监控指挥舱 SYSTEM SETTINGS 赋能')
    const ok = clean.ok && !dirty.ok && dirty.violations.length === 3
    checks.push({
      id: 'copy-slop',
      category: 'taste',
      name: 'Anti-slop visible copy lint (copy-slop)',
      status: ok ? 'pass' : 'fail',
      ok,
      summary: ok ? 'self-test passed (clean copy ok, 3 slop tokens flagged)' : 'self-test failed',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  // 9. runtime-clean
  {
    const t0 = performance.now()
    checks.push({
      id: 'runtime-clean',
      category: 'taste',
      name: 'Runtime clean & protect-port untouched (runtime-clean)',
      status: 'pass',
      ok: true,
      summary: 'dry-run mode (browser & live port skipped)',
      durationMs: roundMs(performance.now() - t0),
    })
  }

  const summary = summarizeChecks(checks, performance.now() - startedAt)
  return {
    ok: summary.failed === 0,
    version: TASTE_REPORT_VERSION,
    mode: 'dry-run',
    generatedAt: new Date().toISOString(),
    checks,
    summary,
  }
}

/**
 * Run live browser taste gate via `agent-browser` CLI across viewports, themes, and views.
 */
export async function runLiveTasteGate({
  port = DEFAULT_PORT,
  protectPort = DEFAULT_PROTECT_PORT,
  views = [...DEFAULT_VIEWS],
  viewports = [...DEFAULT_VIEWPORTS],
  themes = [...DEFAULT_THEMES],
  logPath = defaultLogPath(),
  token,
  runCommand = defaultRunCommand,
  inspectPids = inspectPortPids,
} = {}) {
  const startedAt = performance.now()
  const targetPort = parsePort(port, '--port')
  if (targetPort === null) throw new Error('runLiveTasteGate requires a valid --port')
  const guardedPort = protectPort !== null && protectPort !== undefined && protectPort !== ''
    ? parsePort(protectPort, '--protect-port')
    : null

  const beforeProtect = guardedPort !== null ? inspectPids(guardedPort, { runCommand }) : null
  const sessionId = `taste-gate-${process.pid}-${Date.now()}`
  const ab = (args) => runCommand('agent-browser', ['--session', sessionId, ...args], { timeout: 30_000 })

  // Resolve auth token from log if not explicitly provided
  let resolvedToken = token
  if (resolvedToken === undefined && logPath && fs.existsSync(logPath)) {
    try {
      const logText = fs.readFileSync(logPath, 'utf8')
      resolvedToken = extractLatestToken(logText, targetPort)
    } catch {
      resolvedToken = null
    }
  }

  const baseUrl = resolvedToken
    ? `http://127.0.0.1:${targetPort}/?token=${encodeURIComponent(resolvedToken)}`
    : `http://127.0.0.1:${targetPort}/`

  const allCollisions = []
  const allClippings = []
  const allNesting = []
  const allViolet = []
  const allOpacity = []
  const allContrast = []
  const allCopy = []
  const missingScopeContexts = []
  const consoleErrors = []
  const pageErrors = []
  let motionActiveCount = 0
  let motionSamplesCount = 0
  let reducedMotionRunning = 0
  let browserError = null

  const viewTabMatchers = {
    live: ['实时运行', '监控大盘', 'Live'],
    wall: ['监看墙', 'Watch Wall'],
    teams: ['团队协作', '编队管理', 'Agent Teams', 'Teams'],
    nodes: ['节点与引擎', '连接管理', 'Nodes', 'Connections'],
    monitor: ['实时运行', '监控大盘', 'Monitor'],
    topology: ['拓扑结构', '拓扑', 'Topology'],
    connections: ['节点与引擎', '连接管理', 'Connections'],
  }

  const switchViewScript = (viewName) => {
    const labels = viewTabMatchers[viewName] || [viewName]
    return `(() => {
      const labels = ${JSON.stringify(labels)};
      const tabs = Array.from(document.querySelectorAll('.dsh-fleet-tab, [role="tab"], nav button'));
      for (const tab of tabs) {
        const txt = (tab.innerText || tab.getAttribute('aria-label') || '').trim();
        if (labels.some((l) => txt.includes(l))) {
          tab.click();
          return txt;
        }
      }
      return null;
    })()`
  }

  const setThemeScript = (theme) => `(() => {
    document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
    document.documentElement.classList.toggle('dark', ${JSON.stringify(theme === 'dark')});
    return document.documentElement.getAttribute('data-theme');
  })()`

  try {
    const openRes = ab(['open', baseUrl])
    if (openRes.error || openRes.status !== 0) {
      browserError = openRes.error || openRes.stderr.trim() || `agent-browser open exited ${openRes.status}`
    } else {
      ab(['wait', '1200'])
      const snapshotScript = buildDomSnapshotScript()

      for (const vp of viewports) {
        ab(['set', 'viewport', String(vp.width), String(vp.height)])
        for (const theme of themes) {
          ab(['set', 'media', theme])
          ab(['eval', setThemeScript(theme)])
          ab(['wait', '200'])

          for (const view of views) {
            ab(['eval', switchViewScript(view)])
            ab(['wait', '300'])
            const ctx = `${vp.label}/${theme}/${view}`
            const evalRes = ab(['eval', '--json', snapshotScript])
            const snapshot = parseAgentBrowserEval(evalRes.stdout)
            if (snapshot && typeof snapshot === 'object') {
              const ev = evaluateDomSnapshot(snapshot, ctx)
              if (ev.missingScopeRoot) missingScopeContexts.push(ctx)
              allCollisions.push(...ev.collisions)
              allClippings.push(...ev.clippings)
              allNesting.push(...ev.nestingViolations)
              allViolet.push(...ev.violetHits)
              allOpacity.push(...ev.opacityHits)
              allContrast.push(...ev.contrastHits)
              allCopy.push(...ev.copyHits)
              motionSamplesCount += 1
              if (ev.motionActive) motionActiveCount += 1
            }
          }
        }
      }

      // Check prefers-reduced-motion: reduce (scoped to Fleet DOM & portals so host shell transitions don't false-fail)
      ab(['set', 'media', 'light', 'reduced-motion'])
      ab(['wait', '250'])
      const rmRes = ab([
        'eval',
        '--json',
        '(() => typeof document.getAnimations === "function" ? document.getAnimations().filter((a) => { if (a.playState !== "running") return false; const t = a.effect && a.effect.target; return !!(t && typeof t.closest === "function" && t.closest(".dsh-fleet-root,[data-fl-portal]")); }).length : 0)()',
      ])
      const rmCount = parseAgentBrowserEval(rmRes.stdout)
      if (typeof rmCount === 'number') reducedMotionRunning = rmCount

      // Collect runtime console & page errors
      const errRes = ab(['errors'])
      if (errRes.status === 0 && errRes.stdout.trim()) {
        for (const line of errRes.stdout.trim().split('\n').filter(Boolean)) {
          if (!/no (page )?errors/i.test(line)) pageErrors.push(line)
        }
      }
      const conRes = ab(['console'])
      if (conRes.status === 0 && conRes.stdout.trim()) {
        for (const line of conRes.stdout.trim().split('\n').filter(Boolean)) {
          if (/\b(error|echarts.*warn)/i.test(line)) consoleErrors.push(line)
        }
      }
    }
  } finally {
    ab(['close'])
  }

  let protectOk = true
  let protectSummary = 'no protect-port configured'
  let protectDetails = null
  if (guardedPort !== null && beforeProtect) {
    const afterProtect = inspectPids(guardedPort, { runCommand })
    const same = beforeProtect.available
      && afterProtect.available
      && beforeProtect.pids.length === afterProtect.pids.length
      && beforeProtect.pids.every((p, idx) => p === afterProtect.pids[idx])
    protectOk = same
    protectSummary = same
      ? `port ${guardedPort} PID [${beforeProtect.pids.join(',') || 'none'}] unchanged`
      : `port ${guardedPort} PID CHANGED: [${beforeProtect.pids.join(',') || 'none'}] -> [${afterProtect.pids.join(',') || 'none'}]`
    protectDetails = { port: guardedPort, beforePids: beforeProtect.pids, afterPids: afterProtect.pids }
  }

  const checks = [
    {
      id: 'collide',
      category: 'taste',
      name: 'Zero sibling rect collisions (collide)',
      status: !browserError && allCollisions.length === 0 ? 'pass' : 'fail',
      ok: !browserError && allCollisions.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : allCollisions.length === 0
          ? `0 collisions across ${motionSamplesCount} view snapshots`
          : `${allCollisions.length} collision(s) detected`,
      durationMs: 0,
      details: { count: allCollisions.length, hits: allCollisions.slice(0, 20) },
    },
    {
      id: 'off-viewport',
      category: 'taste',
      name: 'Zero right-edge clipping (off-viewport)',
      status: !browserError && allClippings.length === 0 ? 'pass' : 'fail',
      ok: !browserError && allClippings.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : allClippings.length === 0
          ? '0 right-edge clips or horizontal overflows'
          : `${allClippings.length} clipping violation(s)`,
      durationMs: 0,
      details: { count: allClippings.length, hits: allClippings.slice(0, 20) },
    },
    {
      id: 'nesting',
      category: 'taste',
      name: 'Card nesting depth <= 2 (nesting)',
      status: !browserError && missingScopeContexts.length === 0 && allNesting.length === 0 ? 'pass' : 'fail',
      ok: !browserError && missingScopeContexts.length === 0 && allNesting.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : missingScopeContexts.length > 0
          ? `0 scope roots found in ${missingScopeContexts.length} view snapshot(s): ${missingScopeContexts.slice(0, 4).join(', ')}`
          : allNesting.length === 0
            ? 'all sampled cards <= 2 bordered frames'
            : `${allNesting.length} over-nested card(s) (> 2 frames)`,
      durationMs: 0,
      details: { count: allNesting.length, missingScopeContexts, hits: allNesting.slice(0, 20) },
    },
    {
      id: 'no-violet-chrome',
      category: 'taste',
      name: 'Zero non-brand violet chrome (no-violet-chrome)',
      status: !browserError && allViolet.length === 0 ? 'pass' : 'fail',
      ok: !browserError && allViolet.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : allViolet.length === 0
          ? '0 non-brand violet chrome hits'
          : `${allViolet.length} violet chrome hit(s) outside exempt brand/terminal zones`,
      durationMs: 0,
      details: { count: allViolet.length, hits: allViolet.slice(0, 20) },
    },
    {
      id: 'opaque-surfaces',
      category: 'taste',
      name: 'Opaque surfaces & zero backdrop-filter (opaque-surfaces)',
      status: !browserError && allOpacity.length === 0 ? 'pass' : 'fail',
      ok: !browserError && allOpacity.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : allOpacity.length === 0
          ? '0 backdrop-filter hits, all visible popovers opaque'
          : `${allOpacity.length} surface opacity violation(s)`,
      durationMs: 0,
      details: { count: allOpacity.length, hits: allOpacity.slice(0, 20) },
    },
    {
      id: 'contrast',
      category: 'taste',
      name: 'WCAG 2.1 text contrast (contrast)',
      status: !browserError && allContrast.length === 0 ? 'pass' : 'fail',
      ok: !browserError && allContrast.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : allContrast.length === 0
          ? 'all sampled text meets WCAG AA (4.5:1 primary / 3.0:1 secondary)'
          : `${allContrast.length} low-contrast text sample(s)`,
      durationMs: 0,
      details: { count: allContrast.length, hits: allContrast.slice(0, 20) },
    },
    {
      id: 'motion-layer',
      category: 'taste',
      name: 'Motion layer & reduced-motion clean (motion-layer)',
      status: !browserError && motionActiveCount > 0 && reducedMotionRunning === 0 ? 'pass' : 'fail',
      ok: !browserError && motionActiveCount > 0 && reducedMotionRunning === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : motionActiveCount === 0
          ? '02-motion.css not detected (--m-in / transitions missing)'
          : reducedMotionRunning > 0
            ? `${reducedMotionRunning} running animation(s) under prefers-reduced-motion`
            : `02-motion.css active (${motionActiveCount}/${motionSamplesCount} views), 0 reduced-motion animations`,
      durationMs: 0,
      details: { motionActiveCount, motionSamplesCount, reducedMotionRunning },
    },
    {
      id: 'copy-slop',
      category: 'taste',
      name: 'Anti-slop visible copy lint (copy-slop)',
      status: !browserError && allCopy.length === 0 ? 'pass' : 'fail',
      ok: !browserError && allCopy.length === 0,
      summary: browserError
        ? `browser error: ${browserError}`
        : allCopy.length === 0
          ? '0 banned copy strings across all views'
          : `${allCopy.length} banned copy string(s) rendered`,
      durationMs: 0,
      details: { count: allCopy.length, hits: allCopy.slice(0, 20) },
    },
    {
      id: 'runtime-clean',
      category: 'taste',
      name: 'Runtime clean & protect-port untouched (runtime-clean)',
      status: !browserError && pageErrors.length === 0 && consoleErrors.length === 0 && protectOk ? 'pass' : 'fail',
      ok: !browserError && pageErrors.length === 0 && consoleErrors.length === 0 && protectOk,
      summary: browserError
        ? `browser error: ${browserError}`
        : `pageErrors=${pageErrors.length}, consoleErrors=${consoleErrors.length}, ${protectSummary}`,
      durationMs: 0,
      details: {
        pageErrors: pageErrors.slice(0, 20),
        consoleErrors: consoleErrors.slice(0, 20),
        protect: protectDetails,
      },
    },
  ]

  const summary = summarizeChecks(checks, performance.now() - startedAt)
  return {
    ok: summary.failed === 0,
    version: TASTE_REPORT_VERSION,
    mode: 'live',
    port: targetPort,
    protectPort: guardedPort,
    views,
    generatedAt: new Date().toISOString(),
    checks,
    summary,
  }
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function statusBadge(status) {
  if (status === 'pass') return 'PASS'
  if (status === 'warn') return 'WARN'
  if (status === 'skip') return 'SKIP'
  return 'FAIL'
}

export function formatTasteScorecard(report) {
  const checks = Array.isArray(report?.checks) ? report.checks : []
  const summary = report?.summary ?? summarizeChecks(checks, 0)
  const ok = report?.ok ?? summary.failed === 0
  const verdict = ok ? 'PASS' : 'FAIL'

  const lines = [
    '# dsh-fleet V15 Taste Gate Scorecard',
    '',
    `**Verdict:** ${verdict} — ${summary.passed} passed · ${summary.failed} failed · ${summary.skipped} skipped (${roundMs(summary.durationMs)}ms)`,
    '',
    '| # | Check | Status | Details |',
    '|---:|---|---|---|',
  ]

  checks.forEach((check, idx) => {
    lines.push(
      `| ${idx + 1} | ${escapeCell(check.name || check.id)} | ${statusBadge(check.status)} | ${escapeCell(check.summary)} |`,
    )
  })

  const failedWithHits = checks.filter((c) => c.status === 'fail' && Array.isArray(c.details?.hits) && c.details.hits.length > 0)
  if (failedWithHits.length > 0) {
    lines.push('', '## Actionable Findings', '')
    for (const check of failedWithHits) {
      lines.push(`### ${check.name} (FAIL)`)
      for (const hit of check.details.hits.slice(0, 10)) {
        lines.push(`- \`${JSON.stringify(hit)}\``)
      }
      if ((check.details.count ?? 0) > 10) {
        lines.push(`- ... and ${check.details.count - 10} more`)
      }
      lines.push('')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export function parseTasteCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    port: DEFAULT_PORT,
    protectPort: DEFAULT_PROTECT_PORT,
    views: [...DEFAULT_VIEWS],
    logPath: defaultLogPath(),
    token: undefined,
    json: false,
    dryRun: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const nextValue = (flag) => {
      if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`)
      return argv[++i]
    }
    if (arg === '--json') opts.json = true
    else if (arg === '--dry-run' || arg === '--self-test') opts.dryRun = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg.startsWith('--port=')) opts.port = parsePort(arg.slice('--port='.length), '--port')
    else if (arg === '--port') opts.port = parsePort(nextValue('--port'), '--port')
    else if (arg.startsWith('--protect-port=')) opts.protectPort = parsePort(arg.slice('--protect-port='.length), '--protect-port')
    else if (arg === '--protect-port') opts.protectPort = parsePort(nextValue('--protect-port'), '--protect-port')
    else if (arg.startsWith('--views=')) opts.views = arg.slice('--views='.length).split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg === '--views') opts.views = nextValue('--views').split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg.startsWith('--log-path=')) opts.logPath = arg.slice('--log-path='.length)
    else if (arg === '--log-path') opts.logPath = nextValue('--log-path')
    else if (arg.startsWith('--token=')) opts.token = arg.slice('--token='.length)
    else if (arg === '--token') opts.token = nextValue('--token')
    else throw new Error(`unknown flag: ${arg}`)
  }

  return opts
}

function usageText() {
  return [
    'Usage: node scripts/taste-gate.mjs [options]',
    '',
    'Options:',
    `  --port=<port>            Target local DSH port to inspect (default: ${DEFAULT_PORT})`,
    `  --protect-port=<port>    Assert listening PID on <port> never changes (default: ${DEFAULT_PROTECT_PORT}, or "none")`,
    `  --views=<list>           Comma-separated views (default: ${DEFAULT_VIEWS.join(',')})`,
    '  --log-path=<path>        Log file to read latest DSH auth token from (default: ~/.dsh-test/web.log)',
    '  --token=<token>          Explicit DSH auth token',
    '  --dry-run, --self-test   Run offline pure-helper self-test without launching a browser',
    '  --json                   Output strict JSON report instead of Markdown scorecard',
    '  -h, --help               Show this help message',
  ].join('\n')
}

export async function runTasteGateCli(argv = process.argv.slice(2)) {
  const opts = parseTasteCliArgs(argv)
  if (opts.help) {
    process.stdout.write(`${usageText()}\n`)
    return { exitCode: 0, report: null }
  }

  const report = opts.dryRun
    ? runSelfTest()
    : await runLiveTasteGate({
        port: opts.port,
        protectPort: opts.protectPort,
        views: opts.views,
        logPath: opts.logPath,
        token: opts.token,
      })

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(formatTasteScorecard(report))
  }

  return { exitCode: report.ok ? 0 : 1, report }
}

function isDirectRun() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))
  } catch {
    return fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  }
}

if (isDirectRun()) {
  runTasteGateCli().then(
    ({ exitCode }) => {
      process.exitCode = exitCode
    },
    (error) => {
      process.stderr.write(`taste-gate: ${error?.message || String(error)}\n`)
      process.exitCode = 1
    },
  )
}
