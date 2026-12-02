import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { getSessionFrames as readHistorySessionFrames } from '../../fleet/acp-history.js'
import { normalizeAcpEventToFrame } from '../../fleet/providers/acp.js'

export const domain = 'acp'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const canonicalId = (value) => {
  const clean = nonEmpty(value)
  if (!clean) return ''
  return clean.startsWith('acp:') ? clean.slice(4) : clean
}

function resolveWritePolicy(deps = {}, acp = null) {
  const fromService = deps.service?.state?.()?.policy?.write
  if (typeof fromService === 'string') return fromService
  const rawPolicy = typeof deps.policy === 'function' ? deps.policy() : deps.policy
  if (typeof rawPolicy === 'string') return rawPolicy
  if (isPlainObject(rawPolicy) && typeof rawPolicy.write === 'string') return rawPolicy.write
  const fromProvider = acp?.provider?._resolvePolicy?.()?.write
  if (typeof fromProvider === 'string') return fromProvider
  return 'all'
}

function validatePermissionBody(body) {
  if (!isPlainObject(body)) return false
  const hasDecision = nonEmpty(body.decision) !== null
  const hasOptionId = nonEmpty(body.optionId) !== null
  if (!hasDecision && !hasOptionId) return false
  if (body.requestId !== undefined && body.requestId !== null) {
    const validReqId = (typeof body.requestId === 'string' && body.requestId.trim() !== '')
      || (typeof body.requestId === 'number' && Number.isFinite(body.requestId))
    if (!validReqId) return false
  }
  return true
}

function validateConfigBody(body) {
  if (!isPlainObject(body)) return false
  const hasConfigId = nonEmpty(body.configId) !== null
  const hasValue = typeof body.value === 'string'
    ? nonEmpty(body.value) !== null
    : (typeof body.value === 'number' || typeof body.value === 'boolean')
  if (hasConfigId && hasValue) return true
  if (nonEmpty(body.modelId) !== null) return true
  if (nonEmpty(body.modeId) !== null) return true
  if (nonEmpty(body.thoughtLevel) !== null) return true
  if (nonEmpty(body.speed) !== null) return true
  return false
}

function validateElicitationBody(body) {
  if (!isPlainObject(body)) return false
  if (body.action !== undefined && body.action !== null && nonEmpty(body.action) === null) return false
  if (body.requestId !== undefined && body.requestId !== null) {
    const validReqId = (typeof body.requestId === 'string' && body.requestId.trim() !== '')
      || (typeof body.requestId === 'number' && Number.isFinite(body.requestId))
    if (!validReqId) return false
  }
  if (body.content !== undefined && body.content !== null && !isPlainObject(body.content)) return false
  return true
}

function parseFramesLimit(url) {
  const raw = url?.searchParams?.get('limit')
  if (raw === null || raw === undefined || raw === '') return 80
  if (!/^\d+$/.test(raw)) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  return Math.min(value, 200)
}

