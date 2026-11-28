import { domainMethods } from './_factory.js'

/** policy domain facade. */
export function createPolicyDomain(adapter) {
  return domainMethods(adapter, ['setPolicy', 'getGuardrails', 'saveGuardrails', 'auditGuardrails', 'runGate'])
}
