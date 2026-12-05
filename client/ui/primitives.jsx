import React from 'react'
import cssText from '../styles.css'

let styleInjected = false

export function ensureStyles() {
  if (styleInjected) return
  const doc = globalThis.document
  if (!doc?.head) return
  let el = doc.getElementById('dsh-fleet-v2-style')
  if (!el) {
    el = doc.createElement('style')
    el.id = 'dsh-fleet-v2-style'
    doc.head.appendChild(el)
  }
  el.textContent = cssText
  styleInjected = true
}

export function IconAgents({ size = 15 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="14" rx="3" />
      <path d="M8 10h2M14 10h2M9 14c1.5 1 4.5 1 6 0M9 20h6" />
    </svg>
  )
}

export function IconRefresh({ size = 13 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  )
}

export class SafeBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="df-root">
          <div className="df-empty">
            <strong>外部 Agent 面板加载异常</strong>
            <span>{String(this.state.error?.message ?? this.state.error)}</span>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
