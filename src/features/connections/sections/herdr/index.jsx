import React from 'react'
import {
  IconActivity,
  IconCheck,
  IconRefresh,
  IconShield,
  IconTerminalSquare,
  IconTile,
} from '../../../../ui/primitives/icons.jsx'

function displaySocket(value) {
  if (typeof value !== 'string') return value
  return value.replace(/^\/Users\/[^/]+(?=\/)/, '~').replace(/^\/home\/[^/]+(?=\/)/, '~')
}

export function HerdrSection({ sessions = [], onAction = null }) {
  const list = Array.isArray(sessions) ? sessions : []
  return (
    <section className="connections-section" aria-labelledby="connections-herdr-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconTerminalSquare} tone="blue" size={32} />
          <div>
            <p className="connections-eyebrow">SECTION 1</p>
            <h2 id="connections-herdr-title">本机 Herdr 多 Session 矩阵</h2>
            <p className="connections-muted">发现的会话只显示元数据和能力，不显示 pane 内容。</p>
          </div>
        </div>
        <span className="connections-count">
          <IconCheck size={12} />
          <span>{list.length} 个会话</span>
        </span>
      </header>
      <div className="connections-table-wrap">
        <table className="connections-table">
          <thead>
            <tr>
              <th>状态</th>
              <th>Session / Socket</th>
              <th>版本 / 协议</th>
              <th>工作区 · Tab · Pane · Agent</th>
              <th>能力</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr><td colSpan="6" className="connections-empty">暂无本机会话</td></tr>
            ) : list.map((session) => (
              <tr key={session.key || session.id}>
                <td>
                  <span className={`connections-status-pill connections-status-pill--${session.status === 'ready' || session.status === 'connected' ? 'ok' : 'warn'}`}>
                    <span className={`connections-status-dot connections-status-dot--${session.status === 'ready' || session.status === 'connected' ? 'ok' : 'warn'}`} />
                    {session.status || 'unknown'}
                  </span>
                </td>
                <td>
                  <div className="connections-cell-title">
                    <IconTile icon={IconTerminalSquare} tone="teal" size={20} />
                    <div>
                      <strong>{session.label || session.key}</strong>
                      <code>{displaySocket(session.socket || '~/.config/herdr/sessions/default.sock')}</code>
                    </div>
                  </div>
                </td>
                <td className="dsh-fleet-num">{session.version || '—'} / p{session.protocol ?? '—'}</td>
                <td className="dsh-fleet-num">{session.workspaceCount ?? 0} · {session.tabCount ?? 0} · {session.paneCount ?? 0} · {session.agentCount ?? 0}</td>
                <td>
                  <span className="connections-chips">
                    {(session.capabilities || []).map((cap) => (
                      <span key={cap} className="connections-chip">
                        <IconShield size={10} />
                        {cap}
                      </span>
                    ))}
                  </span>
                </td>
                <td>
                  <div className="connections-row-actions">
                    <button type="button" className="connections-link" onClick={() => onAction?.('reconnect', session)}>
                      <IconRefresh size={11} />
                      <span>重连</span>
                    </button>
                    <button type="button" className="connections-link" onClick={() => onAction?.('diagnose', session)}>
                      <IconActivity size={11} />
                      <span>诊断</span>
                    </button>
                    <button type="button" className="connections-link" onClick={() => onAction?.(session.included ? 'exclude' : 'include', session)}>
                      {session.included ? '移出 Fleet' : '纳入 Fleet'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