function mergeSessions(active = [], persisted = []) {
  const persistedByKey = new Map()
  for (const item of Array.isArray(persisted) ? persisted : []) {
    const key = canonicalId(item?.id ?? item?.paneId ?? item?.sessionId)
    if (key) persistedByKey.set(key, item)
  }

  const seen = new Set()
  const merged = []

  for (const item of Array.isArray(active) ? active : []) {
    const rawId = item?.id ?? item?.paneId ?? item?.sessionId
    const key = canonicalId(rawId)
    if (!key) continue
    seen.add(key)
    const meta = persistedByKey.get(key)
    const frameCount = Number.isFinite(meta?.frameCount) ? meta.frameCount : (Number.isFinite(meta?.messageCount) ? meta.messageCount : 0)
    const turnCount = Number.isFinite(meta?.turnCount) ? meta.turnCount : 0
    merged.push({
      ...item,
      running: true,
      persisted: Boolean(meta),
      presetId: item?.presetId ?? meta?.presetId ?? null,
      argv: Array.isArray(item?.argv) && item.argv.length ? item.argv : (Array.isArray(meta?.argv) ? meta.argv : []),
      messageCount: Number.isFinite(meta?.messageCount) ? meta.messageCount : frameCount,
      frameCount,
      turnCount,
      updatedAt: meta?.updatedAt ?? item?.outputAt ?? item?.stateSince ?? null,
      lastSummary: item?.summary || meta?.lastSummary || '',
    })
  }

  for (const item of Array.isArray(persisted) ? persisted : []) {
    const key = canonicalId(item?.id ?? item?.paneId ?? item?.sessionId)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const frameCount = Number.isFinite(item?.frameCount) ? item.frameCount : (Number.isFinite(item?.messageCount) ? item.messageCount : 0)
    const turnCount = Number.isFinite(item?.turnCount) ? item.turnCount : 0
    merged.push({
      ...item,
      running: false,
      persisted: true,
      status: item?.status === 'working' || item?.status === 'blocked' ? 'stopped' : (item?.status || 'stopped'),
      frameCount,
      messageCount: Number.isFinite(item?.messageCount) ? item.messageCount : frameCount,
      turnCount,
    })
  }

  return merged
}

function normalizeFrameList(list) {
  if (!Array.isArray(list)) return []
  const out = []
  let seq = 0
  for (const item of list) {
    seq += 1
    const normalized = normalizeAcpEventToFrame(item, { seq: Number.isInteger(item?.seq) && item.seq > 0 ? item.seq : seq })
    if (normalized) out.push(normalized)
  }
  return out
}

function throwForFailure(result, fallbackMessage) {
  const reason = nonEmpty(result?.reason) ?? nonEmpty(result?.error) ?? 'acp-error'
  const message = nonEmpty(result?.message) ?? fallbackMessage
  const detail = isPlainObject(result?.detail) ? { detail: result.detail } : {}
  if (reason === 'auth-required' || reason === 'auth-failed') throw new ApiError(401, reason, message, detail)
  if (reason === 'policy-denied') throw new ApiError(403, reason, message, detail)
  if (reason === 'unknown-session' || reason === 'session-not-found') throw new ApiError(404, reason, message, detail)
  if (
    reason === 'no-pending-permission'
    || reason === 'permission-expired'
    || reason === 'no-pending-elicitation'
    || reason === 'elicitation-expired'
  ) throw new ApiError(409, reason, message, detail)
  if (reason === 'invalid-permission-decision' || reason === 'invalid-request' || reason === 'missing-command') throw new ApiError(400, reason, message, detail)
  if (reason === 'herdr-error') throw new ApiError(502, reason, message, detail)
  if (reason === 'timeout') throw new ApiError(504, reason, message, detail)
  if (reason === 'cli-not-found' || reason === 'session-offline' || reason === 'herdr-offline' || reason === 'acp-disabled') throw new ApiError(503, reason, message, detail)
  throw new ApiError(400, reason, message, detail)
}

