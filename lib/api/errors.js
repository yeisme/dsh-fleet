export class ApiError extends Error {
  constructor(status, reason, message, details = {}) { super(message); this.name = 'ApiError'; this.status = status; this.reason = reason; Object.assign(this, details) }
}
export const errorResponse = (error) => { const body = { ok: false, reason: error?.reason ?? 'internal', message: error?.message ?? 'internal error' }; for (const key of ['detail', 'code', 'revision']) if (error?.[key] !== undefined) body[key] = error[key]; return body }
export function normalizeError(error) { return error?.status && error?.reason ? error : new ApiError(500, 'internal', 'internal error') }
