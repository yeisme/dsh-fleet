/** Deterministic canned data for the connections hub machines section. */
export const MachinesFixture = Object.freeze({
  ok: true, domain: 'machines',
  machines: [{ label: 'demo-host', target: 'dev@example.invalid', status: 'connected', reachable: true, fleetEnabled: true, readOnly: false, transport: 'mux', pool: { mode: 'mux', master: 'ready', inFlight: 1, limit: 3, backoffMs: 0 }, parity: { transcript: 'parity', metrics: 'parity', git: 'degraded', files: 'unknown', worktree: 'unsupported' }, rttMs: 42 }],
  sessions: [{ key: 'local:default', label: '本机 default', status: 'ready', version: '0.9.5', protocol: 22, socket: '~/.config/herdr/sessions/default.sock', workspaceCount: 1, tabCount: 2, paneCount: 4, agentCount: 3, included: true, capabilities: ['snapshot', 'stream'] }],
})
export default MachinesFixture
