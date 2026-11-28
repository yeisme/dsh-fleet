import { domainMethods } from './_factory.js'

/** capabilities domain facade. */
export function createCapabilitiesDomain(adapter) {
  return domainMethods(adapter, ['getCapabilities'])
}
