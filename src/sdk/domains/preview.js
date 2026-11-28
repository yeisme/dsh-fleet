import { domainMethods } from './_factory.js'

/** preview domain facade. */
export function createPreviewDomain(adapter) {
  return domainMethods(adapter, ['getFilePreview', 'resolveFile'])
}
