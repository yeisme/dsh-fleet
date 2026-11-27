/**
 * Git Diff Viewer component for a Fleet pane's working directory.
 * - Fetches `GET ${baseUrl}/plugin/fleet/git?pane=...` (or uses `fixtureDiff` in Fixture mode).
 * - Renders branch pill, clean/dirty badge, ahead/behind counts, clickable file list,
 *   and GitHub/T3 Code-style unified diff hunks with line numbers.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

function stripDiffPrefix(rawPath) {
  if (!rawPath || rawPath === '/dev/null') return null
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1')
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) return trimmed.slice(2)
  return trimmed
}

/**
 * Parse a unified git diff string into per-file structured hunks with line numbers.
 *
 * @param {string} diffText
 * @returns {Array<{
 *   path: string,
 *   oldPath: string | null,
 *   newPath: string | null,
 *   status: string,
 *   added: number,
 *   removed: number,
 *   isBinary: boolean,
 *   hunks: Array<{ header: string, oldStart: number, newStart: number, lines: Array<{ type: string, oldNum: number | null, newNum: number | null, text: string }> }>
 * }>}
 */
export function parseUnifiedDiff(diffText) {
  if (typeof diffText !== 'string' || diffText.trim() === '') return []
  const lines = diffText.replace(/\r\n/g, '\n').split('\n')
  const files = []
  let current = null
  let currentHunk = null
  let oldLine = 0
  let newLine = 0

  const finishFile = () => {
    if (!current) return
    if (!current.path) {
      current.path = current.newPath || current.oldPath || '(unknown)'
    }
    files.push(current)
    current = null
    currentHunk = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    if (line.startsWith('diff --git ')) {
      finishFile()
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/)
      current = {
        path: m ? m[2] : '',
        oldPath: m ? m[1] : null,
        newPath: m ? m[2] : null,
        status: 'M',
        added: 0,
        removed: 0,
        isBinary: false,
        hunks: [],
      }
      continue
    }

    // Handle standalone unified diffs without `diff --git` header
    if (!current && line.startsWith('--- ')) {
      const oldP = stripDiffPrefix(line.slice(4))
      current = {
        path: oldP || '',
        oldPath: oldP,
        newPath: null,
        status: oldP === null ? 'A' : 'M',
        added: 0,
        removed: 0,
        isBinary: false,
        hunks: [],
      }
      continue
    }

    if (!current) continue

    if (line.startsWith('new file mode ')) {
      current.status = 'A'
      continue
    }
    if (line.startsWith('deleted file mode ')) {
      current.status = 'D'
      continue
    }
    if (line.startsWith('rename from ')) {
      current.status = 'R'
      current.oldPath = line.slice(12).trim()
      continue
    }
    if (line.startsWith('rename to ')) {
      current.status = 'R'
      current.newPath = line.slice(10).trim()
      current.path = current.newPath
      continue
    }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      current.isBinary = true
      continue
    }
    if (!currentHunk && line.startsWith('--- ')) {
      const oldP = stripDiffPrefix(line.slice(4))
      current.oldPath = oldP
      if (oldP === null) current.status = 'A'
      continue
    }
    if (!currentHunk && line.startsWith('+++ ')) {
      const newP = stripDiffPrefix(line.slice(4))
      current.newPath = newP
      if (newP === null) {
        current.status = 'D'
      } else {
        current.path = newP
      }
      continue
    }

    const hunkMatch = line.match(HUNK_HEADER_RE)
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1], 10)
      newLine = Number.parseInt(hunkMatch[3], 10)
      currentHunk = {
        header: line,
        oldStart: oldLine,
        newStart: newLine,
        lines: [],
      }
      current.hunks.push(currentHunk)
      continue
    }

    if (!currentHunk) continue

    if (line.startsWith('+')) {
      current.added += 1
      currentHunk.lines.push({
        type: 'add',
        oldNum: null,
        newNum: newLine++,
        text: line.slice(1),
      })
    } else if (line.startsWith('-')) {
      current.removed += 1
      currentHunk.lines.push({
        type: 'del',
        oldNum: oldLine++,
        newNum: null,
        text: line.slice(1),
      })
    } else if (line.startsWith('\\')) {
      currentHunk.lines.push({
        type: 'meta',
        oldNum: null,
        newNum: null,
        text: line,
      })
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'ctx',
        oldNum: oldLine++,
        newNum: newLine++,
        text: line.slice(1),
      })
    } else if (line === '' && i < lines.length - 1) {
      currentHunk.lines.push({
        type: 'ctx',
        oldNum: oldLine++,
        newNum: newLine++,
        text: '',
      })
    }
  }

  finishFile()
  return files
}

