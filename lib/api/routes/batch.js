import { defineRoute } from '../router.js'
import { executeBatch } from '../../core/orchestrator.js'
export const domain = 'batch'
export function registerRoutes(deps = {}) { return [defineRoute({ method: 'POST', path: '/plugin/fleet/batch', handler: ({ body }) => executeBatch(body, { resolve: id => deps.service?.state?.().panes?.find(p => p.id === id), execute: (target, action, request) => deps.service?.act?.({ ...request, pane: target.id, verb: action }), audit: deps.memory?.store?.recordAudit ?? deps.memory?.recordAudit }) })] }
