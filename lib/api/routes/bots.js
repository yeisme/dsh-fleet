export const domain = 'bots'
import crypto from 'node:crypto'
import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function resolveWritePolicy(deps = {}) {
  const fromService = deps.service?.state?.()?.policy?.write
  if (typeof fromService === 'string') return fromService
  const rawPolicy = typeof deps.policy === 'function' ? deps.policy() : deps.policy
  if (typeof rawPolicy === 'string') return rawPolicy
  if (isPlainObject(rawPolicy) && typeof rawPolicy.write === 'string') return rawPolicy.write
  return 'all'
}

function assertWritable(deps, message = '当前写策略为只读锁定，无法向外部 Bot 发送交互操作') {
  if (resolveWritePolicy(deps) === 'read-only') {
    throw new ApiError(403, 'policy-denied', message)
  }
}

function mapProviderError(error, fallbackMessage) {
  if (error instanceof ApiError) return error
  const status = Number.isInteger(error?.status) ? error.status : 400
  const reason = typeof error?.reason === 'string' && error.reason ? error.reason : 'invalid-request'
  // Never echo raw secrets/URLs/tokens in error responses.
  const message = typeof error?.message === 'string' && error.message && !/https?:\/\/|bearer\s+/i.test(error.message)
    ? error.message
    : fallbackMessage
  return new ApiError(status, reason, message)
}

function parseLimit(url) {
  const raw = url?.searchParams?.get('limit')
  if (raw === null || raw === undefined || raw === '') return undefined
  if (!/^\d+$/.test(raw)) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  const val = Number(raw)
  if (!Number.isInteger(val) || val < 1) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  return Math.min(val, 200)
}

export function registerRoutes(deps = {}) {
  const provider = deps.botProvider
  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/bots',
      handler: () => ({ ok: true, bots: provider?.listBots?.() ?? [] }),
    }),
    defineRoute({
      method: 'PATCH',
      path: '/plugin/fleet/bots/:id',
      handler: ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法更新 Bot 配置')
        if (!provider || typeof provider.heartbeat !== 'function') {
          throw new ApiError(503, 'bots-unavailable', 'bots provider is unavailable')
        }
        try {
          return provider.heartbeat(params.id, isPlainObject(body) ? body : {})
        } catch (error) {
          throw mapProviderError(error, '更新 Bot 失败')
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/bots/:id/token',
      policy: { confirm: true },
      handler: ({ params }) => ({ ok: true, id: params.id, token: crypto.randomUUID() }),
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/bots/:id/frames',
      handler: async ({ params, url } = {}) => {
        if (!provider || typeof provider.getBotFrames !== 'function') {
          throw new ApiError(503, 'bots-unavailable', 'bots provider is unavailable')
        }
        const limit = parseLimit(url)
        const before = url?.searchParams?.get('before') ?? undefined
        const after = url?.searchParams?.get('after') ?? undefined
        try {
          return await provider.getBotFrames(params.id, {
            ...(limit !== undefined ? { limit } : {}),
            ...(before ? { before } : {}),
            ...(after ? { after } : {}),
          })
        } catch (error) {
          throw mapProviderError(error, '获取 Bot 对话帧失败')
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/bots/:id/message',
      body: { schema: isPlainObject },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法向外部 Bot 发送消息')
        if (!provider || typeof provider.sendUserMessage !== 'function') {
          throw new ApiError(503, 'bots-unavailable', 'bots provider is unavailable')
        }
        try {
          return await provider.sendUserMessage(params.id, body)
        } catch (error) {
          throw mapProviderError(error, '发送 Bot 消息失败')
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/bots/:id/card-action',
      body: { schema: isPlainObject },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法触发 Bot 卡片动作')
        if (!provider || typeof provider.handleCardAction !== 'function') {
          throw new ApiError(503, 'bots-unavailable', 'bots provider is unavailable')
        }
        try {
          return await provider.handleCardAction(params.id, body)
        } catch (error) {
          throw mapProviderError(error, '处理 Bot 卡片动作失败')
        }
      },
    }),
  ]
}
