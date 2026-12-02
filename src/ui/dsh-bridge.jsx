import React, { createElement } from 'react'

let primitiveCache
let cachedBoundaryClass = null

function getBridgeErrorBoundary() {
  if (cachedBoundaryClass) return cachedBoundaryClass
  const Base = React?.Component
  if (typeof Base !== 'function' || !Base.prototype) return null
  class BridgeErrorBoundary extends Base {
    constructor(props) {
      super(props)
      this.state = { failed: false }
    }

    static getDerivedStateFromError() {
      return { failed: true }
    }

    render() {
      if (this.state.failed) return fallbackFor(this.props, this.props.children)
      return this.props.children
    }
  }
  cachedBoundaryClass = BridgeErrorBoundary
  return cachedBoundaryClass
}

function wrapWithBoundary(fallback, node) {
  const Boundary = getBridgeErrorBoundary()
  if (!Boundary) return node
  return createElement(
    Boundary,
    { fallback: typeof fallback === 'function' ? fallback : fallback ?? null },
    node,
  )
}

export function getDshPrimitives() {
  if (primitiveCache !== undefined) return primitiveCache
  try {
    primitiveCache = require('@deepseek-ai/dsh-client-ui-primitives')
  } catch {
    primitiveCache = null
  }
  return primitiveCache
}

export function hasDshPrimitive(name) {
  return typeof getDshPrimitive(name) === 'function'
}

export function getDshPrimitive(name) {
  return getDshPrimitives()?.[name] || null
}

function fallbackFor(props, children = null) {
  if (typeof props?.fallback === 'function') return props.fallback(props)
  if (props?.fallback != null) return props.fallback
  return children
}

function SafePrimitive({ name, fallback, children, ...props }) {
  const Primitive = getDshPrimitive(name)
  if (!Primitive) return typeof fallback === 'function' ? fallback(props) : fallback ?? children ?? null
  return wrapWithBoundary(fallback, createElement(Primitive, props, children))
}

export function DshMarkdown({ fallback, children, ...props }) {
  const MarkdownText = getDshPrimitive('MarkdownText')
  const Provider = getDshPrimitive('MarkdownDelegateProvider')
  if (!MarkdownText) return typeof fallback === 'function' ? fallback(props) : fallback ?? children ?? null
  const text = props.text ?? children
  const markdown = createElement(MarkdownText, { ...props, text })
  const content = Provider
    ? createElement(Provider, {
      openExternalLink: props.openExternalLink,
      openFile: props.openFile,
      fileImages: props.fileImages,
      getTriggerProps: props.getTriggerProps,
      renderCode: props.renderCode,
    }, markdown)
    : markdown
  return wrapWithBoundary(fallback, content)
}

export function DshCodeBlock(props) { return createElement(SafePrimitive, { ...props, name: 'CodeBlock' }) }
export function DshDiffBlock(props) { return createElement(SafePrimitive, { ...props, name: 'DiffBlock' }) }
export function DshJsonTree(props) { return createElement(SafePrimitive, { ...props, name: 'JsonTree' }) }
export function DshImageLightbox(props) { return createElement(SafePrimitive, { ...props, name: 'ImageLightbox' }) }
export function DshDraggableImage(props) { return createElement(SafePrimitive, { ...props, name: 'DraggableImage' }) }
export function DshZoomControls(props) { return createElement(SafePrimitive, { ...props, name: 'ZoomControls' }) }
export function DshReferenceChip(props) { return createElement(SafePrimitive, { ...props, name: 'ReferenceChip' }) }
export function DshMenu(props) { return createElement(SafePrimitive, { ...props, name: 'Menu' }) }
export function DshMenuSurface(props) { return createElement(SafePrimitive, { ...props, name: 'MenuSurface' }) }
export function DshSegmentedControl(props) { return createElement(SafePrimitive, { ...props, name: 'SegmentedControl' }) }
export function DshTooltip(props) { return createElement(SafePrimitive, { ...props, name: 'Tooltip' }) }
export function DshSwitch(props) { return createElement(SafePrimitive, { ...props, name: 'Switch' }) }
export function DshRiskConfirmation(props) { return createElement(SafePrimitive, { ...props, name: 'RiskConfirmation' }) }
export function DshFileTypeIcon(props) { return createElement(SafePrimitive, { ...props, name: 'FileTypeIcon' }) }
export function DshTag(props) { return createElement(SafePrimitive, { ...props, name: 'Tag' }) }
export function DshButton(props) { return createElement(SafePrimitive, { ...props, name: 'Button' }) }
export function DshHoverCard(props) { return createElement(SafePrimitive, { ...props, name: 'HoverCard' }) }

export function useDshCodeHighlighter(filePath) {
  const useCodeHighlighter = getDshPrimitive('useCodeHighlighter')
  if (typeof useCodeHighlighter !== 'function') return null
  const languageForPath = getDshPrimitive('languageForPath')
  let lang
  try {
    lang = typeof languageForPath === 'function' && filePath
      ? languageForPath(String(filePath))
      : undefined
  } catch {
    lang = undefined
  }
  try {
    return useCodeHighlighter(lang) ?? null
  } catch {
    return null
  }
}

export function rankByNameSafe(items, query) {
  const rankByName = getDshPrimitive('rankByName')
  if (typeof rankByName === 'function') {
    try { return rankByName(items, query) } catch { /* use the local ranker */ }
  }
  const needle = String(query ?? '').trim().toLocaleLowerCase()
  if (!needle) return Array.isArray(items) ? items : []
  return (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const name = String(item?.name ?? item?.label ?? item?.title ?? item ?? '')
      const haystack = name.toLocaleLowerCase()
      const exact = haystack === needle ? 0 : haystack.startsWith(needle) ? 1 : haystack.includes(needle) ? 2 : 3
      return { item, index, score: exact, name: haystack }
    })
    .filter((entry) => entry.score < 3)
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name) || a.index - b.index)
    .map((entry) => entry.item)
}
