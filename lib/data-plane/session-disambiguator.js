/** Strict pane-to-transcript binding. Ambiguity is surfaced instead of guessed. */
export class SessionDisambiguator {
  #bindings = new Map()
  constructor({ startWindowMs = 5000 } = {}) { this.startWindowMs = startWindowMs }
  invalidate(paneId) { this.#bindings.delete(paneId) }
  bind(paneId, pid, transcript, meta = {}) { if (!paneId || !Number.isInteger(pid) || !transcript) return { sessionConfidence: 'ambiguous', transcript: null }; this.#bindings.set(paneId, { pid, transcript, ...meta }); return { sessionConfidence: 'exact', transcript } }
  resolve(pane, candidates = []) {
    const paneId = pane?.id ?? pane?.paneId
    const pid = Number.isInteger(pane?.pid) ? pane.pid : Number.isInteger(pane?.process_info?.pid) ? pane.process_info.pid : null
    const current = this.#bindings.get(paneId)
    if (current && current.pid !== pid) { this.#bindings.delete(paneId) }
    const explicit = pane?.agentSession?.value ?? pane?.agent_session_id ?? pane?.agent_session?.value ?? pane?.agentSession?.path
    if (explicit) { const found = candidates.find((item) => item.path === explicit || item.id === explicit || item.sessionId === explicit); if (found) return this.bind(paneId, pid, found.path ?? found, { source: 'herdr' }) }
    const byPid = candidates.filter((item) => pid !== null && (item.pid === pid || item.processPid === pid))
    if (byPid.length === 1) return this.bind(paneId, pid, byPid[0].path ?? byPid[0], { source: 'process' })
    const argv = pane?.process_info?.argv ?? pane?.argv
    const cwd = pane?.process_info?.cwd ?? pane?.cwd
    const byProcess = candidates.filter((item) => (!cwd || !item.cwd || item.cwd === cwd) && (!argv || !item.argv || JSON.stringify(item.argv) === JSON.stringify(argv)))
    if (byProcess.length === 1) return this.bind(paneId, pid, byProcess[0].path ?? byProcess[0], { source: 'process' })
    const screen = typeof pane?.screenFingerprint === 'string' ? pane.screenFingerprint : null
    const byScreen = screen ? candidates.filter((item) => item.screenFingerprint === screen) : []
    if (byScreen.length === 1) return this.bind(paneId, pid, byScreen[0].path ?? byScreen[0], { source: 'screen' })
    return { sessionConfidence: 'ambiguous', transcript: null, candidates: candidates.map((item) => item.path ?? item) }
  }
}
export function disambiguateSession(pane, candidates, options) { return new SessionDisambiguator(options).resolve(pane, candidates) }
