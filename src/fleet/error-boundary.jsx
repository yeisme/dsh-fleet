/**
 * Lightweight React ErrorBoundary so a Fleet rendering fault never produces a silent blank screen.
 */
import React from 'react'

const BaseComponent =
  typeof React?.Component === 'function' && React.Component.prototype
    ? React.Component
    : class FallbackComponent {
        constructor(props) { this.props = props }
        setState(next) { this.state = { ...this.state, ...next } }
      }

export class FleetErrorBoundary extends BaseComponent {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    if (typeof this.props.onError === 'function') {
      try { this.props.onError(error, info) } catch { /* ignore */ }
    } else {
      console.error('[dsh-fleet] UI render error:', error)
    }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    const message = error instanceof Error ? error.message : String(error)
    return (
      <div
        className="dsh-fleet-root dsh-fleet-error-fallback"
        role="alert"
        style={{
          padding: '24px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: '10px',
        }}
      >
        <strong style={{ fontSize: '15px' }}>Agent 舰队渲染遇到异常</strong>
        <div style={{ fontSize: '12px', opacity: 0.78, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
          {message}
        </div>
        <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--primary"
            onClick={() => this.setState({ error: null })}
          >
            重新渲染
          </button>
          {typeof this.props.onFallbackDemo === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn"
              onClick={() => {
                this.setState({ error: null })
                this.props.onFallbackDemo()
              }}
            >
              切换到演示数据
            </button>
          )}
        </div>
      </div>
    )
  }
}
