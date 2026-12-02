/**
 * Unified Right-Side Split Preview & Assets Workbench (dsh-fleet V8):
 *  - Houses 3 seamless modes inside the resizable right column:
 *      1. `preview`: Multi-file Tabbed Previewer (Code / Markdown / Image / SVG / HTML Sandbox /
 *         JSON / CSV / PDF / Audio / Video / Directory / Binary / Diff quick jump),
 *         disambiguation dropdown (`另有 N 个同名 ▾`), mode switcher pill, line-range quote
 *         back to SmartComposer (`@file:L10-L25`), and "在 DSH 原生打开".
 *      2. `assets`: Session Assets (auto-aggregated from transcript/screen/git) + Lazy Workspace File Tree.
 *      3. `inspector`: Existing `<Inspector />` session telemetry & identity panel.
 *  - Also renders cleanly as a narrow/overlay drawer or `compact` right-pane slide-over sheet.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BinaryFallbackPreview,
  CodePreview,
  DirectoryPreview,
  formatBytesCompact,
  HtmlSandboxPreview,
  ImageCanvasPreview,
  MarkdownPreview,
  MediaDocPreview,
  StructuredDataPreview,
} from './asset-renderers.jsx'
import {
  FileTypeIcon,
  IconAlert,
  IconAt,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconDiff,
  IconExpand,
  IconExternal,
  IconEye,
  IconFile,
  IconFolder,
  IconInfoCircle,
  IconLayers,
  IconMessage,
  IconRefresh,
  IconServer,
} from './icons.jsx'
import { dotClassFor, engineMetaFor, formatTokensCompact, machineKeyOf, statusLabelFor } from './pane-helpers.js'

const CATEGORY_LABELS = {
  modified: '已变更',
  media: '视觉与原型',
  artifact: '文档与产物',
  read: '最近读取',
}

const ASSET_FILTER_PILLS = [
  { id: 'all', label: '全部' },
  { id: 'modified', label: '已变更' },
  { id: 'artifact', label: '产物' },
  { id: 'media', label: '媒体' },
]

function gitToneOf(status) {
  const s = String(status || '').trim().toUpperCase()
  if (s.includes('A')) return 'A'
  if (s.includes('D')) return 'D'
  if (s.includes('?')) return 'U'
  return 'M'
}

/* ------------------------------------------------------------------- Lazy Workspace Tree Node */

