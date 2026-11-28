import { domainMethods } from './_factory.js'

/** files domain facade. */
export function createFilesDomain(adapter) {
  return domainMethods(adapter, ['listFiles', 'resolveFile', 'getFilePreview', 'getFileRawUrl', 'getFileTree'])
}
