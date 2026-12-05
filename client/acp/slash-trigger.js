/**
 * Native `/` slash-command trigger source for ACP sessions (`ctx.inputTriggers`).
 * Surfaces commands advertised via ACP `available_commands_update` ONLY inside bound ACP sessions.
 */
export function installAcpSlashTrigger(ctx, store) {
  try {
    ctx.inject?.(['inputTriggers'], (scope) => {
      const triggers = scope.inputTriggers
      if (!triggers || typeof triggers.registerSource !== 'function') return

      const source = {
        trigger: '/',
        name: 'ACP 命令',
        order: 15,
        async candidates(session, req) {
          const binding = store.getBinding(session?.sessionId)
          if (!binding || !Array.isArray(binding.availableCommands) || binding.availableCommands.length === 0) {
            return []
          }
          const q = String(req?.query || '').trim().toLowerCase()
          return binding.availableCommands
            .filter((cmd) => !q || cmd.name.toLowerCase().includes(q) || (cmd.description || '').toLowerCase().includes(q))
            .map((cmd) => ({
              name: cmd.name,
              label: `/${cmd.name}`,
              description: cmd.description || `${binding.engineLabel} 命令`,
              hint: cmd.inputHint || undefined,
              value: cmd.name,
            }))
        },
        onPick(pick) {
          const name = pick?.candidate?.name || ''
          if (!name) return { kind: 'close' }
          return {
            kind: 'insertText',
            text: `/${name} `,
            replaceSpan: pick.span,
          }
        },
        lexicon(session) {
          const binding = store.getBinding(session?.sessionId)
          if (!binding || !Array.isArray(binding.availableCommands)) return undefined
          return binding.availableCommands.map((c) => c.name)
        },
        subscribeLexicon(_session, listener) {
          return store.subscribe(listener)
        },
      }

      scope.effect?.(() => triggers.registerSource(source), 'dsh-fleet: acp slash trigger')
    })
  } catch {}
}
