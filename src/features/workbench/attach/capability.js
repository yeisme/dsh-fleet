export function attachCapability(capabilities = {}) {
  return capabilities?.pty?.agentAttach === true || capabilities?.['pty.agentAttach'] === true
}
