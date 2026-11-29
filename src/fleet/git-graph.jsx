import React, { useMemo } from 'react'

const COLORS = ['#007aff', '#30b0c7', '#34c759', '#ff9f0a', '#af52de', '#ff375f']
const ROW_H = 44
const LANE_W = 18

function relativeTime(value) {
  const then = Date.parse(value)
  if (!Number.isFinite(then)) return ''
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60000))
  if (minutes < 60) return minutes + 'm'
  const hours = Math.round(minutes / 60)
  if (hours < 24) return hours + 'h'
  return Math.round(hours / 24) + 'd'
}

export function GitCommitGraph({ data, selectedHash = null, onSelect, height = 300 }) {
  const commits = Array.isArray(data?.commits) ? data.commits : []
  const maxLane = Math.max(0, ...commits.map((c) => Number(c.lane) || 0))
  const railW = Math.max(44, (maxLane + 1) * LANE_W + 18)
  const rows = useMemo(
    () => commits.map((commit, index) => ({
      commit,
      index,
      x: 14 + (Number(commit.lane) || 0) * LANE_W,
      y: ROW_H / 2 + index * ROW_H,
    })),
    [commits],
  )
  const byHash = useMemo(() => new Map(rows.map((row) => [row.commit.hash, row])), [rows])
  const svgH = Math.max(ROW_H, rows.length * ROW_H)

  if (!commits.length) {
    return <div className="dsh-git-graph"><div className="dsh-git-empty">暂无提交记录</div></div>
  }

  return (
    <div className="dsh-git-graph" style={{ overflowY: 'auto', overflowX: 'hidden', maxHeight: height }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
        <svg width={railW} height={svgH} style={{ flexShrink: 0, display: 'block' }} aria-hidden="true">
          {rows.flatMap(({ commit, x, y }) => (commit.edges || []).map((edge, edgeIndex) => {
            const parent = byHash.get(edge.parent)
            if (!parent) return null
            const px = parent.x
            const py = parent.y
            const mid = (y + py) / 2
            const color = COLORS[(Number(commit.colorIndex) || 0) % COLORS.length]
            return (
              <path
                key={commit.hash + '-' + edgeIndex}
                d={`M ${x} ${y} C ${x} ${mid}, ${px} ${mid}, ${px} ${py}`}
                fill="none"
                stroke={color}
                strokeWidth="1.5"
                opacity="0.72"
              />
            )
          }))}
          {rows.map(({ commit, x, y }) => {
            const color = COLORS[(Number(commit.colorIndex) || 0) % COLORS.length]
            const active = selectedHash === commit.hash
            return (
              <circle
                key={commit.hash}
                cx={x}
                cy={y}
                r={active ? 5 : 4}
                fill={active ? color : 'var(--fl-bg-elevated, var(--fleet-bg, #fff))'}
                stroke={color}
                strokeWidth="2"
              />
            )
          })}
        </svg>

        <div role="list" aria-label="提交图谱" style={{ flex: 1, minWidth: 0 }}>
          {rows.map(({ commit }) => {
            const active = selectedHash === commit.hash
            const color = COLORS[(Number(commit.colorIndex) || 0) % COLORS.length]
            return (
              <button
                key={commit.hash}
                type="button"
                role="listitem"
                onClick={() => onSelect?.(commit)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  gap: 2,
                  width: '100%',
                  height: ROW_H,
                  padding: '0 10px 0 4px',
                  border: 0,
                  borderBottom: '1px solid var(--fl-edge-hairline, var(--fleet-border))',
                  background: active ? 'color-mix(in srgb, var(--fl-accent, #007aff) 10%, transparent)' : 'transparent',
                  color: 'inherit',
                  textAlign: 'left',
                  cursor: 'pointer',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    color: 'var(--fl-text-1, var(--fleet-text-1))',
                  }}>
                    {commit.subject}
                  </span>
                  {(commit.refs || []).slice(0, 2).map((ref) => (
                    <span
                      key={`${ref.type}:${ref.name}`}
                      style={{
                        flexShrink: 0,
                        maxWidth: 96,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        padding: '1px 5px',
                        borderRadius: 4,
                        fontSize: 10,
                        fontWeight: 500,
                        border: `1px solid color-mix(in srgb, ${color} 40%, transparent)`,
                        background: `color-mix(in srgb, ${color} 10%, transparent)`,
                        color,
                      }}
                    >
                      {ref.name}
                    </span>
                  ))}
                </div>
                <div className="dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: 'var(--fl-text-2, var(--fleet-text-3))' }}>
                  <span>{commit.shortHash}</span>
                  {commit.author && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{commit.author}</span>}
                  <span style={{ marginLeft: 'auto', flexShrink: 0 }}>{relativeTime(commit.date)}</span>
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export default GitCommitGraph
