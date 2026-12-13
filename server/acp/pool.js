/**
 * Warm persistent ACP process pool (`${presetId}::${canonicalCwd}`) + per-preset catalog cache.
 * Max 4 warm processes (LRU eviction), 10-min idle TTL eviction, auto-cleanup on exit/dispose,
 * and `<dataDir>/catalog-cache.json` persistence for <1ms UI engine switches.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { AcpClient } from './client.js'

const DEFAULT_MAX_PROCESSES = 4
const DEFAULT_IDLE_TTL_MS = 10 * 60 * 1000

export function canonicalizeCwd(cwd) {
  const raw = cwd ? path.resolve(String(cwd)) : process.cwd()
  try { return fs.realpathSync(raw) } catch { return raw }
}

export function isAuthError(err) {
  const msg = String(err?.message ?? err ?? '').toLowerCase()
  return err?.code === -32000 || /auth|login|api key|unauthorized/.test(msg)
}

export function isSessionNotFoundOrUnsupported(err) {
  const msg = String(err?.message ?? err ?? '').toLowerCase()
  return err?.code === -32601 || err?.code === -32602 || /not found|unknown session|does not exist|not supported|unimplemented/.test(msg)
}

export function selectPermissionOptions(options = []) {
  const list = Array.isArray(options) ? options : []
  return {
    allowOpt: list.find((o) => o?.kind === 'allow_once') || list.find((o) => o?.kind === 'allow_always') || null,
    rejectOpt: list.find((o) => o?.kind === 'reject_once') || list.find((o) => o?.kind === 'reject_always') || null,
  }
}

function normalizeConfigOptions(res) {
  const byCategory = {}
  for (const c of Array.isArray(res?.configOptions) ? res.configOptions : []) {
    const key = c && typeof c === 'object' ? String(c.category || c.id || '').toLowerCase() : ''
    if (!key) continue
    byCategory[key] = {
      id: String(c.id || key), name: String(c.name || key), category: key,
      currentValue: c.currentValue ? String(c.currentValue) : null,
      options: (Array.isArray(c.options) ? c.options : []).map((o) => {
        const val = o?.value ?? o?.id
        return val ? { id: String(val), name: String(o.name || o.label || val), ...(o.description ? { description: String(o.description) } : {}) } : null
      }).filter(Boolean),
    }
  }
  return byCategory
}

export function normalizeSessionCatalog(res, prev = {}) {
  const flatModels = []
  let currentModelId = prev.currentModelId || null
  if (Array.isArray(res?.models?.availableModels)) {
    if (res.models.currentModelId) currentModelId = String(res.models.currentModelId)
    for (const m of res.models.availableModels) {
      if (m?.modelId) flatModels.push({ id: String(m.modelId), name: String(m.name || m.modelId), ...(m.description ? { description: String(m.description) } : {}) })
    }
  }

  const cfg = normalizeConfigOptions(res)
  const modelOpt = cfg.model || null
  const effortOpt = cfg.thought_level || cfg.reasoning_effort || null
  const modeOpt = cfg.mode || null
  const effectiveFlat = flatModels.length ? flatModels : (modelOpt?.options?.length ? modelOpt.options : (prev.models || []))
  const allEfforts = effortOpt?.options || prev.thoughtLevels || []
  const currentThoughtLevel = effortOpt?.currentValue || prev.currentThoughtLevel || null
  const currentBaseModel = modelOpt?.currentValue || prev.currentBaseModel || null

  let baseModels = prev.baseModels || []
  if (modelOpt?.options?.length) {
    const flatIds = new Set(effectiveFlat.map((m) => m.id))
    baseModels = modelOpt.options.map((bm) => {
      let allowed = []
      if (allEfforts.length) {
        allowed = flatIds.size ? allEfforts.filter((ef) => flatIds.has(`${bm.id}-${ef.id}`)) : allEfforts
        if (!allowed.length && flatIds.size && !flatIds.has(bm.id)) allowed = allEfforts
      }
      const defaultEffort = allowed.some((e) => e.id === currentThoughtLevel)
        ? currentThoughtLevel
        : (allowed.find((e) => e.id === 'high')?.id || allowed[0]?.id || undefined)
      return { id: bm.id, name: bm.name, ...(bm.description ? { description: bm.description } : {}), efforts: allowed, ...(defaultEffort ? { defaultEffort } : {}) }
    })
  } else if (effectiveFlat.length) {
    baseModels = effectiveFlat.map((m) => ({ ...m, efforts: [] }))
  }

  let resolvedBase = currentBaseModel
  let resolvedEffort = currentThoughtLevel
  if (!resolvedBase && currentModelId && baseModels.length) {
    const exact = baseModels.find((b) => b.id === currentModelId)
    if (exact) resolvedBase = exact.id
    else {
      const pref = baseModels.find((b) => currentModelId.startsWith(`${b.id}-`))
      if (pref) { resolvedBase = pref.id; resolvedEffort = currentModelId.slice(pref.id.length + 1) }
    }
  }
  if (!currentModelId && resolvedBase) {
    currentModelId = resolvedEffort && effectiveFlat.some((m) => m.id === `${resolvedBase}-${resolvedEffort}`) ? `${resolvedBase}-${resolvedEffort}` : resolvedBase
  }

  let modes = prev.modes || []
  let currentModeId = prev.currentModeId || null
  if (Array.isArray(res?.modes?.availableModes)) {
    if (res.modes.currentModeId) currentModeId = String(res.modes.currentModeId)
    modes = res.modes.availableModes.filter((m) => m?.id).map((m) => ({ id: String(m.id), name: String(m.name || m.id), ...(m.description ? { description: String(m.description) } : {}) }))
  } else if (modeOpt?.options?.length) {
    modes = modeOpt.options
    currentModeId = modeOpt.currentValue || currentModeId
  }

  return {
    models: effectiveFlat, baseModels, thoughtLevels: allEfforts,
    hasConfigModel: Boolean(modelOpt) || Boolean(prev.hasConfigModel),
    hasConfigEffort: Boolean(effortOpt) || Boolean(prev.hasConfigEffort),
    effortConfigId: effortOpt?.id || prev.effortConfigId || 'thought_level',
    currentModelId, currentBaseModel: resolvedBase, currentThoughtLevel: resolvedEffort, modes, currentModeId,
  }
}

export class AcpProcessPool {
  constructor({ dataDir = fleetDataDir(), maxProcesses = DEFAULT_MAX_PROCESSES, idleTtlMs = DEFAULT_IDLE_TTL_MS, logger = null } = {}) {
    this.dataDir = dataDir
    this.maxProcesses = Math.max(1, Number(maxProcesses) || DEFAULT_MAX_PROCESSES)
    this.idleTtlMs = Math.max(50, Number(idleTtlMs) || DEFAULT_IDLE_TTL_MS)
    this.logger = logger
    this.cacheFile = path.join(dataDir, 'catalog-cache.json')
    this.entries = new Map()
    this.pendingAcquires = new Map()
    this.catalogCache = new Map()
    try {
      const res = readJsonFailClosed(this.cacheFile, { version: 1, catalogs: {} })
      if (res.ok && res.data?.catalogs) {
        for (const [pid, cat] of Object.entries(res.data.catalogs)) {
          if (pid && cat && typeof cat === 'object') this.catalogCache.set(pid, cat)
        }
      }
    } catch {}
  }

  getCachedCatalog(presetId) {
    const cat = presetId ? this.catalogCache.get(presetId) : null
    return cat ? { ...cat } : null
  }

  updateCatalogCache(presetId, catalog) {
    if (!presetId || !catalog || !((catalog.baseModels?.length) || (catalog.models?.length) || (catalog.modes?.length))) {
      return this.getCachedCatalog(presetId)
    }
    const next = { ...catalog, updatedAt: Date.now() }
    this.catalogCache.set(presetId, next)
    try {
      writeJsonAtomic(this.cacheFile, { version: 1, updatedAt: Date.now(), catalogs: Object.fromEntries(this.catalogCache.entries()) })
    } catch {}
    return { ...next }
  }

  poolKey(presetId, cwd, { readOnly = false } = {}) { return `${presetId}::${readOnly ? 'ro::' : ''}${canonicalizeCwd(cwd)}` }
  getAliveClient(presetId, cwd, opts = {}) { const e = this.entries.get(this.poolKey(presetId, cwd, opts)); return e?.client?.alive ? e.client : null }
  hasAlivePreset(presetId) {
    for (const e of this.entries.values()) if (e.presetId === presetId && e.client?.alive) return true
    return false
  }

  _armIdleTimer(entry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    entry.idleTimer = null
    if (entry.activeTurns > 0) return
    entry.idleTimer = setTimeout(() => {
      if (entry.activeTurns === 0 && this.entries.get(entry.key) === entry) {
        this.entries.delete(entry.key)
        void entry.client.close().catch(() => {})
      }
    }, this.idleTtlMs)
    entry.idleTimer.unref?.()
  }

  _touch(entry) {
    entry.lastUsedAt = Date.now()
    if (this.entries.get(entry.key) === entry) { this.entries.delete(entry.key); this.entries.set(entry.key, entry) }
    this._armIdleTimer(entry)
  }

  markActive(key, delta) {
    const entry = this.entries.get(key)
    if (!entry) return
    entry.activeTurns = Math.max(0, entry.activeTurns + delta)
    this._touch(entry)
  }

  async _evictIfFull() {
    while (this.entries.size >= this.maxProcesses) {
      const victim = [...this.entries.values()].find((e) => e.activeTurns === 0)
      if (!victim) break
      this.entries.delete(victim.key)
      if (victim.idleTimer) clearTimeout(victim.idleTimer)
      await victim.client.close().catch(() => {})
    }
  }

  async acquireClient(preset, cwd, { timeoutMs = 15_000, readOnly = false } = {}) {
    if (!preset?.command || !preset.installed) {
      throw Object.assign(new Error(`ACP engine "${preset?.id || 'unknown'}" is not installed`), { statusCode: 400, code: 'NO_ADAPTER' })
    }
    const ro = Boolean(readOnly)
    const canonicalCwd = canonicalizeCwd(cwd)
    const key = this.poolKey(preset.id, canonicalCwd, { readOnly: ro })
    const fp = JSON.stringify([preset.command, preset.args || [], preset.env || null, ro])

    const existing = this.entries.get(key)
    if (existing) {
      if (existing.client.alive && existing.fp === fp) { this._touch(existing); return { client: existing.client, init: existing.init, key, reused: true } }
      this.entries.delete(key); if (existing.idleTimer) clearTimeout(existing.idleTimer)
      await existing.client.close().catch(() => {})
    }
    if (this.pendingAcquires.has(key)) {
      const entry = await this.pendingAcquires.get(key); this._touch(entry)
      return { client: entry.client, init: entry.init, key, reused: true }
    }
    const p = (async () => {
      await this._evictIfFull()
      const client = new AcpClient({ command: preset.command, args: preset.args || [], cwd: canonicalCwd, env: preset.env, readOnly: ro, logger: this.logger })
      const entry = { key, presetId: preset.id, cwd: canonicalCwd, readOnly: ro, fp, client, init: null, lastUsedAt: Date.now(), activeTurns: 0, idleTimer: null }
      client.addExitListener(() => { if (this.entries.get(key) === entry) { this.entries.delete(key); if (entry.idleTimer) clearTimeout(entry.idleTimer) } })
      try { entry.init = await client.initialize({ timeoutMs }) } catch (err) { await client.close().catch(() => {}); throw err }
      this.entries.set(key, entry); this._armIdleTimer(entry)
      return entry
    })()
    this.pendingAcquires.set(key, p)
    try { const entry = await p; return { client: entry.client, init: entry.init, key, reused: false } }
    finally { this.pendingAcquires.delete(key) }
  }

  async ensureThread({ preset, cwd, acpSessionId = null, replayMode = 'suppress', needDisplayHistory = false, prevCatalog = {}, systemPrompt = '' } = {}) {
    const canonicalCwd = canonicalizeCwd(cwd)
    const { client, init, key, reused } = await this.acquireClient(preset, canonicalCwd)
    const caps = init?.agentCapabilities || {}
    const sc = caps.sessionCapabilities || caps.session_capabilities || {}
    const canResume = Boolean(sc.resume)
    const canLoad = Boolean(caps.loadSession || caps.load_session)

    let res = null, finalId = acpSessionId || null, resumedVia = 'new', resumedNative = false, replayedUpdates = []
    if (finalId && canResume && !(needDisplayHistory && canLoad)) {
      try { res = await client.sessionResume({ sessionId: finalId, cwd: canonicalCwd }); resumedVia = 'session/resume'; resumedNative = true }
      catch (err) { if (isAuthError(err) || !isSessionNotFoundOrUnsupported(err)) throw err }
    }
    if (!res && finalId && canLoad) {
      try {
        const loaded = await client.sessionLoad({ sessionId: finalId, cwd: canonicalCwd, replayMode: needDisplayHistory ? 'capture' : replayMode })
        res = loaded.result; replayedUpdates = loaded.replayedUpdates || []; resumedVia = 'session/load'; resumedNative = true
      } catch (err) { if (isAuthError(err) || !isSessionNotFoundOrUnsupported(err)) throw err }
    }
    let systemInjected = false
    if (!res) {
      const canAppendSys = Boolean(systemPrompt && caps._meta?.antigravity?.systemPrompt?.append)
      res = await client.sessionNew({ cwd: canonicalCwd, ...(canAppendSys ? { _meta: { antigravity: { systemPrompt: { append: systemPrompt } } } } : {}) })
      finalId = res?.sessionId ? String(res.sessionId) : null; resumedVia = 'new'; resumedNative = false; systemInjected = canAppendSys
    }
    const catalog = normalizeSessionCatalog(res, prevCatalog || this.getCachedCatalog(preset.id) || {})
    this.updateCatalogCache(preset.id, catalog)
    return { client, init, key, reused, acpSessionId: finalId, resumedVia, resumedNative, catalog, replayedUpdates, systemInjected }
  }

  stats() { return { warmProcesses: this.entries.size, keys: [...this.entries.keys()], cachedPresets: [...this.catalogCache.keys()] } }

  getStats() {
    const now = Date.now()
    return {
      count: this.entries.size,
      maxProcesses: this.maxProcesses,
      entries: [...this.entries.values()].map((e) => ({
        key: e.key, presetId: e.presetId, cwd: e.cwd,
        idleSec: Math.max(0, Math.floor((now - (e.lastUsedAt || now)) / 1000)),
        alive: Boolean(e.client?.alive),
      })),
    }
  }

  async flushIdle() {
    const idle = [...this.entries.values()].filter((e) => e.activeTurns === 0)
    for (const e of idle) {
      this.entries.delete(e.key)
      if (e.idleTimer) clearTimeout(e.idleTimer)
    }
    await Promise.all(idle.map((e) => e.client.close().catch(() => {})))
    return { flushed: idle.length }
  }

  async disposeAll() {
    const list = [...this.entries.values()]
    this.entries.clear()
    this.pendingAcquires.clear()
    await Promise.all(list.map((e) => { if (e.idleTimer) clearTimeout(e.idleTimer); return e.client.close().catch(() => {}) }))
  }
}
