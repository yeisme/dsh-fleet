const ERROR_KEYS = new Set(['error', 'transportError', 'stderr'])
const SECRET_RE = /\b(Bearer\s+|token|secret|password|passwd|api[_-]?key|access[_-]?key|authorization|cookie)(?:["']?\s*[:=]\s*["']?|\s+)[^\s"',;}]+/gi
const URL_RE = /https?:\/\/[^\s<>'")]+/gi
const HOME_RE = /(?:\/Users\/|\/home\/|\/private\/var\/)[^\s"'<>]+/g

export function sanitizePublicError(value, fallback = 'Request failed') {
  let text = String(value ?? '').trim()
  if (!text) return fallback
  text = text.replace(SECRET_RE, '$1[redacted]').replace(URL_RE, '[url]').replace(HOME_RE, '[path]')
  return text.slice(0, 600) || fallback
}

function sanitizeValue(value, key = '') {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, key))
  if (!value || typeof value !== 'object') {
    if (!ERROR_KEYS.has(key) || value === null || value === undefined || String(value).trim() === '') return value
    return sanitizePublicError(value)
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeValue(v, k)]))
}

export function sanitizePublicPayload(payload) {
  return sanitizeValue(payload)
}
