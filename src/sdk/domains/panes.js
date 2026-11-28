import { domainMethods } from './_factory.js'

/** panes domain facade. */
export function createPanesDomain(adapter) {
  return domainMethods(adapter, ['getState', 'getScreen', 'getFrames', 'act', 'renamePane'])
}
