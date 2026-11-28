const INTERCEPTED = new Set(['fleet', 'handoff', 'spawn', 'compact'])

export function parseCommand(value) {
  const text = String(value ?? '')
  if (text.startsWith('//')) return { intercepted: false, value: text.slice(1), escaped: true }
  const match = text.match(/^\/([a-z][\w-]*)(?:\s+(.+))?$/i)
  if (!match) return { intercepted: false, value: text }
  const command = match[1].toLowerCase()
  return { intercepted: INTERCEPTED.has(command), command, args: match[2] ?? '', value: text }
}

export function interceptCommand(value, { supportedKinds = [], agentKind = null } = {}) {
  const parsed = parseCommand(value)
  if (!parsed.intercepted) return parsed
  if (parsed.command === 'spawn') {
    const kind = parsed.args.trim().split(/\s+/)[0] || null
    if (kind && supportedKinds.length > 0 && !supportedKinds.includes(kind)) return { ...parsed, disabled: true, reason: 'unsupported-kind' }
  }
  if (parsed.command === 'compact' && agentKind && !['agy', 'antigravity', 'claude', 'codex', 'pi'].includes(agentKind)) return { ...parsed, disabled: true, reason: 'agent-does-not-support-compact' }
  return parsed
}

export async function sendWithRevision(send, payload) {
  const result = await send(payload)
  if (result?.status === 409 && (result.reason === 'screen-changed' || result.error === 'screen-changed')) return { ...result, ok: false, needsConfirmation: true, retried: false, message: '屏幕已变化，请确认后重发' }
  return result
}

export { INTERCEPTED }
