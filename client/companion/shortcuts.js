/**
 * Conflict-free global attention shortcut (`ctx.shortcuts`).
 * Checks candidate bindings via `shortcuts.describeBinding` (avoiding host archive `⌘⇧A` / `⌘⌥A`)
 * and picks the first conflict-free keychord (`⌘⇧J` -> `⌘⇧E` -> `⌘⌥J`).
 */

const CANDIDATE_BINDINGS = [
  { mac: { code: 'KeyJ', meta: true, shift: true }, other: { code: 'KeyJ', control: true, shift: true } },
  { mac: { code: 'KeyE', meta: true, shift: true }, other: { code: 'KeyE', control: true, shift: true } },
  { mac: { code: 'KeyJ', meta: true, alt: true }, other: { code: 'KeyJ', control: true, alt: true } },
]

export function pickFreeBinding(shortcuts) {
  if (!shortcuts || typeof shortcuts.describeBinding !== 'function') {
    return CANDIDATE_BINDINGS[0]
  }
  const isMac = shortcuts.platform === 'mac' || shortcuts.platform === 'darwin'
  for (const cand of CANDIDATE_BINDINGS) {
    try {
      const probe = isMac ? cand.mac : cand.other
      const res = shortcuts.describeBinding(probe)
      if (!res?.issue && (!Array.isArray(res?.conflicts) || res.conflicts.length === 0)) {
        return cand
      }
    } catch {}
  }
  return null
}

export function installFleetShortcut(ctx, onTrigger) {
  try {
    ctx.inject?.(['shortcuts'], (scope) => {
      const shortcuts = scope.shortcuts
      if (!shortcuts || typeof shortcuts.register !== 'function') return

      const chosen = pickFreeBinding(shortcuts)
      if (!chosen) return

      scope.effect?.(() => shortcuts.register({
        id: 'dsh-fleet.attention',
        label: () => '打开外部 Agent 收件箱 / 待确认项',
        aliases: ['fleet', 'agent inbox', '外部 agent'],
        defaults: {
          mac: chosen.mac,
          windows: chosen.other,
          linux: chosen.other,
        },
        regions: ['page', 'editable'],
        modals: [],
        resolve() {
          return {
            status: 'handled',
            run() {
              onTrigger?.()
            },
          }
        },
      }), 'dsh-fleet: attention shortcut')
    })
  } catch {}
}
