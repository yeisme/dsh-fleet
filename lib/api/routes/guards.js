/**
 * V23 Unified Approval & Elicitation Inbox + Guard Policy HTTP Routes (`lib/api/routes/guards.js`).
 */
import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { createGuardEngine } from '../../fleet/guard-engine.js'

export const domain = 'guards'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function resolveWritePolicy(deps = {}) {
  const fromService = deps.service?.state?.()?.policy?.write
  if (typeof fromService === 'string') return fromService
  const rawPolicy = typeof deps.policy === 'function' ? deps.policy() : deps.policy
  if (typeof rawPolicy === 'string') return rawPolicy
  if (isPlainObject(rawPolicy) && typeof rawPolicy.write === 'string') return rawPolicy.write
  return 'all'
}

function assertWritable(deps, message = '当前写策略为只读锁定，无法修改护栏策略或执行收件箱处置') {
  if (resolveWritePolicy(deps) === 'read-only') {
    throw new ApiError(403, 'policy-denied', message)
  }
}

function collectPanes(deps = {}) {
  const out = []
  const seen = new Set()
  const push = (pane) => {
    if (!isPlainObject(pane)) return
    const id = String(pane.id ?? pane.paneId ?? '').trim()
    if (!id || seen.has(id)) return
    seen.add(id)
    out.push(pane)
  }
  try {
    for (const p of deps.service?.state?.()?.panes ?? []) push(p)
  } catch { /* ignore */ }
  try {
    for (const p of deps.dshNative?.listPanes?.() ?? []) push(p)
  } catch { /* ignore */ }
  try {
    const snap = deps.state?.snapshot?.panes ?? deps.state?.getSnapshot?.()?.panes
    if (Array.isArray(snap)) {
      for (const p of snap) push(p)
    }
  } catch { /* ignore */ }
  return out
}

async function collectTeams(deps = {}) {
  try {
    const snap = await Promise.resolve(deps.teams?.snapshot?.())
    return Array.isArray(snap?.teams) ? snap.teams : []
  } catch {
    return []
  }
}

async function collectBots(deps = {}) {
  const provider = deps.botProvider
  if (!provider || typeof provider.listBots !== 'function') return []
  let bots = []
  try {
    const listed = await Promise.resolve(provider.listBots())
    bots = Array.isArray(listed) ? listed : []
  } catch {
    return []
  }
  const enriched = []
  for (const bot of bots) {
    if (!isPlainObject(bot)) continue
    const botId = String(bot.id ?? bot.botId ?? '').trim()
    if (!botId) continue
    if (Array.isArray(bot.frames) || Array.isArray(bot.pendingCards) || Array.isArray(bot.cards)) {
      enriched.push(bot)
      continue
    }
    let frames = []
    if (typeof provider.getBotFrames === 'function') {
      try {
        const res = await Promise.resolve(provider.getBotFrames(botId, { limit: 30 }))
        frames = Array.isArray(res?.frames) ? res.frames : (Array.isArray(res) ? res : [])
      } catch {
        frames = []
      }
    }
    enriched.push({ ...bot, frames })
  }
  return enriched
}

async function collectConflicts(deps = {}) {
  try {
    if (typeof deps.getConflicts === 'function') {
      const res = await Promise.resolve(deps.getConflicts())
      return Array.isArray(res?.conflicts) ? res.conflicts : (Array.isArray(res) ? res : [])
    }
    if (Array.isArray(deps.conflicts)) return deps.conflicts
  } catch { /* ignore */ }
  return []
}

async function collectAnomalies(deps = {}) {
  try {
    if (typeof deps.getAnomalies === 'function') {
      const res = await Promise.resolve(deps.getAnomalies())
      return Array.isArray(res?.anomalies) ? res.anomalies : (Array.isArray(res) ? res : [])
    }
    if (Array.isArray(deps.anomalies)) return deps.anomalies
  } catch { /* ignore */ }
  return []
}

async function buildInboxPayload(guardEngine, deps) {
  const [panes, teams, bots, conflicts, anomalies] = await Promise.all([
    Promise.resolve(collectPanes(deps)),
    collectTeams(deps),
    collectBots(deps),
    collectConflicts(deps),
    collectAnomalies(deps),
  ])
  return guardEngine.buildUnifiedInbox({
    panes,
    teams,
    bots,
    conflicts,
    anomalies,
    now: Date.now(),
  })
}

export function createGuardRoutes(deps = {}) {
  const guardEngine = deps.guardEngine ?? createGuardEngine({ guardsPath: deps.guardsPath })

  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/inbox',
      handler: async () => buildInboxPayload(guardEngine, deps),
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/inbox/resolve',
      body: { schema: isPlainObject },
      handler: async ({ body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法处理收件箱条目')
        if (body.batchLowRisk === true) {
          const inbox = await buildInboxPayload(guardEngine, deps)
          return guardEngine.batchResolveLowRisk(inbox.items, deps, {
            actor: typeof body.actor === 'string' ? body.actor : 'user',
          })
        }

        let targetItem = isPlainObject(body.item) ? body.item : null
        if (!targetItem && typeof body.id === 'string' && body.id.trim()) {
          const inbox = await buildInboxPayload(guardEngine, deps)
          targetItem = inbox.items.find((entry) => entry.id === body.id.trim()) ?? null
        }
        if (!targetItem) {
          throw new ApiError(404, 'not-found', '未找到对应的收件箱待处理条目')
        }

        const res = await guardEngine.resolveInboxItem(targetItem, {
          action: body.action ?? 'approve',
          answer: body.answer ?? null,
          content: body.content ?? null,
          actionId: body.actionId ?? null,
          actor: typeof body.actor === 'string' ? body.actor : 'user',
        }, deps)
        if (!res.ok) {
          const status = res.reason === 'invalid-request' || res.reason === 'invalid-action' ? 400 : 503
          throw new ApiError(status, res.reason || 'resolve-failed', res.message || '处理收件箱条目失败')
        }
        return res
      },
    }),
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/guards/policy',
      handler: () => ({
        ok: true,
        policy: guardEngine.getPolicy(),
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/guards/policy',
      body: { schema: isPlainObject },
      handler: async ({ body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法保存护栏策略')
        const patch = isPlainObject(body.policy) ? body.policy : body
        const policy = await guardEngine.savePolicy(patch)
        return { ok: true, policy }
      },
    }),
  ]
}

export function registerRoutes(deps = {}) {
  return createGuardRoutes(deps)
}
