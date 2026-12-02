/**
 * V22 Native '/' ACP Slash Command Trigger.
 *
 * Registers an official `inputTriggers` source (`trigger: '/'`,
 * `name: 'fleet-acp-commands'`) that surfaces live `availableCommands` for ACP
 * bridged sessions directly inside DSH's native Lexical composer slash menu.
 */
import { getSharedFleetStore } from '../fleet/store-client.js'
import { rankByNameSafe } from '../ui/dsh-bridge.jsx'
import {
  fetchBridgedAcpRuntime,
  getBridgePane,
  getBridgeSessionDescriptor,
  getRawBindingForSession,
  isAcpBridgeSession,
} from './fleet-bridge-store.js'

function normalizeCommandEntry(entry) {
  if (typeof entry === 'string') {
    const name = entry.replace(/^\/+/, '').trim()
    return name ? { name, description: '', inputHint: '' } : null
  }
  if (!entry || typeof entry !== 'object') return null
  const name = String(entry.name ?? entry.command ?? entry.id ?? '').replace(/^\/+/, '').trim()
  if (!name) return null
  return {
    name,
    description: String(entry.description ?? entry.summary ?? '').trim(),
    inputHint: String(entry.input?.hint ?? entry.inputHint ?? entry.hint ?? '').trim(),
  }
}

function toNormalizedNameSet(existingNames) {
  const set = new Set()
  if (!existingNames) return set
  for (const raw of existingNames) {
    const name = String(raw ?? '').replace(/^\/+/, '').trim().toLowerCase()
    if (name) set.add(name)
  }
  return set
}

/**
 * Pure helper to filter, deduplicate, host-conflict-skip, and rank ACP slash
 * command candidates for DSH's native `/` input trigger.
 *
 * @param {readonly unknown[]} commands
 * @param {string} [query]
 * @param {Iterable<string> | null} [existingNames]
 * @returns {Array<{ name: string, description?: string, hint?: string, section: string, value: string }>}
 */
export function buildAcpSlashCandidates(commands, query = '', existingNames = null) {
  if (!Array.isArray(commands) || commands.length === 0) return []
  const skip = toNormalizedNameSet(existingNames)
  const seen = new Set()
  const normalized = []
  for (const entry of commands) {
    const cmd = normalizeCommandEntry(entry)
    if (!cmd) continue
    const key = cmd.name.toLowerCase()
    if (seen.has(key) || skip.has(key)) continue
    seen.add(key)
    normalized.push(cmd)
  }
  if (normalized.length === 0) return []
  const cleanQuery = String(query ?? '').replace(/^\/+/, '').trim()
  const ranked = cleanQuery ? rankByNameSafe(normalized, cleanQuery) : normalized
  return ranked.map((cmd) => ({
    name: cmd.name,
    ...(cmd.description ? { description: cmd.description } : {}),
    ...(cmd.inputHint ? { hint: cmd.inputHint } : {}),
    section: 'ACP 命令',
    value: cmd.name,
  }))
}

function extractAvailableCommandsForSession(sessionId, { getBinding, getPane }) {
  const binding = getBinding(sessionId)
  const pane = getPane(sessionId)
  const runtime = pane?.runtime ?? binding?.pane?.runtime ?? null
  const raw = pane?.availableCommands
    ?? runtime?.availableCommands
    ?? binding?.availableCommands
    ?? []
  return Array.isArray(raw) ? raw : []
}

function isSessionAcp(sessionId, getBinding) {
  if (!sessionId) return false
  if (isAcpBridgeSession(sessionId)) return true
  const binding = getBinding(sessionId)
  return binding?.engine === 'acp'
}

/**
 * Register the ACP `/` slash command source on `ctx.inputTriggers`.
 * Returns a disposer function.
 *
 * @param {object} ctx
 * @param {object} [overrides] - optional dependency overrides for unit testing
 * @returns {() => void}
 */