function normalizeStatusBadge(raw) {
  const s = String(raw || 'M').trim().toUpperCase()
  if (s.includes('?')) return '?'
  if (s.includes('A')) return 'A'
  if (s.includes('D')) return 'D'
  if (s.includes('R')) return 'R'
  return 'M'
}

function statusBadgeStyle(code) {
  if (code === 'A') {
    return {
      color: 'var(--fleet-c-success)',
      borderColor: 'color-mix(in srgb, var(--fleet-c-success) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fleet-c-success) 10%, transparent)',
    }
  }
  if (code === 'D') {
    return {
      color: 'var(--fleet-c-error)',
      borderColor: 'color-mix(in srgb, var(--fleet-c-error) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fleet-c-error) 10%, transparent)',
    }
  }
  if (code === 'M') {
    return {
      color: 'var(--fleet-c-blocked)',
      borderColor: 'color-mix(in srgb, var(--fleet-c-blocked) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fleet-c-blocked) 10%, transparent)',
    }
  }
  return {
    color: 'var(--fleet-accent)',
    borderColor: 'color-mix(in srgb, var(--fleet-accent) 42%, transparent)',
    background: 'color-mix(in srgb, var(--fleet-accent) 10%, transparent)',
  }
}

function splitPathParts(filePath) {
  const idx = filePath.lastIndexOf('/')
  if (idx < 0) return { dir: '', base: filePath }
  return { dir: filePath.slice(0, idx + 1), base: filePath.slice(idx + 1) }
}

