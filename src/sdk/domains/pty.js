import { domainMethods } from './_factory.js'

/** pty domain facade. */
export function createPtyDomain(adapter) {
  return domainMethods(adapter, ['ptyOpen', 'subscribePty', 'ptyInput', 'ptyResize', 'ptyClose'])
}
