const READ_TOOLS = new Set(['read', 'cat', 'view', 'readfile'])
const SEARCH_TOOLS = new Set(['grep', 'rg', 'glob', 'find', 'search', 'web_search'])
const LIST_TOOLS = new Set(['ls', 'tree', 'list'])
const FETCH_TOOLS = new Set(['fetch', 'webfetch'])
const SAFE_BASH = /^(?:ls|cat|head|tail|wc|stat|file|pwd|rg|grep|find|tree|sed)(?:\s|$)/
const GIT_READ = /^git\s+(?:status|log|diff|show|branch)(?:\s|$)/
export function classifyToolStep(step = {}) {
  const name = String(step.tool || step.name || step.verb || '').trim().toLowerCase()
  const command = String(step.command || step.input || step.object || '').trim()
  if (step.error || step.failed || step.exitCode > 0 || step.approval || step.write || step.edit || step.role === 'user' || step.role === 'assistant' || step.subagent || step.plan) return null
  if (READ_TOOLS.has(name)) return 'read'
  if (SEARCH_TOOLS.has(name)) return 'search'
  if (LIST_TOOLS.has(name)) return 'list'
  if (FETCH_TOOLS.has(name)) return 'fetch'
  if (name === 'bash' || name === 'shell' || name === 'terminal') {
    if (!command || /(?:>|>>|2>|\||&&|;|\btee\b|\$\(|`)/.test(command)) return null
    if (SAFE_BASH.test(command)) return 'read'
    if (GIT_READ.test(command)) return 'read'
  }
  return null
}
export const TOOL_KIND_TABLE = Object.freeze({ read: READ_TOOLS, search: SEARCH_TOOLS, list: LIST_TOOLS, fetch: FETCH_TOOLS })
