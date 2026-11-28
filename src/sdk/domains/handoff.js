import { domainMethods } from './_factory.js'

/** handoff domain facade. */
export function createHandoffDomain(adapter) {
  return domainMethods(adapter, ['getHandoffs', 'createHandoff', 'acceptHandoff'])
}
