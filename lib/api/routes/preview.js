import { defineRoute } from '../router.js'
export const domain = 'preview'
export function registerRoutes(deps = {}) { return [defineRoute({ method: 'GET', path: '/plugin/fleet/preview', handler: async ({ url }) => deps.dataPlane?.files?.({ path: url.searchParams.get('path'), preview: true }) ?? { ok: false, error: 'remote-unsupported' } })] }
