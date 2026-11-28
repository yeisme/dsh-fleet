import { domainMethods } from './_factory.js'

/** Sessions domain facade. The adapter owns transport and route details. */
export function createSessionsDomain(adapter) {
  const methods = domainMethods(adapter, [
    'getSessions', 'searchSessions', 'resumeSession', 'forkSession', 'deleteSession',
  ])
  const route = async (path, init = {}) => {
    if (typeof adapter?._json !== 'function' || !adapter?.baseUrl) return { ok: false, status: 501, reason: 'unsupported', message: path }
    return adapter._json(`${adapter.baseUrl}/sessions${path}`, init)
  }
  const query = (values = {}) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
    const encoded = params.toString()
    return encoded ? '?' + encoded : ''
  }
  return {
    ...methods,
    getArchive: (options = {}) => typeof adapter?.getSessions === 'function' ? adapter.getSessions(options) : route(query({ archived: 1, cursor: options.cursor, limit: options.limit ?? SESSION_QUERY_PAGE_SIZE })),
    search: (options = {}) => typeof adapter?.searchSessions === 'function' ? adapter.searchSessions(options) : route('/search' + query({ q: options.q, cursor: options.cursor, limit: options.limit ?? SESSION_QUERY_PAGE_SIZE, agent: options.agent, project: options.project, host: options.host, since: options.since })),
    resume: (id, body = {}) => typeof adapter?.resumeSession === 'function' ? adapter.resumeSession(id, body) : route('/' + encodeURIComponent(id) + '/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    fork: (id, body = {}) => typeof adapter?.forkSession === 'function' ? adapter.forkSession(id, body) : route('/' + encodeURIComponent(id) + '/fork', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    remove: (id) => typeof adapter?.deleteSession === 'function' ? adapter.deleteSession(id) : route('/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) }),
  }
}

export const SESSION_QUERY_PAGE_SIZE = 50
export const SESSION_SEARCH_DEBOUNCE_MS = 120
export const SESSION_ACTIONS = Object.freeze(['locate', 'resume', 'fork', 'delete'])
