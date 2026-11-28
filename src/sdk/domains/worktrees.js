import { domainMethods } from './_factory.js'

/** worktrees domain facade. */
export function createWorktreesDomain(adapter) {
  return domainMethods(adapter, ['getWorktrees', 'createWorktree', 'removeWorktree'])
}
