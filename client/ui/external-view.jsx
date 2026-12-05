import React, { useEffect, useState } from 'react'
import { createFleetClient } from '../sdk/client.js'
import { ensureStyles, IconAgents, IconRefresh } from './primitives.jsx'

export function ExternalAgentsView() {
  const [health, setHealth] = useState(null)
  const [error, setError] = useState(null)

  const load = async () => {
    setError(null)
    try {
      const res = await createFleetClient().health()
      setHealth(res)
    } catch (err) {
      setError(String(err?.message ?? err))
    }
  }

  useEffect(() => {
    ensureStyles()
    void load()
  }, [])

  return (
    <div className="df-root" data-df-view="external-agents">
      <header className="df-head">
        <div className="df-title">
          <IconAgents size={16} />
          <span>外部 Agent</span>
          {health?.ok && (
            <span className="df-badge">
              <span className="df-dot" />
              <span>v{health.version}</span>
            </span>
          )}
        </div>
        <button type="button" className="df-btn" onClick={() => void load()}>
          <IconRefresh size={12} />
          <span>刷新</span>
        </button>
      </header>
      <main className="df-empty">
        <strong>{error ? '后端连接失败' : 'dsh-fleet v0.2 极简骨架已就绪'}</strong>
        <span>
          {error || 'M0 最小骨架已零报错加载。下一步 M1 接入原生 ACP 对话与历史导入，M2 接入本机与远程 Herdr 实时视口。'}
        </span>
      </main>
    </div>
  )
}
