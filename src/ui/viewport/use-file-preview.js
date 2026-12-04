/**
 * useFilePreview — "click a file in an agent's transcript / diff / asset list and see it" for every Agent viewport.
 * Resolves the link against the pane (host-side confinement), then opens a tabbed FilePreviewWorkbench overlay; when the
 * transport cannot resolve files, it falls back to focusing that file in the Diff tab (`onFallbackToDiff`).
 */
import { useCallback, useMemo, useState } from 'react'
import { collectSessionAssets, decideOpenStrategy } from '../../fleet/file-link-helpers.js'

const MAX_TABS = 8

export function useFilePreview({ pane, transport, frames = [], screenText = '', onFallbackToDiff } = {}) {
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewMode, setPreviewMode] = useState('preview')
  const [previewTabs, setPreviewTabs] = useState([])
  const [activePreviewId, setActivePreviewId] = useState(null)

  const sessionAssets = useMemo(
    () => collectSessionAssets({ frames: Array.isArray(frames) ? frames : [], screenText: screenText ?? '' }),
    [frames, screenText],
  )

  const openFile = useCallback(async (req) => {
    if (!pane) return
    const rawTarget = typeof req === 'string' ? req : (req?.target || req?.file || '')
    if (!rawTarget) return
    const trigger = typeof req === 'object' && req ? req : { target: rawTarget, source: 'chat-link' }
    if (typeof transport?.resolveFile !== 'function' || typeof transport?.getFilePreview !== 'function') {
      onFallbackToDiff?.(rawTarget)
      return
    }
    const tempId = `compact:${rawTarget}`
    const title = rawTarget.split('/').pop() || rawTarget
    setPreviewOpen(true)
    setPreviewMode('preview')
    setActivePreviewId(tempId)
    setPreviewTabs((prev) => {
      if (prev.find((t) => t.id === tempId || t.rawTarget === rawTarget)) return prev
      return [...prev.slice(-(MAX_TABS - 1)), { id: tempId, rawTarget, title, loading: true, error: null, viewMode: 'source', highlightLines: null }]
    })
    const res = await transport.resolveFile(pane.id, rawTarget, { hints: sessionAssets.slice(0, 20).map((a) => a.path) })
    if (!res?.ok || !res.resolved) {
      setPreviewTabs((prev) => prev.map((t) => (t.id === tempId ? { ...t, loading: false, error: res?.message || '无法解析文件' } : t)))
      return
    }
    const resolved = res.resolved
    const strategy = decideOpenStrategy(resolved, trigger)
    const prevRes = await transport.getFilePreview(pane.id, resolved.path, { rev: resolved.gitFallback || null })
    const tabId = resolved.path
    setActivePreviewId(tabId)
    setPreviewTabs((prev) => {
      const filtered = prev.filter((t) => t.id !== tempId && t.id !== tabId)
      return [...filtered.slice(-(MAX_TABS - 1)), {
        id: tabId,
        rawTarget,
        title: resolved.name || title,
        loading: false,
        error: prevRes?.ok ? null : (prevRes?.message || '无法读取文件'),
        resolved,
        alternatives: res.alternatives || [],
        meta: prevRes?.meta || resolved,
        content: prevRes?.content ?? '',
        entries: prevRes?.entries ?? [],
        hexPreview: prevRes?.hexPreview ?? '',
        viewMode: strategy.viewMode,
        highlightLines: strategy.highlightLines,
      }]
    })
  }, [pane, transport, sessionAssets, onFallbackToDiff])

  const closeTab = useCallback((id) => {
    setPreviewTabs((prev) => {
      const next = prev.filter((t) => t.id !== id)
      if (next.length === 0) setPreviewOpen(false)
      else setActivePreviewId((current) => (current === id ? next[next.length - 1].id : current))
      return next
    })
  }, [])

  const switchViewMode = useCallback((id, nextMode) => {
    setPreviewTabs((prev) => prev.map((t) => (t.id === id ? { ...t, viewMode: nextMode } : t)))
  }, [])

  const refreshTab = useCallback((id) => {
    const tab = previewTabs.find((t) => t.id === id)
    if (tab) void openFile({ target: tab.meta?.path || tab.rawTarget, source: 'refresh' })
  }, [previewTabs, openFile])

  return {
    sessionAssets,
    openFile,
    previewOpen,
    setPreviewOpen,
    previewMode,
    setPreviewMode,
    previewTabs,
    activePreviewId,
    setActivePreviewId,
    closeTab,
    switchViewMode,
    refreshTab,
  }
}
