import { domainMethods } from './_factory.js'

/** files domain facade. */
export function createFilesDomain(adapter) {
  return domainMethods(adapter, ['resolveFile', 'getFilePreview', 'getFileRawUrl', 'getFileTree'])
}
