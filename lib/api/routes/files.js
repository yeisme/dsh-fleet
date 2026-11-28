import { defineRoute } from '../router.js'
export const domain = 'files'
export function registerRoutes(deps = {}) { return [defineRoute({ method: 'GET', path: '/plugin/fleet/files', handler: async ({ url }) => deps.dataPlane?.files?.({ path: url.searchParams.get('path') }) ?? { ok: true, files: [] } })] }