function WorkspaceTreeNode({ entry, depth, paneId, transport, onOpenFile, onQuoteToComposer, filterNeedle }) {
  const [expanded, setExpanded] = useState(false)
  const [children, setChildren] = useState(null)
  const [loading, setLoading] = useState(false)

  const handleClick = async () => {
    if (!entry.isDir) {
      onOpenFile?.({ target: entry.path || entry.relPath, source: 'file-tree' })
      return
    }
    const next = !expanded
    setExpanded(next)
    if (next && children === null && typeof transport?.getFileTree === 'function') {
      setLoading(true)
      try {
        const res = await transport.getFileTree(paneId, { dir: entry.relPath })
        setChildren(res?.ok && Array.isArray(res.entries) ? res.entries : [])
      } catch {
        setChildren([])
      } finally {
        setLoading(false)
      }
    }
  }

  return (
    <div className="dsh-fleet-wt-node">
      <div className="dsh-fleet-wt-row-wrap">
        <button
          type="button"
          className="dsh-fleet-wt-row"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => void handleClick()}
          title={entry.relPath}
        >
          <span className="dsh-fleet-wt-chev">
            {entry.isDir ? (expanded ? <IconChevronDown size={10} /> : <IconChevronRight size={10} />) : null}
          </span>
          {entry.isDir ? <IconFolder size={13} /> : <FileTypeIcon path={entry.name} size={13} />}
          <span className="dsh-fleet-wt-name">{entry.name}</span>
          {entry.gitStatus && (
            <span className={`dsh-fleet-wt-git dsh-fleet-wt-git--${gitToneOf(entry.gitStatus)} dsh-fleet-num`}>{entry.gitStatus}</span>
          )}
        </button>
        {!entry.isDir && typeof onQuoteToComposer === 'function' && (
          <button
            type="button"
            className="dsh-fleet-asset-quote-btn"
            onClick={(e) => {
              e.stopPropagation()
              onQuoteToComposer({ file: entry.relPath || entry.path, startLine: null, endLine: null, code: '' })
            }}
            title={`引用 @${entry.relPath || entry.name} 到输入框`}
            aria-label={`引用 ${entry.name}`}
          >
            <IconAt size={11} />
          </button>
        )}
      </div>
      {entry.isDir && expanded && (
        <div className="dsh-fleet-wt-children">
          {loading ? (
            <div className="dsh-fleet-wt-empty" style={{ paddingLeft: 24 + depth * 14 }}>加载中…</div>
          ) : Array.isArray(children) && children.length > 0 ? (
            children
              .filter((c) => !filterNeedle || c.isDir || c.name.toLowerCase().includes(filterNeedle) || c.relPath.toLowerCase().includes(filterNeedle))
              .map((child) => (
                <WorkspaceTreeNode
                  key={child.path || child.relPath}
                  entry={child}
                  depth={depth + 1}
                  paneId={paneId}
                  transport={transport}
                  onOpenFile={onOpenFile}
                  onQuoteToComposer={onQuoteToComposer}
                  filterNeedle={filterNeedle}
                />
              ))
          ) : (
            <div className="dsh-fleet-wt-empty" style={{ paddingLeft: 24 + depth * 14 }}>（空目录）</div>
          )}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------- Assets & Workspace Files Panel */

function AssetsAndFilesPanel({ pane, sessionAssets = [], transport, onOpenFile, onQuoteToComposer = null }) {
  const [filter, setFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [rootEntries, setRootEntries] = useState(null)
  const [treeLoading, setTreeLoading] = useState(false)
  const [treeError, setTreeError] = useState(null)
  const [treeTick, setTreeTick] = useState(0)

  const paneId = pane?.id || ''
  const onlyModified = categoryFilter === 'modified'

  useEffect(() => {
    if (!paneId || typeof transport?.getFileTree !== 'function') {
      setRootEntries([])
      return undefined
    }
    let cancelled = false
    setTreeLoading(true)
    setTreeError(null)
    transport.getFileTree(paneId, { dir: '' })
      .then((res) => {
        if (cancelled) return
        if (res?.ok) {
          setRootEntries(Array.isArray(res.entries) ? res.entries : [])
        } else {
          setRootEntries([])
          setTreeError(res?.message || '无法加载工作区目录')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRootEntries([])
          setTreeError('目录树加载失败')
        }
      })
      .finally(() => {
        if (!cancelled) setTreeLoading(false)
      })
    return () => { cancelled = true }
  }, [paneId, transport, treeTick])

  const needle = filter.trim().toLowerCase()
  const filteredAssets = useMemo(() => {
    return (sessionAssets || []).filter((a) => {
      if (categoryFilter === 'modified' && a.category !== 'modified' && !a.gitStatus) return false
      if (categoryFilter === 'artifact' && a.category !== 'artifact') return false
      if (categoryFilter === 'media' && a.category !== 'media') return false
      if (!needle) return true
      return a.path.toLowerCase().includes(needle) || a.name.toLowerCase().includes(needle)
    })
  }, [sessionAssets, categoryFilter, needle])

  const groupedAssets = useMemo(() => {
    const groups = { modified: [], media: [], artifact: [], read: [] }
    for (const a of filteredAssets) {
      const k = groups[a.category] ? a.category : 'read'
      groups[k].push(a)
    }
    return groups
  }, [filteredAssets])

  const visibleRootEntries = useMemo(() => {
    return (rootEntries || []).filter((ent) => {
      if (onlyModified && !ent.gitStatus && !ent.isDir) return false
      if (!needle) return true
      return ent.isDir || ent.name.toLowerCase().includes(needle) || ent.relPath.toLowerCase().includes(needle)
    })
  }, [rootEntries, onlyModified, needle])

  return (
    <div className="dsh-fleet-assets-panel">
      <div className="dsh-fleet-preview-subbar">
        <input
          type="search"
          className="dsh-fleet-preview-find"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="过滤会话资产或工作区文件…"
          aria-label="过滤资产与文件"
        />
        <button
          type="button"
          className="dsh-fleet-ghost-btn"
          onClick={() => setTreeTick((n) => n + 1)}
          title="刷新工作区文件树"
          aria-label="刷新工作区文件树"
        >
          <IconRefresh size={11} />
        </button>
      </div>

      <div className="dsh-fleet-assets-pills" role="group" aria-label="资产类别筛选">
        {ASSET_FILTER_PILLS.map((pill) => (
          <button
            key={pill.id}
            type="button"
            className={`dsh-fleet-assets-pill${categoryFilter === pill.id ? ' dsh-fleet-assets-pill--active' : ''}`}
            onClick={() => setCategoryFilter(pill.id)}
          >
            {pill.label}
          </button>
        ))}
      </div>

      <div className="dsh-fleet-assets-scroll">
        {/* Section 1: Session Assets */}
        <section className="dsh-fleet-assets-section">
          <div className="dsh-fleet-section-title">
            本会话资产 ({filteredAssets.length})
          </div>
          {filteredAssets.length === 0 ? (
            <div className="dsh-fleet-wt-empty">暂无匹配资产，点击对话或终端里的路径会自动收录</div>
          ) : (
            Object.entries(groupedAssets).map(([cat, list]) => {
              if (list.length === 0) return null
              return (
                <div key={cat} className="dsh-fleet-assets-group">
                  <div className="dsh-fleet-assets-group-label">{CATEGORY_LABELS[cat] || cat} ({list.length})</div>
                  {list.map((item) => (
                    <div key={item.path} className="dsh-fleet-asset-row-wrap">
                      <button
                        type="button"
                        className="dsh-fleet-asset-row"
                        onClick={() => onOpenFile?.({
                          target: item.path,
                          line: item.line,
                          source: 'asset-list',
                        })}
                        title={item.path}
                      >
                        <FileTypeIcon path={item.path} size={13} />
                        <span className="dsh-fleet-asset-row-main">
                          <span className="dsh-fleet-asset-row-name">{item.name}</span>
                          <span className="dsh-fleet-asset-row-path">{item.path}</span>
                        </span>
                        <span className="dsh-fleet-asset-row-meta dsh-fleet-num">
                          {item.gitStatus && (
                            <span className={`dsh-fleet-wt-git dsh-fleet-wt-git--${gitToneOf(item.gitStatus)}`}>
                              {item.gitStatus}
                            </span>
                          )}
                          {typeof item.added === 'number' && typeof item.deleted === 'number' && (item.added > 0 || item.deleted > 0) && (
                            <span className="dsh-fleet-work-diffstat">
                              <span className="dsh-fleet-work-diffstat-add">+{item.added}</span>
                              <span className="dsh-fleet-work-diffstat-del">-{item.deleted}</span>
                            </span>
                          )}
                        </span>
                      </button>
                      {typeof onQuoteToComposer === 'function' && (
                        <button
                          type="button"
                          className="dsh-fleet-asset-quote-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            onQuoteToComposer({
                              file: item.path,
                              startLine: item.line ?? null,
                              endLine: null,
                              code: '',
                            })
                          }}
                          title={`引用 @${item.path} 到输入框`}
                          aria-label={`引用 ${item.name}`}
                        >
                          <IconAt size={11} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )
            })
          )}
        </section>

        {/* Section 2: Workspace File Tree */}
        <section className="dsh-fleet-assets-section">
          <div className="dsh-fleet-section-title">
            工作区文件树
          </div>
          {treeLoading && !rootEntries ? (
            <div className="dsh-fleet-wt-empty">正在扫描目录…</div>
          ) : treeError ? (
            <div className="dsh-fleet-wt-empty">{treeError}</div>
          ) : visibleRootEntries.length === 0 ? (
            <div className="dsh-fleet-wt-empty">暂无文件</div>
          ) : (
            <div className="dsh-fleet-wt-tree">
              {visibleRootEntries.map((ent) => (
                <WorkspaceTreeNode
                  key={ent.path || ent.relPath}
                  entry={ent}
                  depth={0}
                  paneId={paneId}
                  transport={transport}
                  onOpenFile={onOpenFile}
                  onQuoteToComposer={onQuoteToComposer}
                  filterNeedle={needle}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- Main FilePreviewWorkbench */

export function FilePreviewWorkbench({
  mode = 'preview', // 'preview' | 'assets' | 'inspector'
  onModeChange,
  pane,
  now,
  metrics = null,
  tabs = [],
  activeTabId = null,
  onSelectTab,
  onCloseTab,
  onRefreshTab,
  onSwitchViewMode,
  onPickAlternative,
  onLoadMoreLines,
  onToggleRevealEnv,
  sessionAssets = [],
  transport = null,
  originBase = '',
  onOpenFile,
  onOpenInDiff = null,
  onOpenDshFile = null,
  onOpenNativeChat = null,
  onQuoteToComposer = null,
  onAct,
  onRenamePane = null,
  expanded = false,
  onToggleExpand = null,
  overlay = false,
  compact = false,
  inspectorNode = null,
  onClose,
}) {
  const [altsOpen, setAltsOpen] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[tabs.length - 1] || null,
    [tabs, activeTabId],
  )

  useEffect(() => {
    setAltsOpen(false)
    setCopiedPath(false)
  }, [activeTab?.id])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.isComposing) return
      const target = event.target
      const panel = target?.closest?.('[data-dsh-fleet-preview-workbench]')
      if (!panel || target.closest('[data-fleet-terminal]')) return
      if (target?.value) {
        target.value = ''
        target.dispatchEvent?.(new Event('input', { bubbles: true }))
        event.preventDefault()
        return
      }
      onClose?.()
    }
    globalThis.document?.addEventListener('keydown', onKeyDown)
    return () => globalThis.document?.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const resolveRawUrl = useCallback((filePath, opts = {}) => {
    if (!pane?.id || !filePath) return ''
    if (typeof transport?.getFileRawUrl === 'function') {
      return transport.getFileRawUrl(pane.id, filePath, opts)
    }
    return ''
  }, [pane?.id, transport, originBase])

  const renderModeOptions = (tab) => {
    const kind = tab?.meta?.kind || tab?.resolved?.kind || 'code'
    const hasDiff = Boolean(tab?.meta?.gitStatus || tab?.resolved?.gitStatus)
    const opts = []
    if (kind === 'markdown') {
      opts.push({ id: 'markdown', label: '渲染' }, { id: 'source', label: '源码' })
    } else if (kind === 'html') {
      opts.push({ id: 'html', label: '实时预览' }, { id: 'source', label: '源码' })
    } else if (kind === 'svg') {
      opts.push({ id: 'image', label: '图形' }, { id: 'source', label: '源码' })
    } else if (kind === 'json' || kind === 'csv' || kind === 'spreadsheet') {
      opts.push({ id: 'structured', label: kind === 'csv' || kind === 'spreadsheet' ? '表格' : '结构树' }, { id: 'source', label: '源码' })
    } else if (kind === 'code') {
      opts.push({ id: 'source', label: '源码' })
    }
    if (hasDiff && typeof onOpenInDiff === 'function') {
      opts.push({ id: 'diff', label: 'Diff' })
    }
    return opts
  }

  const handleCopyPath = async () => {
    const p = activeTab?.meta?.relPath || activeTab?.resolved?.relPath || activeTab?.meta?.path || ''
    if (!p) return
    try {
      await globalThis.navigator?.clipboard?.writeText(p)
      setCopiedPath(true)
      setTimeout(() => setCopiedPath(false), 1400)
    } catch { /* ignore */ }
  }

  const renderActivePreviewBody = () => {
    if (!activeTab) {
      return (
        <div className="dsh-fleet-preview-empty">
          <strong>暂无打开的文件</strong>
          <span>点击左侧对话或终端中的任意文件路径、图片、HTML 或产物即可自动智能预览。</span>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => onModeChange?.('assets')}
          >
            浏览本会话资产与工作区文件
          </button>
        </div>
      )
    }

    if (activeTab.loading && !activeTab.meta) {
      return (
        <div className="dsh-fleet-preview-empty">
          <span>正在解析并加载 {activeTab.title}…</span>
        </div>
      )
    }

    if (activeTab.error) {
      return (
        <div className="dsh-fleet-preview-empty">
          <IconAlert size={18} style={{ color: 'var(--fleet-c-blocked)' }} />
          <strong>无法预览文件</strong>
          <span>{typeof activeTab.error === 'object' ? (activeTab.error.message || activeTab.error.detail || '远端主机不支持文件预览') : activeTab.error}</span>
          {activeTab.rawTarget && typeof onOpenInDiff === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => onOpenInDiff(activeTab.rawTarget)}
            >
              <IconDiff size={12} />
              <span>尝试在变更 Diff 中查找</span>
            </button>
          )}
        </div>
      )
    }

    const meta = activeTab.meta || activeTab.resolved
    const viewMode = activeTab.viewMode || 'source'
    const filePath = meta?.path || meta?.relPath || ''
    const rawUrl = resolveRawUrl(filePath)
    const downloadUrl = resolveRawUrl(filePath, { download: true })

    if (viewMode === 'diff' && typeof onOpenInDiff === 'function') {
      return (
        <div className="dsh-fleet-preview-empty">
          <strong>{meta?.relPath || meta?.name} 有未提交变更</strong>
          <span>可切回「源码」在此并排阅读，或跳转到完整 GitLens Diff 审阅视图。</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
              onClick={() => onOpenInDiff(meta?.relPath || filePath)}
            >
              <IconDiff size={12} />
              <span>在变更 Diff 中审阅</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => onSwitchViewMode?.(activeTab.id, 'source')}
            >
              查看完整源码
            </button>
          </div>
        </div>
      )
    }

    if (viewMode === 'markdown') {
      return (
        <MarkdownPreview
          content={activeTab.content || ''}
          onOpenFile={onOpenFile}
          resolveRawUrl={(p) => resolveRawUrl(p)}
        />
      )
    }
    if (viewMode === 'image') {
      return <ImageCanvasPreview meta={meta} rawUrl={rawUrl} content={activeTab.content || ''} />
    }
    if (viewMode === 'html') {
      return <HtmlSandboxPreview content={activeTab.content || ''} />
    }
    if (viewMode === 'structured') {
      return <StructuredDataPreview meta={meta} content={activeTab.content || ''} sheets={activeTab.sheets || activeTab.preview?.sheets || null} />
    }
    if (viewMode === 'media') {
      return <MediaDocPreview meta={meta} rawUrl={rawUrl} downloadUrl={downloadUrl} />
    }
    if (viewMode === 'directory') {
      return <DirectoryPreview entries={activeTab.entries || []} onOpenFile={onOpenFile} />
    }
    if (viewMode === 'binary') {
      return <BinaryFallbackPreview meta={meta} hexPreview={activeTab.hexPreview || ''} downloadUrl={downloadUrl} />
    }

    return (
      <CodePreview
        meta={meta}
        content={activeTab.content || ''}
        highlightLines={activeTab.highlightLines}
        onQuoteLines={onQuoteToComposer}
        onLoadMore={() => onLoadMoreLines?.(activeTab.id)}
        onToggleReveal={(reveal) => onToggleRevealEnv?.(activeTab.id, reveal)}
        loadingMore={Boolean(activeTab.loadingMore)}
      />
    )
  }

  const rootClass = [
    'dsh-fleet-workbench',
    overlay ? 'dsh-fleet-workbench--overlay' : '',
    expanded ? 'dsh-fleet-workbench--expanded' : '',
    compact ? 'dsh-fleet-workbench--compact' : '',
  ].filter(Boolean).join(' ')

  const modeOptions = activeTab ? renderModeOptions(activeTab) : []
  const meta = activeTab?.meta || activeTab?.resolved || null
  const alternatives = Array.isArray(activeTab?.alternatives) ? activeTab.alternatives : []

  return (
    <aside className={rootClass} aria-label="文件与资产预览面板" data-dsh-fleet-preview-workbench="">
      {/* Top 3-Segment Switcher (single-line icon tabs) */}
      <div className="dsh-fleet-wb-head">
        <div className="dsh-fleet-wb-seg" role="tablist" aria-label="右侧栏模式">
          {!compact && (
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'inspector'}
              className={`dsh-fleet-wb-seg-btn ${mode === 'inspector' ? 'dsh-fleet-wb-seg-btn--active' : ''}`}
              onClick={() => onModeChange?.('inspector')}
            >
              <IconInfoCircle size={12} />
              <span>详情</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'assets'}
            className={`dsh-fleet-wb-seg-btn ${mode === 'assets' ? 'dsh-fleet-wb-seg-btn--active' : ''}`}
            onClick={() => onModeChange?.('assets')}
          >
            <IconLayers size={12} />
            <span>资产</span>
            {sessionAssets.length > 0 && <span className="dsh-fleet-wb-badge dsh-fleet-num">{sessionAssets.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'preview'}
            className={`dsh-fleet-wb-seg-btn ${mode === 'preview' ? 'dsh-fleet-wb-seg-btn--active' : ''}`}
            onClick={() => onModeChange?.('preview')}
          >
            <IconEye size={12} />
            <span>预览</span>
            {tabs.length > 0 && <span className="dsh-fleet-wb-badge dsh-fleet-num">{tabs.length}</span>}
          </button>
        </div>

        <div className="dsh-fleet-wb-head-actions">
          {mode !== 'inspector' && (
            <span className="dsh-fleet-source-badge" aria-label="文件来源">{pane?.machine?.label && pane.machine.label !== 'local' ? `ssh:${pane.machine.label}` : (pane?.isRemote ? `ssh:${pane?.hostKey || 'remote'}` : 'local')}</span>
          )}
          {!compact && typeof onToggleExpand === 'function' && (
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${expanded ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={onToggleExpand}
              title={expanded ? '还原分屏宽度' : '放大预览面板'}
              aria-label={expanded ? '还原分屏宽度' : '放大预览面板'}
            >
              <IconExpand size={12} />
            </button>
          )}
          {typeof onClose === 'function' && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={onClose}
              title="关闭右侧面板 (Esc)"
              aria-label="关闭"
            >
              <IconClose size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Mode 1: Multi-File Preview */}
      {mode === 'preview' && (
        <div className="dsh-fleet-wb-preview-wrap">
          {tabs.length > 0 && (
            <div className="dsh-fleet-wb-tabs" role="tablist" aria-label="已打开的预览文件">
              {tabs.map((tab) => {
                const isActive = tab.id === activeTab?.id
                return (
                  <div
                    key={tab.id}
                    role="tab"
                    aria-selected={isActive}
                    className={`dsh-fleet-wb-tab ${isActive ? 'dsh-fleet-wb-tab--active' : ''}`}
                    onClick={() => onSelectTab?.(tab.id)}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault()
                        onCloseTab?.(tab.id)
                      }
                    }}
                    title={tab.meta?.relPath || tab.resolved?.relPath || tab.title}
                  >
                    <FileTypeIcon path={tab.title} size={12} />
                    <span className="dsh-fleet-wb-tab-name">{tab.title}</span>
                    {tab.highlightLines?.[0] && (
                      <span className="dsh-fleet-wb-tab-line dsh-fleet-num">:{tab.highlightLines[0]}</span>
                    )}
                    <button
                      type="button"
                      className="dsh-fleet-wb-tab-close"
                      onClick={(e) => {
                        e.stopPropagation()
                        onCloseTab?.(tab.id)
                      }}
                      aria-label={`关闭 ${tab.title}`}
                    >
                      <IconClose size={10} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {activeTab && meta && (
            <div className="dsh-fleet-wb-filebar">
              <div className="dsh-fleet-wb-filebar-top">
                <span className="dsh-fleet-wb-breadcrumb" title={meta.path || meta.relPath}>
                  {meta.relPath || meta.name}
                </span>
                {meta.isRemote && (
                  <span className="dsh-fleet-pill dsh-fleet-pill--remote">
                    <IconServer size={10} />
                    <span>{meta.machine || '远程'}</span>
                  </span>
                )}
                {meta.scope === 'artifact' && (
                  <span className="dsh-fleet-pill">Agent 产物</span>
                )}
                {meta.gitFallback === 'HEAD' && (
                  <span className="dsh-fleet-pill">HEAD 历史</span>
                )}
                {meta.gitStatus && (
                  <span className="dsh-fleet-pill dsh-fleet-num">{meta.gitStatus}</span>
                )}
                {alternatives.length > 0 && (
                  <div style={{ position: 'relative' }}>
                    <button
                      type="button"
                      className="dsh-fleet-ghost-btn"
                      onClick={() => setAltsOpen((v) => !v)}
                    >
                      <span>另有 {alternatives.length} 个同名</span>
                      <IconChevronDown size={10} />
                    </button>
                    {altsOpen && (
                      <div className="dsh-fleet-wb-alts-menu">
                        {alternatives.map((alt) => (
                          <button
                            key={alt.path}
                            type="button"
                            className="dsh-fleet-more-item"
                            onClick={() => {
                              setAltsOpen(false)
                              onPickAlternative?.(activeTab.id, alt)
                            }}
                          >
                            <span>{alt.relPath}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="dsh-fleet-wb-filebar-actions">
                {modeOptions.length > 1 && (
                  <div className="dsh-fleet-wb-mode-pills">
                    {modeOptions.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`dsh-fleet-wb-mode-pill ${activeTab.viewMode === opt.id ? 'dsh-fleet-wb-mode-pill--active' : ''}`}
                        onClick={() => {
                          if (opt.id === 'diff' && typeof onOpenInDiff === 'function') {
                            onSwitchViewMode?.(activeTab.id, 'diff')
                          } else {
                            onSwitchViewMode?.(activeTab.id, opt.id)
                          }
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 'auto' }}>
                  {typeof onQuoteToComposer === 'function' && (
                    <button
                      type="button"
                      className="dsh-fleet-ghost-btn"
                      onClick={() => onQuoteToComposer({
                        file: meta.relPath || meta.path,
                        startLine: activeTab.highlightLines?.[0] ?? null,
                        endLine: activeTab.highlightLines?.[1] ?? null,
                        code: '',
                      })}
                      title="插入 @file 引用到对话输入框"
                    >
                      <IconFile size={11} />
                      <span>引用</span>
                    </button>
                  )}
                  {!meta.isRemote && meta.path && typeof onOpenDshFile === 'function' && (
                    <button
                      type="button"
                      className="dsh-fleet-ghost-btn"
                      onClick={() => onOpenDshFile(meta.path)}
                      title="在 DSH 原生侧栏文件标签中打开"
                    >
                      <IconExternal size={11} />
                      <span>DSH 打开</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="dsh-fleet-ghost-btn"
                    onClick={() => void handleCopyPath()}
                    title="复制文件路径"
                  >
                    {copiedPath ? <IconCheck size={11} /> : <IconCopy size={11} />}
                  </button>
                  <button
                    type="button"
                    className="dsh-fleet-ghost-btn"
                    onClick={() => onRefreshTab?.(activeTab.id)}
                    title="刷新预览内容"
                  >
                    <IconRefresh size={11} />
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="dsh-fleet-wb-body">
            {renderActivePreviewBody()}
          </div>
        </div>
      )}

      {/* Mode 2: Session Assets & Workspace Tree */}
      {mode === 'assets' && (
        <AssetsAndFilesPanel
          pane={pane}
          sessionAssets={sessionAssets}
          transport={transport}
          onOpenFile={onOpenFile}
          onQuoteToComposer={onQuoteToComposer}
        />
      )}

      {/* Mode 3: Compact Inline Session Metadata */}
      {mode === 'inspector' && !compact && (
        <div className="dsh-fleet-wb-inspector-wrap" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {inspectorNode || (pane ? (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className={dotClassFor(pane, now)} />
                <strong style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                  {pane.sessionTitle || pane.title || pane.id}
                </strong>
                <span className="dsh-fleet-pill">{engineMetaFor(pane).label}</span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--fleet-text-2)', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px' }}>
                <span style={{ color: 'var(--fleet-text-3)' }}>状态</span>
                <span>{statusLabelFor(pane, now)}</span>
                <span style={{ color: 'var(--fleet-text-3)' }}>主机</span>
                <span>{machineKeyOf(pane) === 'local' ? '本机' : machineKeyOf(pane)}</span>
                {pane.branch && (<><span style={{ color: 'var(--fleet-text-3)' }}>分支</span><span style={{ fontFamily: 'var(--fleet-mono)' }}>{pane.branch}</span></>)}
                {pane.cwd && (<><span style={{ color: 'var(--fleet-text-3)' }}>目录</span><span style={{ fontFamily: 'var(--fleet-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pane.cwd}</span></>)}
                {(metrics?.usage?.totalTokens ?? pane.metrics?.usage?.totalTokens) > 0 && (
                  <>
                    <span style={{ color: 'var(--fleet-text-3)' }}>Token</span>
                    <span className="dsh-fleet-num">{formatTokensCompact(metrics?.usage?.totalTokens ?? pane.metrics?.usage?.totalTokens)}</span>
                  </>
                )}
              </div>
              {typeof onOpenNativeChat === 'function' && (
                <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm" onClick={() => onOpenNativeChat(pane)}>
                  <IconMessage size={11} />
                  <span>打开原生对话</span>
                </button>
              )}
            </section>
          ) : (
            <div className="dsh-fleet-preview-empty">暂无选中会话</div>
          ))}
        </div>
      )}
    </aside>
  )
}
