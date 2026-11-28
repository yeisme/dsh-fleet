/** Create a stable domain facade over an adapter without adding transport logic. */
export function domainMethods(adapter, names) {
  return Object.fromEntries(names.map((name) => [name, (...args) => {
    const method = adapter?.[name]
    if (typeof method !== 'function') return Promise.resolve({ ok: false, status: 501, reason: 'unsupported', message: name + ' is unavailable' })
    return method.apply(adapter, args)
  }]))
}
