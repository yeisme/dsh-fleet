import { domainMethods } from './_factory.js'

/** Git checkpoint time-travel, session step fork, and dual trajectory diff domain facade. */
export function createTimeTravelDomain(adapter) {
  return domainMethods(adapter, [
    'listCheckpoints',
    'createCheckpoint',
    'diffCheckpoint',
    'restoreCheckpoint',
    'forkSessionAtStep',
    'compareTrajectories',
  ])
}
