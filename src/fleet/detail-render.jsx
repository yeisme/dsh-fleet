import { useMemo } from 'react'
import { extractFileReferences, parseFileRefString } from './file-link-helpers.js'
import { cleanScreenExcerpt } from './topology-helpers.js'
import { parseAnsi, spanToReactStyle, stripAnsi } from './ansi.js'
import { RichMarkdown } from './rich-render.jsx'
import { FileTypeIcon, IconDiff, IconExternal, IconFolderOpen } from './icons.jsx'

const SOURCE_RANK = { git: 3, action: 2, mention: 1 }

function asFileRef(value) {
  if (!value) return null
  if (typeof value === 'object') {
    const target = value.target || value.path || value.file
    if (!target) return null
    const parsed = parseFileRefString(String(target))
    if (!parsed) return null
    return { ...parsed, gitStatus: value.gitStatus || value.status || null }
  }
  return parseFileRefString(String(value))
}

function isNoiseRefPath(pathValue) {
  if (!pathValue || pathValue.includes('*')) return true
  const base = pathValue.split('/').pop() || pathValue
  // Filter glob fragments like ".test.mjs", ".spec.ts", ".d.ts" while keeping real dotfiles like ".gitignore" / ".env"
  if (/^\.[^/]+\.[a-z0-9]+$/i.test(base)) return true
  return false
}

function addRef(map, ref, source, gitStatus = null) {
  if (!ref?.path || ref.isDirectory || isNoiseRefPath(ref.path)) return
  const key = ref.path
  const base = key.split('/').pop() || key
  const nextRank = SOURCE_RANK[source] || 0
  let existing = map.get(key)
  if (!existing && !key.includes('/')) {
    for (const item of map.values()) {
      if (item.label === base) { existing = item; break }
    }
  } else if (!existing && key.includes('/') && map.has(base)) {
    existing = map.get(base)
    map.delete(base)
    existing.target = key
    map.set(key, existing)
  }
  if (!existing) {
    map.set(key, {
      target: key,
      label: base,
      line: ref.line ?? null,
      endLine: ref.endLine ?? null,
      gitStatus: gitStatus || null,
      source,
      _rank: nextRank,
    })
    return
  }
  if (ref.line != null && existing.line == null) existing.line = ref.line
  if (ref.endLine != null && existing.endLine == null) existing.endLine = ref.endLine
  if (gitStatus) existing.gitStatus = gitStatus
  if (nextRank > existing._rank) { existing.source = source; existing._rank = nextRank }
}

export function collectDetailQuickFiles({ brief = '', screenText = '', gitFiles = [], recentActions = [], limit = 8 } = {}) {
  const files = new Map()
  for (const file of Array.isArray(gitFiles) ? gitFiles : []) {
    const ref = asFileRef(file)
    addRef(files, ref, 'git', file?.gitStatus || file?.status || ref?.gitStatus || 'M')
  }
  for (const action of Array.isArray(recentActions) ? recentActions : []) {
    const explicit = action?.path || action?.file || action?.target
    const refs = explicit ? [asFileRef(explicit)] : extractFileReferences(stripAnsi(String(action?.label || '')), { includeBare: true, includeDirs: false })
    for (const ref of refs) addRef(files, ref, 'action')
  }
  const excerpt = stripAnsi(cleanScreenExcerpt(String(screenText || ''), { maxLines: 18 }).join('\n'))
  for (const text of [excerpt, stripAnsi(String(brief || ''))]) {
    for (const ref of extractFileReferences(text, { includeBare: true, includeDirs: false })) addRef(files, ref, 'mention')
  }
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 8
  return Array.from(files.values())
    .sort((a, b) => b._rank - a._rank || (a.line ?? Infinity) - (b.line ?? Infinity) || a.target.localeCompare(b.target))
    .slice(0, cap)
    .map(({ _rank, ...file }) => file)
}

export function DetailRichText({ text, onOpenFile = null, resolveRawUrl = null, fallbackText = '' }) {
  const value = String(text || '').trim()
  return <RichMarkdown text={value || fallbackText} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
}

