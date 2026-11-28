import { domainMethods } from './_factory.js'

/** sessions domain facade. */
export function createSessionsDomain(adapter) {
  return domainMethods(adapter, ['getSessions', 'searchSessions', 'resumeSession', 'forkSession'])
}