export function GitDiffView({ pane, baseUrl = '', fixtureDiff = null }) {
  const [gitData, setGitData] = useState(fixtureDiff)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [selectedPath, setSelectedPath] = useState(null)

  const paneId = pane?.id ?? ''

  const loadGit = useCallback(async () => {
    if (fixtureDiff) {
      setGitData(fixtureDiff)
      setError(null)
      return
    }
    if (!paneId) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setLoading(true)
    setError(null)
    try {
      const res = await fetchFn(`${baseUrl}/plugin/fleet/git?pane=${encodeURIComponent(paneId)}`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        setError(json?.message || `Git 状态获取失败 (${res.status})`)
      } else {
        setGitData(json)
      }
    } catch {
      setError('无法连接后端 Git 接口')
    } finally {
      setLoading(false)
    }
  }, [paneId, baseUrl, fixtureDiff])

  useEffect(() => {
    setSelectedPath(null)
    if (fixtureDiff) {
      setGitData(fixtureDiff)
      setError(null)
      return
    }
    void loadGit()
  }, [paneId, fixtureDiff, loadGit])

  const parsedDiffFiles = useMemo(
    () => parseUnifiedDiff(gitData?.diff ?? ''),
    [gitData?.diff],
  )

  // Merge backend `files` list with parsed diff hunks so untracked/staged/diffed files all appear cleanly
  const mergedFiles = useMemo(() => {
    const byPath = new Map()
    for (const df of parsedDiffFiles) {
      byPath.set(df.path, {
        path: df.path,
        status: normalizeStatusBadge(df.status),
        added: df.added,
        removed: df.removed,
        isBinary: df.isBinary,
        hunks: df.hunks,
      })
    }
    const rawFiles = Array.isArray(gitData?.files) ? gitData.files : []
    for (const f of rawFiles) {
      const p = f?.path || f?.file
      if (!p) continue
      const existing = byPath.get(p)
      const added = Number.isFinite(f.added) ? f.added : (Number.isFinite(f.additions) ? f.additions : (existing?.added ?? 0))
      const removed = Number.isFinite(f.removed)
        ? f.removed
        : (Number.isFinite(f.deleted) ? f.deleted : (Number.isFinite(f.deletions) ? f.deletions : (existing?.removed ?? 0)))
      const status = normalizeStatusBadge(f.status ?? f.xy ?? existing?.status ?? 'M')
      byPath.set(p, {
        path: p,
        status,
        added,
        removed,
        isBinary: existing?.isBinary ?? false,
        hunks: existing?.hunks ?? [],
      })
    }
    return [...byPath.values()]
  }, [gitData?.files, parsedDiffFiles])

  const totals = useMemo(() => {
    let added = 0
    let removed = 0
    for (const f of mergedFiles) {
      added += f.added || 0
      removed += f.removed || 0
    }
    return { added, removed }
  }, [mergedFiles])

  const visibleFiles = useMemo(() => {
    if (!selectedPath) return mergedFiles
    const match = mergedFiles.find((f) => f.path === selectedPath)
    return match ? [match] : mergedFiles
  }, [mergedFiles, selectedPath])

  if (!pane) {
    return (
      <div className="dsh-fleet-empty">
        <strong>未选择面板</strong>
        <span>选择一个 Agent 面板以查看其工作区 Git 变更。</span>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, flex: '1 1 auto' }}>
      {/* Header bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          padding: '6px 10px',
          borderRadius: 8,
          border: '0.5px solid var(--fleet-border)',
          background: 'var(--fleet-bg-elev)',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
          {gitData?.isGit && (
            <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)', color: 'var(--fleet-text)' }}>
              ⎇ {gitData.branch || 'HEAD'}
            </span>
          )}
          {gitData?.isGit && (
            <span
              className="dsh-fleet-pill"
              style={gitData.clean && mergedFiles.length === 0
                ? {
                    color: 'var(--fleet-c-success)',
                    borderColor: 'color-mix(in srgb, var(--fleet-c-success) 40%, transparent)',
                  }
                : {
                    color: 'var(--fleet-c-blocked)',
                    borderColor: 'color-mix(in srgb, var(--fleet-c-blocked) 40%, transparent)',
                  }}
            >
              {gitData.clean && mergedFiles.length === 0 ? '工作区干净' : `${mergedFiles.length} 个文件变更`}
            </span>
          )}
          {gitData?.isGit && ((gitData.ahead ?? 0) > 0 || (gitData.behind ?? 0) > 0) && (
            <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)' }}>
              {(gitData.ahead ?? 0) > 0 ? `↑${gitData.ahead}` : ''}
              {(gitData.ahead ?? 0) > 0 && (gitData.behind ?? 0) > 0 ? ' ' : ''}
              {(gitData.behind ?? 0) > 0 ? `↓${gitData.behind}` : ''}
            </span>
          )}
          {mergedFiles.length > 0 && (
            <span className="dsh-fleet-num" style={{ fontSize: 11, fontFamily: 'var(--fleet-mono)', display: 'inline-flex', gap: 5 }}>
              <span style={{ color: 'var(--fleet-c-success)' }}>+{totals.added}</span>
              <span style={{ color: 'var(--fleet-c-error)' }}>-{totals.removed}</span>
            </span>
          )}
        </div>

        <button
          type="button"
          className="dsh-fleet-btn dsh-fleet-btn--sm"
          disabled={loading}
          onClick={() => void loadGit()}
        >
          {loading ? '刷新中…' : '刷新 Diff'}
        </button>
      </div>

      {/* Error state */}
      {error && (
        <div className="dsh-fleet-banner dsh-fleet-banner--error" style={{ borderRadius: 8, border: '0.5px solid var(--fleet-border)' }}>
          <span>{error}</span>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => void loadGit()}>
            重试
          </button>
        </div>
      )}

      {/* Truncated warning */}
      {gitData?.truncated && (
        <div className="dsh-fleet-readonly-notice">
          <span>Diff 内容超过体积上限，已截断展示尾部内容。</span>
        </div>
      )}

      {/* Honest empty states */}
      {!loading && !error && gitData && !gitData.isGit && (
        <div className="dsh-fleet-empty">
          <strong>当前目录不是 Git 仓库</strong>
          <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>{pane.cwd || '—'}</span>
        </div>
      )}

      {!loading && !error && gitData?.isGit && mergedFiles.length === 0 && (
        <div className="dsh-fleet-empty">
          <strong>工作区干净</strong>
          <span>分支 {gitData.branch || 'HEAD'} 上暂无未提交的文件修改。</span>
        </div>
      )}

      {loading && !gitData && (
        <div className="dsh-fleet-empty">
          <span>正在读取 Git 变更…</span>
        </div>
      )}

      {/* Clickable file list + diff hunks */}
      {mergedFiles.length > 0 && (
        <>
          <div
            role="list"
            aria-label="变更文件列表"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: 4,
              borderRadius: 8,
              border: '0.5px solid var(--fleet-border)',
              background: 'var(--fleet-bg-elev)',
              maxHeight: 170,
              overflowY: 'auto',
            }}
          >
            {mergedFiles.length > 1 && (
              <button
                type="button"
                onClick={() => setSelectedPath(null)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '4px 8px',
                  borderRadius: 5,
                  border: 'none',
                  background: selectedPath === null
                    ? 'color-mix(in srgb, var(--fleet-accent) 14%, transparent)'
                    : 'transparent',
                  color: 'var(--fleet-text)',
                  fontSize: 11,
                  fontWeight: selectedPath === null ? 560 : 400,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span>全部变更文件 ({mergedFiles.length})</span>
                <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', gap: 5 }}>
                  <span style={{ color: 'var(--fleet-c-success)' }}>+{totals.added}</span>
                  <span style={{ color: 'var(--fleet-c-error)' }}>-{totals.removed}</span>
                </span>
              </button>
            )}

            {mergedFiles.map((file) => {
              const active = selectedPath === file.path
              const { dir, base } = splitPathParts(file.path)
              return (
                <button
                  key={file.path}
                  type="button"
                  role="listitem"
                  onClick={() => setSelectedPath(active ? null : file.path)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '4px 8px',
                    borderRadius: 5,
                    border: 'none',
                    background: active
                      ? 'color-mix(in srgb, var(--fleet-accent) 14%, transparent)'
                      : 'transparent',
                    color: 'var(--fleet-text)',
                    fontSize: 12,
                    cursor: 'pointer',
                    textAlign: 'left',
                    minWidth: 0,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
                    <span
                      style={{
                        ...statusBadgeStyle(file.status),
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 16,
                        height: 16,
                        borderRadius: 4,
                        borderWidth: 0.5,
                        borderStyle: 'solid',
                        fontFamily: 'var(--fleet-mono)',
                        fontSize: 10,
                        fontWeight: 600,
                        flexShrink: 0,
                      }}
                    >
                      {file.status}
                    </span>
                    <span
                      style={{
                        fontFamily: 'var(--fleet-mono)',
                        fontSize: 11,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={file.path}
                    >
                      {dir && <span style={{ color: 'var(--fleet-text-3)' }}>{dir}</span>}
                      <span style={{ fontWeight: 540 }}>{base}</span>
                    </span>
                  </span>
                  <span
                    className="dsh-fleet-num"
                    style={{
                      fontFamily: 'var(--fleet-mono)',
                      fontSize: 11,
                      display: 'inline-flex',
                      gap: 5,
                      flexShrink: 0,
                    }}
                  >
                    {file.added > 0 && <span style={{ color: 'var(--fleet-c-success)' }}>+{file.added}</span>}
                    {file.removed > 0 && <span style={{ color: 'var(--fleet-c-error)' }}>-{file.removed}</span>}
                    {file.added === 0 && file.removed === 0 && (
                      <span style={{ color: 'var(--fleet-text-3)' }}>0</span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Per-file unified diff blocks */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visibleFiles.map((file) => (
              <section
                key={file.path}
                style={{
                  borderRadius: 8,
                  border: '0.5px solid var(--fleet-border)',
                  background: 'var(--fleet-bg-elev)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 10px',
                    borderBottom: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg-subtle)',
                    fontSize: 11,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span
                      style={{
                        ...statusBadgeStyle(file.status),
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 16,
                        height: 16,
                        borderRadius: 4,
                        borderWidth: 0.5,
                        borderStyle: 'solid',
                        fontFamily: 'var(--fleet-mono)',
                        fontSize: 10,
                        fontWeight: 600,
                        flexShrink: 0,
                      }}
                    >
                      {file.status}
                    </span>
                    <span
                      style={{
                        fontFamily: 'var(--fleet-mono)',
                        fontWeight: 540,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {file.path}
                    </span>
                  </span>
                  <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', gap: 5, flexShrink: 0 }}>
                    <span style={{ color: 'var(--fleet-c-success)' }}>+{file.added}</span>
                    <span style={{ color: 'var(--fleet-c-error)' }}>-{file.removed}</span>
                  </span>
                </div>

                {file.isBinary ? (
                  <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--fleet-text-3)' }}>
                    二进制文件变更，不支持文本 diff 预览。
                  </div>
                ) : file.hunks.length === 0 ? (
                  <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--fleet-text-3)' }}>
                    {file.status === '?' ? '未跟踪的新文件（尚未 git add），暂未包含在 git diff 中。' : '无文本行变更。'}
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto', fontFamily: 'var(--fleet-mono)', fontSize: 11.5, lineHeight: 1.5 }}>
                    {file.hunks.map((hunk, hi) => (
                      <div key={hi}>
                        <div
                          style={{
                            padding: '3px 10px',
                            background: 'color-mix(in srgb, var(--fleet-accent) 8%, var(--fleet-bg-subtle))',
                            color: 'var(--fleet-text-2)',
                            borderTop: hi > 0 ? '0.5px solid var(--fleet-border)' : 'none',
                            borderBottom: '0.5px solid var(--fleet-border)',
                            whiteSpace: 'pre',
                          }}
                        >
                          {hunk.header}
                        </div>
                        {hunk.lines.map((row, ri) => {
                          const isAdd = row.type === 'add'
                          const isDel = row.type === 'del'
                          const rowBg = isAdd
                            ? 'color-mix(in srgb, var(--fleet-c-success) 13%, transparent)'
                            : isDel
                              ? 'color-mix(in srgb, var(--fleet-c-error) 13%, transparent)'
                              : 'transparent'
                          const signColor = isAdd
                            ? 'var(--fleet-c-success)'
                            : isDel
                              ? 'var(--fleet-c-error)'
                              : 'var(--fleet-text-3)'
                          const sign = isAdd ? '+' : (isDel ? '-' : ' ')
                          return (
                            <div
                              key={ri}
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '40px 40px 16px minmax(0, 1fr)',
                                background: rowBg,
                                whiteSpace: 'pre',
                                minWidth: 'max-content',
                              }}
                            >
                              <span
                                className="dsh-fleet-num"
                                style={{
                                  padding: '0 6px',
                                  textAlign: 'right',
                                  color: 'var(--fleet-text-3)',
                                  userSelect: 'none',
                                  borderRight: '0.5px solid color-mix(in srgb, var(--fleet-border) 60%, transparent)',
                                }}
                              >
                                {row.oldNum ?? ''}
                              </span>
                              <span
                                className="dsh-fleet-num"
                                style={{
                                  padding: '0 6px',
                                  textAlign: 'right',
                                  color: 'var(--fleet-text-3)',
                                  userSelect: 'none',
                                  borderRight: '0.5px solid color-mix(in srgb, var(--fleet-border) 60%, transparent)',
                                }}
                              >
                                {row.newNum ?? ''}
                              </span>
                              <span
                                style={{
                                  textAlign: 'center',
                                  color: signColor,
                                  fontWeight: 600,
                                  userSelect: 'none',
                                }}
                              >
                                {sign}
                              </span>
                              <span style={{ paddingRight: 10 }}>{row.text}</span>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