function isMarkdownText(text) {
  return /```|^\s{0,3}#{1,6}\s|^\s*[-*+]\s+|^\s*\d+[.)]\s+|\[[^\]]+\]\([^)]*\)/m.test(text)
}

function ClickableExcerptText({ text, style, onOpenFile, source = 'detail-excerpt' }) {
  const refs = extractFileReferences(text, { includeBare: true, includeDirs: false })
  if (refs.length === 0) return <span style={style}>{text}</span>
  const parts = []
  let offset = 0
  refs.forEach((ref, index) => {
    if (ref.start > offset) parts.push(<span key={`text-${index}`}>{text.slice(offset, ref.start)}</span>)
    parts.push(
      <button
        key={`file-${index}`}
        type="button"
        className="dsh-fleet-detail-file-link"
        style={style}
        title={`打开 ${ref.raw}`}
        onClick={(event) => {
          event.stopPropagation()
          onOpenFile?.({ target: ref.path, line: ref.line, endLine: ref.endLine, source })
        }}
      >
        <FileTypeIcon path={ref.path} size={11} />{ref.raw}
      </button>,
    )
    offset = ref.end
  })
  if (offset < text.length) parts.push(<span key="tail">{text.slice(offset)}</span>)
  return <span style={style}>{parts}</span>
}

export function DetailRichExcerpt({ rawText, maxLines = 18, mode = 'rendered', onOpenFile = null, resolveRawUrl = null, emptyText = '暂无终端输出样本' }) {
  const lines = useMemo(() => cleanScreenExcerpt(rawText || '', { maxLines }), [rawText, maxLines])
  if (lines.length === 0) return <div className="dsh-fleet-screen-empty">{emptyText}</div>
  const text = lines.join('\n')
  if (mode === 'raw') {
    return (
      <pre className="dsh-fleet-screen-raw">
        {lines.map((line, index) => (
          <span key={index}>
            <ClickableExcerptText text={stripAnsi(line)} onOpenFile={onOpenFile} />
            {index < lines.length - 1 ? '\n' : null}
          </span>
        ))}
      </pre>
    )
  }
  const plain = stripAnsi(text)
  if (!/\x1b\[/.test(text) || isMarkdownText(plain)) return <RichMarkdown text={plain} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
  const ansiLines = parseAnsi(text)
  return (
    <pre className="dsh-fleet-screen-ansi">
      {ansiLines.map((line, lineIndex) => (
        <span key={lineIndex}>
          {line.map((span, spanIndex) => <ClickableExcerptText key={spanIndex} text={span.text} style={spanToReactStyle(span.style)} onOpenFile={onOpenFile} />)}
          {lineIndex < ansiLines.length - 1 ? '\n' : null}
        </span>
      ))}
    </pre>
  )
}

export function DetailQuickFilesBar({ files = [], onOpenFile = null, onOpenDiff = null }) {
  if (!Array.isArray(files) || files.length === 0) return null
  return (
    <div className="dsh-fleet-detail-files-wrap" aria-label="快捷打开文件">
      <div className="dsh-fleet-detail-files-head">相关文件 · 点击预览</div>
      <div className="dsh-fleet-detail-files">
        {files.map((file) => (
          <span className="dsh-fleet-detail-file-chip-wrap" key={`${file.target}:${file.line || ''}`}>
            <button type="button" className="dsh-fleet-detail-file-chip" onClick={() => onOpenFile?.({ target: file.target, line: file.line, endLine: file.endLine, source: `detail-${file.source}` })} title={`打开 ${file.target}`}>
              <FileTypeIcon path={file.target} size={12} />
              <span>{file.label}</span>{file.line != null && <small>:{file.line}{file.endLine != null ? `-${file.endLine}` : ''}</small>}
              {file.gitStatus && <b data-git-status={file.gitStatus}>{file.gitStatus}</b>}
            </button>
            {file.gitStatus && onOpenDiff && <button type="button" className="dsh-fleet-detail-file-diff" title={`查看 ${file.target} Diff`} onClick={() => onOpenDiff(file.target)}><IconDiff size={10} /></button>}
          </span>
        ))}
      </div>
    </div>
  )
}

export function DetailActionRow({ action, now = Date.now(), onOpenFile = null }) {
  const explicit = action?.path || action?.file || action?.target
  const ref = asFileRef(explicit) || extractFileReferences(stripAnsi(String(action?.label || '')), { includeBare: true, includeDirs: false })[0]
  const age = Number.isFinite(action?.at) ? `${Math.max(0, Math.round((now - action.at) / 1000))}秒前` : ''
  const content = <><span>{action?.label || action?.kind || '动作'}</span>{age && <small>{age}</small>}</>
  if (!ref) return <div className="dsh-fleet-detail-action">{content}</div>
  return <button type="button" className="dsh-fleet-detail-action dsh-fleet-detail-action--file" onClick={() => onOpenFile?.({ target: ref.path, line: ref.line, endLine: ref.endLine, source: 'detail-action' })}><FileTypeIcon path={ref.path} size={11} />{content}<IconExternal size={10} /></button>
}

export function DetailCwdBar({ cwd, onOpenFile, onCopy, copied = false }) {
  if (!cwd) return null
  return <div className="dsh-fleet-detail-cwd"><IconFolderOpen size={12} /><button type="button" onClick={() => onOpenFile?.({ target: cwd, source: 'detail-cwd' })} title={`浏览 ${cwd}`}>{cwd}</button><button type="button" onClick={onCopy} title="复制工作目录">{copied ? '已复制' : '复制'}</button></div>
}