export function registerRoutes(deps = {}) {
  const acp = deps.acp
  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/sessions',
      handler: async () => {
        const active = acp?.list?.() ?? []
        const persisted = acp?.listPersisted?.() ?? []
        const presets = acp?.catalog?.()?.presets ?? []
        return {
          ok: true,
          enabled: acp?.enabled === true,
          sessions: mergeSessions(active, persisted),
          activeSessions: active,
          persisted,
          presets,
          available: presets,
        }
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/presets',
      handler: async ({ url }) => {
        const refresh = url?.searchParams?.get('refresh') === '1' || url?.searchParams?.get('refresh') === 'true'
        const catalog = acp?.catalog?.({ refresh }) ?? { catalog: [], presets: [], profiles: [] }
        return { ok: true, enabled: acp?.enabled === true, catalog: catalog.catalog, presets: catalog.presets, profiles: catalog.profiles }
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/catalog',
      handler: async ({ url }) => {
        const refresh = url?.searchParams?.get('refresh') === '1' || url?.searchParams?.get('refresh') === 'true'
        const catalog = acp?.catalog?.({ refresh }) ?? { catalog: [], presets: [], profiles: [] }
        return { ok: true, enabled: acp?.enabled === true, catalog: catalog.catalog, presets: catalog.presets, profiles: catalog.profiles }
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/remote-sessions',
      handler: async ({ url }) => {
        if (!acp || typeof acp.listRemoteSessions !== 'function') {
          throw new ApiError(501, 'unsupported', 'ACP remote-sessions listing is unavailable')
        }
        const presetId = nonEmpty(url?.searchParams?.get('presetId'))
        const profileId = nonEmpty(url?.searchParams?.get('profileId'))
        const cwd = nonEmpty(url?.searchParams?.get('cwd'))
        const cursor = nonEmpty(url?.searchParams?.get('cursor'))
        const sessionId = nonEmpty(url?.searchParams?.get('sessionId'))
        let result
        try {
          result = await acp.listRemoteSessions({
            ...(presetId ? { presetId } : {}),
            ...(profileId ? { profileId } : {}),
            ...(cwd ? { cwd } : {}),
            ...(cursor ? { cursor } : {}),
            ...(sessionId ? { sessionId } : {}),
          })
        } catch (error) {
          if (error instanceof ApiError) throw error
          if (error?.detail?.authRequired === true) {
            throw new ApiError(
              401,
              'auth-required',
              nonEmpty(error.message) ?? 'ACP Agent 需要先完成鉴权登录',
              { detail: error.detail },
            )
          }
          if (Number.isInteger(error?.status) && nonEmpty(error?.reason)) {
            throw new ApiError(
              error.status,
              error.reason,
              nonEmpty(error.message) ?? '获取远程 ACP 会话列表失败',
              error.detail !== undefined ? { detail: error.detail } : {},
            )
          }
          const code = error?.detail?.code ?? error?.code ?? null
          if (code === 'ENOENT' || code === 'EACCES') {
            throw new ApiError(503, 'cli-not-found', nonEmpty(error?.message) ?? `ACP CLI 不可用 (${code})`, { detail: { code } })
          }
          throw new ApiError(400, nonEmpty(error?.reason) ?? 'acp-list-failed', nonEmpty(error?.message) ?? '获取远程 ACP 会话列表失败')
        }
        if (!result || result.ok === false) {
          throwForFailure(result, '获取远程 ACP 会话列表失败')
        }
        return {
          ok: true,
          supported: Boolean(result.supported),
          sessions: Array.isArray(result.sessions) ? result.sessions : [],
          nextCursor: result.nextCursor ?? null,
          presetId,
          profileId,
        }
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/presets/:id/env',
      handler: async ({ params }) => {
        const presetId = nonEmpty(params?.id)
        if (!presetId) throw new ApiError(400, 'invalid-request', 'ACP preset id is required')
        if (typeof acp?.getPresetEnv !== 'function') {
          throw new ApiError(501, 'unsupported', 'ACP preset env lookup is unavailable')
        }
        const meta = acp.getPresetEnv(presetId)
        return {
          ok: true,
          presetId: meta.presetId ?? presetId,
          configured: Boolean(meta.configured),
          hasEnv: Boolean(meta.hasEnv),
          envKeys: Array.isArray(meta.envKeys) ? meta.envKeys : [],
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/presets/:id/env',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ params, body }) => {
        const presetId = nonEmpty(params?.id)
        if (!presetId) throw new ApiError(400, 'invalid-request', 'ACP preset id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止修改 ACP 预设环境变量')
        }
        if (typeof acp?.savePresetEnv !== 'function') {
          throw new ApiError(501, 'unsupported', 'ACP preset env updates are unavailable')
        }
        if (!isPlainObject(body.env)) {
          throw new ApiError(400, 'invalid-request', 'env must be an object of key-value strings')
        }
        try {
          const saved = acp.savePresetEnv(presetId, body.env, { merge: body.merge === true })
          return {
            ok: true,
            presetId: saved.presetId ?? presetId,
            configured: Boolean(saved.configured),
            hasEnv: Boolean(saved.hasEnv),
            envKeys: Array.isArray(saved.envKeys) ? saved.envKeys : [],
          }
        } catch (error) {
          throw new ApiError(400, 'invalid-request', nonEmpty(error?.message) ?? 'Invalid ACP preset env.')
        }
      },
    }),
    defineRoute({
      method: 'DELETE',
      path: '/plugin/fleet/acp/presets/:id/env',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ params, body }) => {
        const presetId = nonEmpty(params?.id)
        if (!presetId) throw new ApiError(400, 'invalid-request', 'ACP preset id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止删除 ACP 预设环境变量')
        }
        if (typeof acp?.deletePresetEnv !== 'function') {
          throw new ApiError(501, 'unsupported', 'ACP preset env deletion is unavailable')
        }
        try {
          const res = acp.deletePresetEnv(presetId, { keys: Array.isArray(body?.keys) ? body.keys : null })
          return {
            ok: true,
            deleted: Boolean(res?.deleted),
            presetId: res?.presetId ?? presetId,
            configured: Boolean(res?.configured),
            hasEnv: Boolean(res?.hasEnv),
            envKeys: Array.isArray(res?.envKeys) ? res.envKeys : [],
          }
        } catch (error) {
          throw new ApiError(400, 'invalid-request', nonEmpty(error?.message) ?? 'Invalid ACP preset id.')
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/profiles',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ body }) => {
        if (body.action === 'delete') return acp?.deleteProfile?.(body.id) ?? { ok: false, error: 'unsupported' }
        if (
          (body.action === 'preset-env' || (nonEmpty(body.presetId) && isPlainObject(body.env) && !Array.isArray(body.argv)))
          && typeof acp?.savePresetEnv === 'function'
        ) {
          try {
            const saved = acp.savePresetEnv(body.presetId, body.env ?? {}, { merge: body.merge === true })
            return {
              ok: true,
              presetId: saved.presetId,
              configured: Boolean(saved.configured),
              hasEnv: Boolean(saved.hasEnv),
              envKeys: Array.isArray(saved.envKeys) ? saved.envKeys : [],
            }
          } catch (error) {
            throw new ApiError(400, 'invalid-request', nonEmpty(error?.message) ?? 'Invalid ACP preset env.')
          }
        }
        try {
          return { ok: true, profile: acp?.saveProfile?.(body.profile ?? body) }
        } catch (error) {
          throw new ApiError(400, 'invalid-request', nonEmpty(error?.message) ?? 'Invalid ACP profile.')
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ body }) => {
        if (!acp || typeof acp.start !== 'function') {
          throw new ApiError(503, 'acp-disabled', 'ACP 引擎当前不可用')
        }
        let session
        try {
          session = await acp.start(body)
        } catch (error) {
          if (error instanceof ApiError) throw error
          if (error?.detail?.authRequired === true) {
            throw new ApiError(
              401,
              'auth-required',
              nonEmpty(error.message) ?? 'ACP Agent 需要先完成鉴权登录',
              { detail: error.detail },
            )
          }
          if (Number.isInteger(error?.status) && nonEmpty(error?.reason)) {
            throw new ApiError(
              error.status,
              error.reason,
              nonEmpty(error.message) ?? '启动 ACP 会话失败',
              error.detail !== undefined ? { detail: error.detail } : {},
            )
          }
          const code = error?.detail?.code ?? error?.code ?? null
          if (code === 'ENOENT' || code === 'EACCES') {
            throw new ApiError(503, 'cli-not-found', nonEmpty(error?.message) ?? `ACP CLI 不可用 (${code})`, { detail: { code } })
          }
          throw new ApiError(400, nonEmpty(error?.reason) ?? 'acp-start-failed', nonEmpty(error?.message) ?? '启动 ACP 会话失败')
        }
        if (!session || session.ok === false) {
          throwForFailure(session, session?.error === 'acp-disabled' ? 'ACP 引擎当前未启用' : '启动 ACP 会话失败')
        }
        return { ok: true, session }
      },
    }),
    defineRoute({
      method: 'DELETE',
      path: '/plugin/fleet/acp/sessions/:id',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ params }) => {
        const disconnect = typeof acp?.disconnectSession === 'function'
          ? (sessionId) => acp.disconnectSession(sessionId)
          : (typeof acp?.provider?.disconnectSession === 'function'
            ? (sessionId) => acp.provider.disconnectSession(sessionId)
            : null)
        const disconnected = Boolean(disconnect ? await disconnect(params.id) : false)
        if (disconnected && typeof deps.workspaceSync?.reconcile === 'function') {
          void Promise.resolve(deps.workspaceSync.reconcile()).catch(() => {})
        }
        return {
          ok: disconnected,
          disconnected,
          sessionId: params.id,
        }
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/sessions/:id/frames',
      handler: async ({ params, url }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'ACP session id is required')
        const limit = parseFramesLimit(url)
        const historyDir = nonEmpty(acp?.historyDir) ?? undefined

        let frames
        if (typeof acp?.getSessionFrames === 'function') {
          frames = await acp.getSessionFrames(id, { limit, ...(historyDir ? { historyDir } : {}) })
        } else if (typeof acp?.provider?.getSessionFrames === 'function') {
          frames = acp.provider.getSessionFrames(id, { limit, ...(historyDir ? { historyDir } : {}) })
        } else {
          frames = readHistorySessionFrames(id, { limit, ...(historyDir ? { historyDir } : {}), normalize: normalizeAcpEventToFrame })
        }

        const normalized = normalizeFrameList(frames)
        const isLive = Boolean(acp?.provider?._findSession?.(id) || (acp?.list?.() ?? []).some((s) => canonicalId(s?.id) === canonicalId(id)))
        const pendingPermission = acp?.provider?.getPendingPermission?.(id) ?? null
        const pendingElicitation = acp?.provider?.getPendingElicitation?.(id) ?? null
        return {
          ok: true,
          sessionId: id,
          frames: normalized,
          count: normalized.length,
          source: isLive ? 'live' : (normalized.length > 0 ? 'history' : 'none'),
          pendingPermission,
          pendingElicitation,
        }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions/:id/permission',
      body: { schema: validatePermissionBody },
      handler: async ({ params, body }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'ACP session id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止审批 ACP 权限请求')
        }
        const handler = typeof acp?.respondPermission === 'function'
          ? (sessionId, payload) => acp.respondPermission(sessionId, payload)
          : (typeof acp?.provider?.respondPermission === 'function'
            ? (sessionId, payload) => acp.provider.respondPermission(sessionId, payload)
            : null)
        if (!handler) {
          throw new ApiError(501, 'unsupported', 'ACP permission responder is unavailable')
        }
        const result = await handler(id, {
          requestId: body.requestId ?? null,
          optionId: body.optionId ?? null,
          decision: body.decision ?? null,
        })
        if (!result || result.ok === false) {
          throwForFailure(result, '审批 ACP 权限请求失败')
        }
        return { ok: true, resolved: true, ...result }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions/:id/config',
      body: { schema: validateConfigBody },
      handler: async ({ params, body }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'ACP session id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止修改 ACP 会话配置')
        }
        const handler = typeof acp?.setSessionConfig === 'function'
          ? (sessionId, payload) => acp.setSessionConfig(sessionId, payload)
          : (typeof acp?.provider?.setSessionConfig === 'function'
            ? (sessionId, payload) => acp.provider.setSessionConfig(sessionId, payload)
            : null)
        if (!handler) {
          throw new ApiError(501, 'unsupported', 'ACP config updater is unavailable')
        }
        const result = await handler(id, {
          configId: body.configId ?? null,
          value: body.value ?? null,
          modelId: body.modelId ?? null,
          modeId: body.modeId ?? null,
          thoughtLevel: body.thoughtLevel ?? null,
          speed: body.speed ?? null,
        })
        if (!result || result.ok === false) {
          throwForFailure(result, '修改 ACP 会话配置失败')
        }
        return { ok: true, ...result }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions/:id/elicitation',
      body: { schema: validateElicitationBody },
      handler: async ({ params, body }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'ACP session id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止回复 ACP 问答请求')
        }
        const handler = typeof acp?.respondElicitation === 'function'
          ? (sessionId, payload) => acp.respondElicitation(sessionId, payload)
          : (typeof acp?.provider?.respondElicitation === 'function'
            ? (sessionId, payload) => acp.provider.respondElicitation(sessionId, payload)
            : null)
        if (!handler) {
          throw new ApiError(501, 'unsupported', 'ACP elicitation responder is unavailable')
        }
        const result = await handler(id, {
          requestId: body.requestId ?? null,
          action: body.action ?? 'accept',
          content: isPlainObject(body.content) ? body.content : {},
        })
        if (!result || result.ok === false) {
          throwForFailure(result, '回复 ACP 问答请求失败')
        }
        return { ok: true, resolved: true, ...result }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions/:id/authenticate',
      body: { schema: isPlainObject },
      handler: async ({ params, body }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'ACP session id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止执行 ACP 鉴权操作')
        }
        const handler = typeof acp?.authenticateSession === 'function'
          ? (sessionId, payload) => acp.authenticateSession(sessionId, payload)
          : (typeof acp?.provider?.authenticateSession === 'function'
            ? (sessionId, payload) => acp.provider.authenticateSession(sessionId, payload)
            : null)
        if (!handler) {
          throw new ApiError(501, 'unsupported', 'ACP session authentication is unavailable')
        }
        const result = await handler(id, {
          methodId: body.methodId ?? null,
        })
        if (!result || result.ok === false) {
          throwForFailure(result, 'ACP 会话鉴权失败')
        }
        return { ok: true, authenticated: true, ...result }
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions/:id/resume',
      body: { schema: isPlainObject },
      policy: { confirm: true },
      handler: async ({ params, body }) => {
        const id = nonEmpty(params?.id)
        if (!id) throw new ApiError(400, 'invalid-request', 'ACP session id is required')
        if (resolveWritePolicy(deps, acp) === 'read-only') {
          throw new ApiError(403, 'policy-denied', '只读策略下禁止恢复 ACP 会话')
        }

        if (typeof acp?.resumeSession === 'function') {
          const result = await acp.resumeSession(id, body)
          if (!result || result.ok === false) throwForFailure(result, '恢复 ACP 会话失败')
          const frames = normalizeFrameList(result.frames ?? result.history ?? [])
          return { ok: true, resumed: true, ...result, frames }
        }

        if (typeof acp?.resume === 'function') {
          let result
          try {
            result = await acp.resume(id, body)
          } catch (error) {
            const code = error?.detail?.code ?? error?.code ?? null
            const missingCli = code === 'ENOENT' || code === 'EACCES'
            throw new ApiError(
              503,
              missingCli ? 'cli-not-found' : (nonEmpty(error?.reason) ?? 'resume-failed'),
              nonEmpty(error?.message) ?? '无法启动 ACP CLI 以恢复会话',
            )
          }
          if (!result || result.ok === false) throwForFailure(result, '恢复 ACP 会话失败')
          const frames = normalizeFrameList(result.frames ?? result.history ?? [])
          acp?.provider?.hydrateSessionFrames?.(result.session?.id ?? id, frames)
          return { ok: true, resumed: true, session: result.session, frames, history: frames }
        }

        if (typeof acp?.provider?.resumeSession === 'function') {
          const result = await acp.provider.resumeSession(id, body)
          if (!result || result.ok === false) throwForFailure(result, '恢复 ACP 会话失败')
          const frames = normalizeFrameList(result.frames ?? [])
          return { ok: true, resumed: true, ...result, frames }
        }

        throw new ApiError(501, 'unsupported', 'ACP resume is unavailable')
      },
    }),
  ]
}
