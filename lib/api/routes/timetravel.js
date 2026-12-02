/**
 * V20 Time-Travel, Checkpoint & Dual Trajectory Diff HTTP Routes (`lib/api/routes/timetravel.js`).
 *
 * Follows the exact `defineRoute` pattern used across `lib/api/routes/*.js`.
 */
import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { compareTrajectories } from '../../fleet/trajectory-diff.js'
import { parseStructuredGitDiff } from '../../fleet/checkpoint-engine.js'
import { createTimeTravelModule } from '../../app/modules/timetravel.js'

export const domain = 'timetravel'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function resolveWritePolicy(deps = {}) {
  const fromService = deps.service?.state?.()?.policy?.write
  if (typeof fromService === 'string') return fromService
  const rawPolicy = typeof deps.policy === 'function' ? deps.policy() : deps.policy
  if (typeof rawPolicy === 'string') return rawPolicy
  if (isPlainObject(rawPolicy) && typeof rawPolicy.write === 'string') return rawPolicy.write
  return 'all'
}

function assertWritable(deps, message = '当前写策略为只读锁定，无法执行时间旅行写操作') {
  if (resolveWritePolicy(deps) === 'read-only') {
    throw new ApiError(403, 'policy-denied', message)
  }
}

function parseQueryLimit(url, fallback = 50, max = 200) {
  const raw = url?.searchParams?.get('limit')
  if (raw === null || raw === undefined || raw === '') return fallback
  if (!/^\d+$/.test(raw)) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  return Math.min(value, max)
}

function throwForFailure(result, fallbackMessage) {
  const reason = nonEmpty(result?.reason) ?? nonEmpty(result?.error) ?? 'timetravel-error'
  const message = nonEmpty(result?.message) ?? fallbackMessage
  const detail = isPlainObject(result?.detail) ? { detail: result.detail } : {}
  if (Number.isInteger(result?.status) && result.status >= 400 && result.status < 600) {
    throw new ApiError(result.status, reason, message, detail)
  }
  if (reason === 'policy-denied') throw new ApiError(403, reason, message, detail)
  if (reason === 'checkpoint-not-found' || reason === 'target-not-found' || reason === 'session-not-found' || reason === 'not-found') {
    throw new ApiError(404, reason, message, detail)
  }
  if (reason === 'confirm-required' || reason === 'invalid-request' || reason === 'invalid-cwd' || reason === 'not-git-checkpoint' || reason === 'invalid-tree-sha') {
    throw new ApiError(400, reason, message, detail)
  }
  if (reason === 'timetravel-unavailable') throw new ApiError(503, reason, message, detail)
  throw new ApiError(400, reason, message, detail)
}

export function createTimeTravelRoutes(deps = {}) {
  let fallbackModule = null
  const getModule = () => {
    if (deps.timetravel) return deps.timetravel
    if (!fallbackModule) fallbackModule = createTimeTravelModule(deps)
    return fallbackModule
  }

  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/checkpoints',
      handler: async ({ url } = {}) => {
        const mod = getModule()
        const query = {
          sessionId: nonEmpty(url?.searchParams?.get('sessionId')),
          paneId: nonEmpty(url?.searchParams?.get('paneId')),
          cwd: nonEmpty(url?.searchParams?.get('cwd')),
          limit: parseQueryLimit(url, 50, 200),
        }
        const res = await mod.listCheckpoints(query)
        if (Array.isArray(res)) {
          return { ok: true, checkpoints: res, count: res.length }
        }
        const checkpoints = Array.isArray(res?.checkpoints) ? res.checkpoints : []
        return { ok: true, checkpoints, count: checkpoints.length }
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/checkpoints',
      body: { schema: isPlainObject },
      handler: async ({ body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法创建 Git 快照')
        const mod = getModule()
        if (!mod || typeof mod.createCheckpoint !== 'function') {
          throw new ApiError(503, 'timetravel-unavailable', 'timetravel module is unavailable')
        }
        const res = await mod.createCheckpoint(body)
        if (!res?.ok) throwForFailure(res, '创建快照失败')
        return res
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/checkpoints/:id/diff',
      handler: async ({ params, url }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'checkpoint id is required')
        const mod = getModule()
        if (!mod || typeof mod.diffCheckpoint !== 'function') {
          throw new ApiError(503, 'timetravel-unavailable', 'timetravel module is unavailable')
        }
        const against = nonEmpty(url?.searchParams?.get('against')) ?? 'working-tree'
        const res = await mod.diffCheckpoint(id, { against })
        if (!res?.ok) throwForFailure(res, '计算快照 Diff 失败')
        if (!Array.isArray(res.structuredFiles)) {
          return { ...res, structuredFiles: parseStructuredGitDiff(res.diff ?? '') }
        }
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/checkpoints/:id/restore',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ params, body }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'checkpoint id is required')
        assertWritable(deps, '当前写策略为只读锁定，无法回滚快照')
        const mod = getModule()
        if (!mod || typeof mod.restoreCheckpoint !== 'function') {
          throw new ApiError(503, 'timetravel-unavailable', 'timetravel module is unavailable')
        }
        const res = await mod.restoreCheckpoint(id, body)
        if (!res?.ok) throwForFailure(res, '回滚快照失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/trajectories/fork',
      body: {
        schema: (b) => isPlainObject(b) && (nonEmpty(b.sessionId) !== null || nonEmpty(b.paneId) !== null),
      },
      handler: async ({ body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法分叉会话')
        const mod = getModule()
        if (!mod || typeof mod.forkSessionAtStep !== 'function') {
          throw new ApiError(503, 'timetravel-unavailable', 'timetravel module is unavailable')
        }
        const res = await mod.forkSessionAtStep(body)
        if (!res?.ok) throwForFailure(res, '分叉会话失败')
        return res
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/trajectories/compare',
      handler: async ({ url }) => {
        const left = nonEmpty(url?.searchParams?.get('left'))
          ?? nonEmpty(url?.searchParams?.get('leftSessionId'))
        const right = nonEmpty(url?.searchParams?.get('right'))
          ?? nonEmpty(url?.searchParams?.get('rightSessionId'))
        if (!left || !right) {
          throw new ApiError(400, 'invalid-request', 'left and right session ids are required')
        }
        const mod = getModule()
        if (!mod || typeof mod.compareSessions !== 'function') {
          throw new ApiError(503, 'timetravel-unavailable', 'timetravel module is unavailable')
        }
        const res = await mod.compareSessions(left, right)
        if (!res?.ok) throwForFailure(res, '对比轨迹失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/trajectories/compare',
      body: { schema: isPlainObject },
      handler: async ({ body }) => {
        if (isPlainObject(body.leftTrack) && isPlainObject(body.rightTrack)) {
          return compareTrajectories(body.leftTrack, body.rightTrack)
        }
        const left = nonEmpty(body.leftSessionId) ?? nonEmpty(body.left)
        const right = nonEmpty(body.rightSessionId) ?? nonEmpty(body.right)
        if (!left || !right) {
          throw new ApiError(400, 'invalid-request', 'leftSessionId and rightSessionId are required')
        }
        const mod = getModule()
        if (!mod || typeof mod.compareSessions !== 'function') {
          throw new ApiError(503, 'timetravel-unavailable', 'timetravel module is unavailable')
        }
        const res = await mod.compareSessions(left, right)
        if (!res?.ok) throwForFailure(res, '对比轨迹失败')
        return res
      },
    }),
  ]
}

export function registerRoutes(deps = {}) {
  return createTimeTravelRoutes(deps)
}
