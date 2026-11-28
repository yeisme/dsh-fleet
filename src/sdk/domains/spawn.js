import { domainMethods } from './_factory.js'

/** spawn domain facade. */
export function createSpawnDomain(adapter) {
  return domainMethods(adapter, ['spawn', 'spawnAgent', 'registerBot'])
}
