import { domainMethods } from './_factory.js'

/** diagnostics domain facade (runtime cache/scheduler observability and cache clear). */
export function createDiagnosticsDomain(adapter) {
  return domainMethods(adapter, ['getDiagnostics', 'clearCache'])
}
