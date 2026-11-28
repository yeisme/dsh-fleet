import { join } from 'node:path'
import { homedir } from 'node:os'
import { createMemoryStore } from '../../memory/db.js'

export function createMemoryModule(options = {}) {
  const store = options.store && typeof options.store.dispose === 'function' && typeof options.store.archiveSession === 'function'
    ? options.store
    : createMemoryStore({ file: options.file ?? join(homedir(), '.dsh', 'fleet', 'fleet.db') })
  return Object.freeze({ name: 'memory', ...options, store, capabilities: store.capabilities, dispose: () => store.dispose() })
}