export function registerAcpSlashTrigger(ctx, overrides = {}) {
  if (!ctx || typeof ctx !== 'object') return () => {}

  const deps = {
    getBinding: overrides.getBinding ?? ((sid) => getRawBindingForSession(sid) ?? getBridgeSessionDescriptor(sid)),
    getPane: overrides.getPane ?? ((sid) => getBridgePane(sid)),
    fetchRuntime: overrides.fetchRuntime ?? ((sid) => fetchBridgedAcpRuntime(sid)),
    getHostCommandNames: overrides.getHostCommandNames ?? ((scope) => {
      try {
        const list = scope?.commands?.list?.() ?? ctx?.commands?.list?.() ?? []
        return Array.isArray(list) ? list.map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean) : []
      } catch {
        return []
      }
    }),
    subscribeFleet: overrides.subscribeFleet ?? ((listener) => {
      try {
        return getSharedFleetStore().subscribe(listener)
      } catch {
        return () => {}
      }
    }),
  }

  const registerOnService = (inputTriggers, scope) => {
    if (!inputTriggers || typeof inputTriggers.registerSource !== 'function') {
      return () => {}
    }

    const source = {
      trigger: '/',
      name: 'fleet-acp-commands',
      order: 60,
      showGroupTitle: true,
      warm(session) {
        const sid = String(session?.sessionId ?? '').trim()
        if (!isSessionAcp(sid, deps.getBinding)) return
        void Promise.resolve(deps.fetchRuntime(sid)).catch(() => {})
      },
      async candidates(session, req = {}) {
        const sid = String(session?.sessionId ?? '').trim()
        if (!isSessionAcp(sid, deps.getBinding)) return []
        let rawCommands = extractAvailableCommandsForSession(sid, deps)
        if (rawCommands.length === 0 && !req?.signal?.aborted) {
          try {
            await deps.fetchRuntime(sid)
          } catch { /* ignore transient runtime fetch errors */ }
          if (req?.signal?.aborted) return []
          rawCommands = extractAvailableCommandsForSession(sid, deps)
        }
        const hostNames = req?.existingNames ?? deps.getHostCommandNames(scope)
        return buildAcpSlashCandidates(rawCommands, req?.query ?? '', hostNames)
      },
      lexicon(session) {
        const sid = String(session?.sessionId ?? '').trim()
        if (!isSessionAcp(sid, deps.getBinding)) return undefined
        const rawCommands = extractAvailableCommandsForSession(sid, deps)
        if (rawCommands.length === 0) return undefined
        return buildAcpSlashCandidates(rawCommands, '', deps.getHostCommandNames(scope)).map((c) => c.name)
      },
      subscribeLexicon(session, listener) {
        const sid = String(session?.sessionId ?? '').trim()
        if (!isSessionAcp(sid, deps.getBinding)) return () => {}
        return deps.subscribeFleet(listener)
      },
      onPick(pick) {
        const rawName = pick?.candidate?.value ?? pick?.candidate?.name ?? ''
        const name = String(rawName).replace(/^\/+/, '').trim()
        if (!name) return undefined
        const snippet = `/${name} `
        if (typeof pick?.apply === 'function') {
          pick.apply(snippet)
          return 'handled'
        }
        if (typeof pick?.editor?.insertText === 'function') {
          pick.editor.insertText(snippet)
          return 'handled'
        }
        // Official DSH PickOutcome: replaces the trigger token span in Lexical editor.
        return { text: snippet }
      },
    }

    try {
      const dispose = inputTriggers.registerSource(source)
      return typeof dispose === 'function' ? dispose : () => {}
    } catch {
      return () => {}
    }
  }

  if (typeof ctx.inject === 'function') {
    let unregister = () => {}
    let disposed = false
    const injectDispose = ctx.inject(['inputTriggers'], (scope) => {
      if (disposed) return () => {}
      unregister = registerOnService(scope?.inputTriggers, scope)
      return () => {
        unregister()
        unregister = () => {}
      }
    })
    return () => {
      disposed = true
      try { unregister() } catch { /* ignore */ }
      unregister = () => {}
      if (typeof injectDispose === 'function') {
        try { injectDispose() } catch { /* ignore */ }
      }
    }
  }

  if (ctx.inputTriggers) {
    return registerOnService(ctx.inputTriggers, ctx)
  }

  return () => {}
}
