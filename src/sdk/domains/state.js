import { domainMethods } from './_factory.js'

/** state domain facade. */
export function createStateDomain(adapter) {
  return domainMethods(adapter, ['getState', 'refresh', 'subscribe', 'reconnect'])
}
