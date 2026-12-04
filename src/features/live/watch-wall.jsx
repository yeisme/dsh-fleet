/**
 * 监看墙 — watch 1 / 2 / 4 agents at once. Each cell is a compact AgentViewport (对话流 by default); click a cell's title
 * to focus it (full-size). All cells share ONE multiplexed viewport stream through the lease registry, so four cells
 * cost one browser connection, not four.
 */
import { useEffect, useMemo, useState } from 'react'
import { AgentViewport } from '../../ui/viewport/agent-viewport.jsx'

export const WALL_MAX = 4

/** Fill empty wall slots with the agents most worth watching (needs-you / working first). */
export function suggestWall(currentIds, orderedIds, max = WALL_MAX) {
  const out = [...new Set((currentIds ?? []).filter(Boolean))].slice(0, max)
  for (const id of orderedIds ?? []) {
    if (out.length >= max) break
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/**
 * @param {{ ids: string[], paneById: Map<string, object>, transport: object, seen: object, now: number,
 *   onRemove: (id: string) => void, onFocus: (id: string) => void, onMarkSeen: Function, onPinRight?: Function,
 *   onHandoff?: Function }} props
 */
export function WatchWall({ ids, paneById, transport, seen, now, onRemove, onFocus, onMarkSeen, onPinRight, onHandoff }) {
  const [maximized, setMaximized] = useState(null)
  const cells = useMemo(() => ids.slice(0, WALL_MAX).map((id) => ({ id, pane: paneById.get(id) ?? null })), [ids, paneById])
  useEffect(() => {
    if (maximized && !ids.includes(maximized)) setMaximized(null)
  }, [ids, maximized])

  if (cells.length === 0) {
    return (
      <div className="fl-wall fl-wall--empty" data-watch-wall="">
        <div className="fl-viewport-empty">
          <strong>监看墙是空的</strong>
          <span>在名册里点 Agent 行右侧的「上墙」，最多同时盯 4 个 Agent。</span>
        </div>
      </div>
    )
  }

  const visible = maximized ? cells.filter((cell) => cell.id === maximized) : cells
  return (
    <div className="fl-wall" data-watch-wall="" data-cells={visible.length}>
      {visible.map((cell) => (
        <div key={cell.id} className="fl-wall-cell" data-wall-cell={cell.id}>
          {cell.pane ? (
            <AgentViewport
              pane={cell.pane}
              transport={transport}
              seen={seen}
              now={now}
              density={maximized ? 'full' : 'compact'}
              owner="watch-wall"
              onMarkSeen={onMarkSeen}
              onPinRight={onPinRight}
              onHandoff={onHandoff}
              headerExtra={(
                <>
                  <button type="button" className="fl-vbtn fl-vbtn--ghost" data-wall-action="maximize" onClick={() => setMaximized((m) => (m === cell.id ? null : cell.id))} title={maximized ? '还原宫格' : '放大'}>
                    {maximized ? '还原' : '放大'}
                  </button>
                  <button type="button" className="fl-vbtn fl-vbtn--ghost" data-wall-action="focus" onClick={() => onFocus(cell.id)} title="在名册中选中并打开详情">
                    详情
                  </button>
                </>
              )}
              onClose={() => onRemove(cell.id)}
            />
          ) : (
            <div className="fl-viewport-empty">
              <strong>Agent 已离开</strong>
              <span>这个 Agent 已关闭或不可达。</span>
              <button type="button" className="fl-vbtn" onClick={() => onRemove(cell.id)}>移出监看墙</button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
