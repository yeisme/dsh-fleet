import { domainMethods } from './_factory.js'

/** bots domain facade. */
export function createBotsDomain(adapter) {
  return domainMethods(adapter, ['registerBot'])
}
