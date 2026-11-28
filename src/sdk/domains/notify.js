import { domainMethods } from './_factory.js'

/** notify domain facade. */
export function createNotifyDomain(adapter) {
  return domainMethods(adapter, ['listNotifyChannels', 'saveNotifyChannel', 'listNotifyRules', 'saveNotifyRule', 'notify', 'sendNotification', 'sendTestNotification', 'getNotifyLog'])
}
