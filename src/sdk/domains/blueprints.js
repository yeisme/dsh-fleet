import { domainMethods } from './_factory.js'

/** blueprints domain facade. */
export function createBlueprintsDomain(adapter) {
  return domainMethods(adapter, ['getBlueprints', 'createBlueprint', 'updateBlueprint', 'deleteBlueprint', 'applyBlueprint', 'importBlueprint', 'exportBlueprint'])
}
