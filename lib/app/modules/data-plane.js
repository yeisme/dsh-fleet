import { LocalDataPlane } from '../../data-plane/local.js'
import { SshDataPlane } from '../../data-plane/ssh.js'
import { RemoteExecPool } from '../../data-plane/remote-exec.js'

export class MachineResolver {
  constructor({ local = new LocalDataPlane(), resolveMachine = null, pool = new RemoteExecPool(), mux = null, remoteCache = null } = {}) { this.local = local; this.resolveMachine = resolveMachine; this.pool = pool; this.mux = mux; this.remoteCache = remoteCache }
  forPane(pane = {}) {
    const machine = pane.machine ?? pane.machineLabel
    if (!machine || machine === 'local') return this.local
    const record = typeof this.resolveMachine === 'function' ? this.resolveMachine(machine) : null
    if (!record || !record.target) return { kind: 'unsupported', error: 'remote-unsupported', status: 409 }
    return new SshDataPlane({ target: record.target, pool: this.pool, client: record.client })
  }
}
export function createDataPlaneModule(options = {}) {
  const pool = options.pool ?? new RemoteExecPool({ ...(options.remoteExec ?? {}), mux: options.sshMux, remoteCache: options.remoteCache })
  const resolver = options.machineResolver ?? new MachineResolver({ local: options.local, resolveMachine: options.resolveMachine, pool, mux: options.sshMux, remoteCache: options.remoteCache })
  return Object.freeze({ name: 'data-plane', pool, resolver, mux: options.sshMux ?? pool.mux, remoteCache: options.remoteCache ?? pool.cache, forPane: (pane) => resolver.forPane(pane), dispose: () => {} })
}
