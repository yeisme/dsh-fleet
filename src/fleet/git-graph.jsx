import React, { useMemo } from 'react'

const COLORS = ['#007aff', '#34c759', '#ff9f0a', '#af52de', '#ff375f', '#5e5ce6']

function relativeTime(value) {
  const then = Date.parse(value)
  if (!Number.isFinite(then)) return ''
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60000))
  if (minutes < 60) return minutes + ' 分钟前'
  const hours = Math.round(minutes / 60)
  if (hours < 24) return hours + ' 小时前'
  return Math.round(hours / 24) + ' 天前'
}

export function GitCommitGraph({ data, selectedHash = null, onSelect, height = 280 }) {
  const commits = Array.isArray(data?.commits) ? data.commits : []
  const lanes = Math.max(1, ...commits.map((commit) => Number(commit.lane) || 0)) + 1
  const width = Math.max(320, lanes * 26 + 320)
  const rows = useMemo(() => commits.map((commit, index) => ({ commit, index, x: 18 + (Number(commit.lane) || 0) * 26, y: 22 + index * 46 })), [commits])
  const byHash = new Map(rows.map((row) => [row.commit.hash, row]))
  return (
    <div className="dsh-git-graph" style={{ overflow: 'auto', maxHeight: height }}>
      {!commits.length ? <div className="dsh-git-empty">暂无提交</div> : (
        <svg width={width} height={Math.max(height, rows.length * 46 + 16)} role="list" aria-label="提交图谱">
          {rows.flatMap(({ commit, x, y }) => (commit.edges || []).map((edge, edgeIndex) => {
            const parent = byHash.get(edge.parent)
            if (!parent) return null
            const px = parent.x
            const py = parent.y
            const mid = (y + py) / 2
            return <path key={commit.hash + '-' + edgeIndex} d={'M ' + x + ' ' + y + ' C ' + x + ' ' + mid + ', ' + px + ' ' + mid + ', ' + px + ' ' + py} fill="none" stroke={COLORS[commit.colorIndex % COLORS.length]} strokeWidth="1.5" opacity=".72" />
          }))}
          {rows.map(({ commit, x, y }) => (
            <g key={commit.hash} role="listitem" tabIndex="0" onClick={() => onSelect?.(commit)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onSelect?.(commit) }} style={{ cursor: 'pointer' }}>
              <circle cx={x} cy={y} r="5" fill="var(--fleet-bg, #fff)" stroke={COLORS[commit.colorIndex % COLORS.length]} strokeWidth="2" />
              <text x={x + 14} y={y - 3} fill="var(--fleet-text-1, #1d1d1f)" fontSize="12" fontWeight={selectedHash === commit.hash ? '600' : '400'}>{commit.subject}</text>
              <text x={x + 14} y={y + 14} fill="var(--fleet-text-3, #86868b)" fontSize="10">{commit.shortHash} · {relativeTime(commit.date)}</text>
              {(commit.refs || []).slice(0, 3).map((ref, refIndex) => <text key={ref.type + ref.name} x={width - 120 + refIndex * 38} y={y + 4} fill={COLORS[commit.colorIndex % COLORS.length]} fontSize="9">{ref.name}</text>)}
            </g>
          ))}
        </svg>
      )}
    </div>
  )
}

export default GitCommitGraph
