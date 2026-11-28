import { domainMethods } from './_factory.js'

/** notify domain facade. */
export function createNotifyDomain(adapter) {
  return domainMethods(adapter, ['notify', 'sendNotification'])
}
