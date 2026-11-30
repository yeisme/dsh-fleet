import { domainMethods } from './_factory.js'

/** pty domain facade. */
export function createPtyDomain(adapter) {
  const domain = domainMethods(adapter, ['ptyOpen', 'subscribePty', 'ptyInput', 'ptyResize', 'ptyClose'])
  domain.ptyWrite = (...args) => {
    const method = adapter?.ptyWrite ?? adapter?.ptyInput
    if (typeof method !== 'function') return Promise.resolve({ ok: false, status: 501, reason: 'unsupported', message: 'ptyWrite is unavailable' })
    return method.apply(adapter, args)
  }
  return domain
}
