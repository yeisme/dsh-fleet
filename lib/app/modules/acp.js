import { AcpProvider } from '../../fleet/providers/acp.js'
export function createAcpModule(options = {}) {
  const enabled = options.acp?.enabled === true || options.enabled === true
  const provider = enabled ? new AcpProvider({ policy: options.policy ?? 'all', log: options.log }) : null
  return Object.freeze({ name: 'acp', enabled, provider, list: () => provider?.listPanes?.() ?? [], dispose: () => provider?.stop?.() })
}
