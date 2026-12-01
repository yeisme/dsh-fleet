import { domainMethods } from './_factory.js'

/** Cross-worktree conflict radar domain facade. */
export function createConflictsDomain(adapter) {
  return domainMethods(adapter, ['getConflicts'])
}
