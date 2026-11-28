import React, { useEffect, useMemo, useState } from 'react'
import { paneDisplayTitle, paneMachineKey, paneWorkBrief } from '../../fleet/hover-card.jsx'
import { classifyNodeTone } from '../../fleet/topology-helpers.js'
export function NodeDetailSheet({ pane, metrics = null, transport = null, onClose, onEnterWorkbench, onOpenTerminal, onOpenDiff, onPinRight, onOpenSsh }) {
  const [screen, setScreen] = useState(null)
  const [liveMetrics, setLiveMetrics] = useState(null)
  const paneId = pane?.id || null
  useEffect(() => {
    let active = true
    if (!paneId) return undefined
    Promise.allSettled([typeof transport?.getScreen === 'function' ? transport.getScreen(paneId) : Promise.resolve(null), metrics || (typeof transport?.getMetrics === 'function' ? transport.getMetrics(paneId) : Promise.resolve(null))]).then(([screenResult, metricsResult]) => {
      if (!active) return
      if (screenResult.status === 'fulfilled' && screenResult.value?.ok !== false) setScreen(screenResult.value?.text || screenResult.value?.screen || null)
      if (metricsResult.status === 'fulfilled' && metricsResult.value?.ok !== false) setLiveMetrics(metricsResult.value)
    })
    return () => { active = false }
  }, [paneId, transport, metrics])
  const effectiveMetrics = metrics || liveMetrics
  const tone = classifyNodeTone(pane || {}, Date.now())
  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const machine = paneMachineKey(pane)
  const summary = useMemo(() => ({ turns: effectiveMetrics?.activity?.turns ?? null, context: effectiveMetrics?.context?.percent ?? null, cost: effectiveMetrics?.usage?.cost ?? null }), [effectiveMetrics])
  if (!pane) return null
  const links = Array.isArray(pane.links) ? pane.links : []
  return <aside role="dialog" aria-label={'节点详情：' + title} data-node-detail-sheet={pane.id} className={'dsh-fleet-node-sheet dsh-fleet-node-sheet--' + tone.tone}><header><strong>{title}</strong><button type="button" aria-label="关闭" onClick={onClose}>关闭</button></header><section><p>形状 · {pane.agent?.shape || pane.agent?.kind || 'shell'}</p><p>{brief || '暂无任务摘要'}</p><p>Agent · {pane.agent?.kind || 'shell'} · 色调 · {tone.tone}</p><p>主机 · {machine} · 项目 · {pane.projectId || pane.workspaceId || '未绑定'}</p></section><section><h3>指标</h3><p>回合 · {summary.turns ?? '未配置'} · 上下文 · {summary.context == null ? '未配置' : summary.context + '%'}</p><p>费用 · {summary.cost == null ? '未配置' : summary.cost}</p></section><section><h3>Git 与冲突</h3><p>分支 · {pane.branch || '未配置'} · 脏文件 · {pane.dirtyCount ?? 0}</p><p>冲突 · {pane.conflictCount ?? 0} · 连线 · {links.length}</p><p>会话绑定 · {pane.sessionConfidence === 'ambiguous' ? '会话未绑定' : (pane.sessionConfidence || '已绑定')}</p></section>{screen && <section><h3>最近输出</h3><pre>{String(screen).split('\n').slice(-6).join('\n')}</pre></section>}<footer><button type="button" onClick={() => onEnterWorkbench?.(pane)}>进入工作台</button>{onOpenTerminal && <button type="button" onClick={() => onOpenTerminal(pane.id, pane)}>交互终端</button>}{onOpenDiff && <button type="button" onClick={() => onOpenDiff(pane.id, pane)}>变更 Diff</button>}{onPinRight && <button type="button" onClick={() => onPinRight(pane.id, pane)}>钉到右栏</button>}{onOpenSsh && machine !== 'local' && <button type="button" onClick={() => onOpenSsh(machine, pane)}>SSH 终端</button>}</footer></aside>
}
