import React, { useEffect, useMemo, useState } from 'react'
import { paneDisplayTitle, paneMachineKey, paneWorkBrief } from '../../fleet/hover-card.jsx'
import { engineMetaFor, isHerdrPane } from '../../fleet/pane-helpers.js'
import { classifyNodeTone } from '../../fleet/topology-helpers.js'

export function NodeDetailSheet({
  pane,
  metrics = null,
  transport = null,
  onClose,
  onOpenNativeChat = null,
  onEnterWorkbench = null,
  onApprove = null,
  onDeny = null,
  onInterrupt = null,
  onSendHandoff = null,
  onOpenTerminal = null,
  onOpenDiff = null,
  onPinRight = null,
  onOpenSsh = null,
}) {
  const [screen, setScreen] = useState(null)
  const [liveMetrics, setLiveMetrics] = useState(null)
  const paneId = pane?.id || null

  useEffect(() => {
    let active = true
    if (!paneId) return undefined
    Promise.allSettled([
      typeof transport?.getScreen === 'function' ? transport.getScreen(paneId) : Promise.resolve(null),
      metrics || (typeof transport?.getMetrics === 'function' ? transport.getMetrics(paneId) : Promise.resolve(null)),
    ]).then(([screenResult, metricsResult]) => {
      if (!active) return
      if (screenResult.status === 'fulfilled' && screenResult.value?.ok !== false) {
        setScreen(screenResult.value?.text || screenResult.value?.screen || null)
      }
      if (metricsResult.status === 'fulfilled' && metricsResult.value?.ok !== false) {
        setLiveMetrics(metricsResult.value)
      }
    })
    return () => { active = false }
  }, [paneId, transport, metrics])

  const effectiveMetrics = metrics || liveMetrics
  const tone = classifyNodeTone(pane || {}, Date.now())
  const engineMeta = engineMetaFor(pane)
  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const machine = paneMachineKey(pane)
  const summary = useMemo(() => ({
    turns: effectiveMetrics?.activity?.turns ?? effectiveMetrics?.turns ?? null,
    context: effectiveMetrics?.context?.percent ?? effectiveMetrics?.contextPercent ?? null,
    cost: effectiveMetrics?.usage?.cost ?? effectiveMetrics?.costUsd ?? null,
  }), [effectiveMetrics])

  if (!pane) return null

  const links = Array.isArray(pane.links) ? pane.links : []
  const writeScopes = Array.isArray(pane.writeScopes) ? pane.writeScopes : []
  const anomalies = Array.isArray(pane.anomalies) ? pane.anomalies : []
  const needsApproval = pane.status === 'blocked' || (Array.isArray(pane.pendingApprovals) && pane.pendingApprovals.length > 0)
  const herdr = isHerdrPane(pane)
  const handleOpenChat = () => (onOpenNativeChat || onEnterWorkbench)?.(pane)

  return (
    <aside
      role="dialog"
      aria-label={'节点详情：' + title}
      data-node-detail-sheet={pane.id}
      data-engine-kind={engineMeta.kind}
      className={'dsh-fleet-node-sheet dsh-fleet-node-sheet--' + tone.tone}
    >
      <header>
        <strong>{title}</strong>
        <span className="dsh-fleet-pill">{engineMeta.label}</span>
        <button type="button" aria-label="关闭" onClick={onClose}>关闭</button>
      </header>
      <section>
        <p>引擎 · {engineMeta.label} · 形态 · {pane.agent?.shape || pane.agent?.kind || 'shell'}</p>
        <p>{brief || '暂无任务摘要'}</p>
        <p>主机 · {machine} · 项目 · {pane.projectId || pane.workspaceId || '未绑定'}</p>
        {(pane.parentSessionId || pane.teamId) && (
          <p>
            {pane.teamId ? `编队 · ${pane.teamId}` : ''}
            {pane.teamId && pane.parentSessionId ? ' · ' : ''}
            {pane.parentSessionId ? `父会话 · ${pane.parentSessionId}` : ''}
          </p>
        )}
        {writeScopes.length > 0 && <p>写范围 · {writeScopes.join(', ')}</p>}
        {anomalies.length > 0 && <p>异常告警 · {anomalies.map((a) => a.title || a.kind).join(' · ')}</p>}
      </section>
      <section>
        <h3>指标</h3>
        <p>回合 · {summary.turns ?? '未配置'} · 上下文 · {summary.context == null ? '未配置' : summary.context + '%'}</p>
        <p>费用 · {summary.cost == null ? '未配置' : summary.cost}</p>
      </section>
      <section>
        <h3>Git 与冲突</h3>
        <p>分支 · {pane.branch || '未配置'} · 脏文件 · {pane.dirtyCount ?? 0}</p>
        <p>冲突 · {pane.conflictCount ?? 0} · 连线 · {links.length}</p>
        <p>会话绑定 · {pane.sessionConfidence === 'ambiguous' ? '会话未绑定' : (pane.sessionConfidence || '已绑定')}</p>
      </section>
      {screen && <section><h3>最近输出</h3><pre>{String(screen).split('\n').slice(-6).join('\n')}</pre></section>}
      <footer>
        <button type="button" data-node-sheet-action="open-native-chat" onClick={handleOpenChat}>打开原生对话</button>
        {needsApproval && onApprove && <button type="button" data-node-sheet-action="approve" onClick={() => onApprove(pane)}>批准</button>}
        {needsApproval && onDeny && <button type="button" data-node-sheet-action="deny" onClick={() => onDeny(pane)}>拒绝</button>}
        {onInterrupt && (pane.status === 'working' || needsApproval) && (
          <button type="button" data-node-sheet-action="interrupt" onClick={() => onInterrupt(pane)}>中断</button>
        )}
        {onSendHandoff && <button type="button" data-node-sheet-action="send-handoff" onClick={() => onSendHandoff(pane)}>发送交接</button>}
        {onOpenTerminal && herdr && <button type="button" onClick={() => onOpenTerminal(pane.id, pane)}>交互终端</button>}
        {onOpenDiff && <button type="button" onClick={() => onOpenDiff(pane.id, pane)}>变更 Diff</button>}
        {onPinRight && herdr && <button type="button" data-node-sheet-action="pin-right" onClick={() => onPinRight(pane.id, pane)}>钉到右栏</button>}
        {onOpenSsh && machine !== 'local' && <button type="button" onClick={() => onOpenSsh(machine, pane)}>SSH 终端</button>}
      </footer>
    </aside>
  )
}
