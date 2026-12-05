/**
 * dsh-fleet v0.2 client entry.
 * Exports strictly `{ inject, apply }` as a clean DSH web plugin.
 */
import React, { useEffect } from 'react'
import { ExternalAgentsView } from './ui/external-view.jsx'
import { ensureStyles, IconAgents, SafeBoundary } from './ui/primitives.jsx'

export const inject = []

const PANEL_KEY = 'fleet'

export function apply(ctx) {
  let layoutService = null

  ctx.inject?.(['layout'], (scope) => {
    layoutService = scope.layout
    scope.effect?.(() => () => {
      if (layoutService === scope.layout) layoutService = null
    }, 'dsh-fleet: layout')
  })

  ctx.inject?.(['slots'], (scope) => {
    function NavEntry({ active, onSelect }) {
      useEffect(() => { ensureStyles() }, [])
      return (
        <button
          type="button"
          className="df-nav-item"
          data-panel-id={PANEL_KEY}
          aria-current={active ? 'page' : undefined}
          title="外部 Agent"
          onClick={() => {
            if (typeof onSelect === 'function') onSelect(PANEL_KEY)
            else layoutService?.selectPanel?.(PANEL_KEY)
          }}
        >
          <IconAgents size={15} />
          <span>外部 Agent</span>
        </button>
      )
    }

    function MainPanel() {
      return (
        <SafeBoundary>
          <ExternalAgentsView />
        </SafeBoundary>
      )
    }

    scope.effect?.(() => scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_KEY,
      order: 25,
    }, NavEntry)), 'dsh-fleet: nav')

    scope.effect?.(() => scope.slots.inject('main', () => scope.slots.register({
      name: 'main',
      key: PANEL_KEY,
    }, MainPanel)), 'dsh-fleet: main')
  })
}
