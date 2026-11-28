import { domainMethods } from './_factory.js'

/** stream domain facade. */
export function createStreamDomain(adapter) {
  return domainMethods(adapter, ['connect', 'disconnect', 'subscribe', 'start', 'stop'])
}
