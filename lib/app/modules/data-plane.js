import { LocalDataPlane } from '../../data-plane/local.js'
import { SshDataPlane } from '../../data-plane/ssh.js'
import { RemoteExecPool } from '../../data-plane/remote-exec.js'

export class MachineResolver {
  constructor({ local = new LocalDataPlane(), resolveMachine = null, pool = new RemoteExecPool() } = {}) { this.local = local; this.resolveMachine = resolveMachine; this.pool = pool }
  forPane(pane = {}) {
    const machine = pane.machine ?? pane.machineLabel
    if (!machine || machine === 'local') return this.local
    const record = typeof this.resolveMachine === 'function' ? this.resolveMachine(machine) : null
    if (!record || !record.target) return { kind: 'unsupported', error: 'remote-unsupported', status: 409 }
    return new SshDataPlane({ target: record.target, pool: this.pool, client: record.client })
  }
}
export function createDataPlaneModule(options = {}) {
  const pool = options.pool ?? new RemoteExecPool(options.remoteExec)
  const resolver = options.machineResolver ?? new MachineResolver({ local: options.local, resolveMachine: options.resolveMachine, pool })
  return Object.freeze({ name: 'data-plane', pool, resolver, forPane: (pane) => resolver.forPane(pane), dispose: () => {} })
}
