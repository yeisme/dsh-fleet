import { domainMethods } from './_factory.js'

/** cicd domain facade. */
export function createCicdDomain(adapter) {
  return domainMethods(adapter, ['getCiCd', 'getCiCdLogs', 'rerunCiCd', 'getCiCdTools', 'probeToolchain'])
}
