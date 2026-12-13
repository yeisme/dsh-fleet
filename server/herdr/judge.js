/**
 * Cross-Model Read-Only Judge Critic (`<dataDir>/judge-reviews.json`).
 * Pure DI from `server/index.js` (zero sibling engine imports); runs in hard read-only client pool (`::ro::`).
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { httpErr } from './transport.js'

const PREFERRED_PRESET_ORDER = Object.freeze(['claude-acp', 'agy-acp', 'codex-acp', 'opencode-acp'])
const MAX_REVIEWS_PER_UID = 10, MAX_STORED_UIDS = 100, MAX_DIFF_BYTES = 64 * 1024, MAX_VERIFY_TAIL_BYTES = 4 * 1024
const DEFAULT_PROMPT_TIMEOUT_MS = 90_000, DEFAULT_RATE_WINDOW_MS = 5_000
const VALID_VERDICTS = new Set(['approve', 'changes_requested', 'high_risk'])
const VALID_SEVERITIES = new Set(['critical', 'warning', 'nit'])

function truncateUtf8(text, maxBytes) {
  const s = String(text || '')
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s
  let lo = 0, hi = s.length
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (Buffer.byteLength(s.slice(0, mid), 'utf8') <= maxBytes) lo = mid; else hi = mid - 1 }
  return s.slice(0, lo)
}

export function selectJudgePreset(presets = [], { authorFamily = '', judgePresetId = '' } = {}) {
  const installed = (Array.isArray(presets) ? presets : []).filter((p) => p?.installed)
  const wanted = String(judgePresetId || '').trim()
  if (wanted) return installed.find((p) => p.id === wanted) || null
  const fam = String(authorFamily || '').trim().toLowerCase()
  const ordered = [
    ...PREFERRED_PRESET_ORDER.map((id) => installed.find((p) => p.id === id)).filter(Boolean),
    ...installed.filter((p) => !PREFERRED_PRESET_ORDER.includes(p.id)),
  ]
  return ordered.find((p) => String(p.family || '').toLowerCase() !== fam) || ordered[0] || null
}

function extractJsonObject(raw) {
  const text = String(raw || '').trim()
  if (!text) return null
  try { return JSON.parse(text) } catch {}
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) { try { return JSON.parse(fenced[1].trim()) } catch {} }
  const first = text.indexOf('{'), last = text.lastIndexOf('}')
  if (first >= 0 && last > first) { try { return JSON.parse(text.slice(first, last + 1)) } catch {} }
  return null
}

export function parseJudgeReply(rawText) {
  const raw = String(rawText || '').trim(), obj = extractJsonObject(raw)
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { verdict: 'changes_requested', summary: raw.slice(0, 300) || '模型未返回可解析的 JSON 审查结果', findings: [], findingCounts: { critical: 0, warning: 0, nit: 0 }, parseError: true }
  }
  const verdict = VALID_VERDICTS.has(obj.verdict) ? obj.verdict : 'changes_requested'
  const summary = String(obj.summary || '').trim().slice(0, 600) || '审查完成'
  const findings = [], findingCounts = { critical: 0, warning: 0, nit: 0 }
  const rawFindings = Array.isArray(obj.findings) ? obj.findings : []
  for (let i = 0; i < Math.min(rawFindings.length, 50); i += 1) {
    const f = rawFindings[i]
    if (!f || typeof f !== 'object') continue
    const severity = VALID_SEVERITIES.has(f.severity) ? f.severity : 'warning', lineNum = Number(f.line)
    findingCounts[severity] += 1
    findings.push({
      id: String(f.id || `f_${i + 1}`).slice(0, 32), severity, file: String(f.file || '').trim().slice(0, 260),
      line: Number.isInteger(lineNum) && lineNum > 0 ? lineNum : null,
      title: String(f.title || '审查问题').trim().slice(0, 160), detail: String(f.detail || '').trim().slice(0, 800),
      suggestedFix: String(f.suggestedFix || '').trim().slice(0, 600),
    })
  }
  return { verdict, summary, findings, findingCounts, parseError: false }
}

const buildJudgePrompt = ({ branch, authorFamily, diffText, diffTruncated, verifyTail }) => [
  'You are a strict, read-only code review judge. Do NOT modify files, run commands, or request tools.',
  'Review the Git diff below for correctness bugs, security vulnerabilities, race conditions, and missing edge cases.',
  'Reply ONLY with a valid JSON object matching this exact schema (no markdown outside JSON):',
  '{"verdict":"approve|changes_requested|high_risk","summary":"concise review summary","findings":[{"severity":"critical|warning|nit","file":"relative/path","line":12,"title":"short title","detail":"why it matters","suggestedFix":"actionable fix"}]}',
  `Context: branch=${branch || 'unknown'}, author=${authorFamily || 'unknown'}, diffTruncated=${Boolean(diffTruncated)}`,
  ...(diffText ? ['', '=== GIT DIFF ===', diffText] : []),
  ...(verifyTail ? ['', '=== VERIFY OUTPUT TAIL ===', verifyTail] : []),
].join('\n')

export class JudgeService {
  constructor({
    hub, dataDir = fleetDataDir(), logger = null, listPresets, acquireReadOnlyClient, markPoolActive = null,
    onReviewSaved = null, getVerifyTail = null, promptTimeoutMs = DEFAULT_PROMPT_TIMEOUT_MS, rateWindowMs = DEFAULT_RATE_WINDOW_MS,
  } = {}) {
    Object.assign(this, {
      hub, dataDir, logger, listPresets, acquireReadOnlyClient, markPoolActive, onReviewSaved, getVerifyTail,
      promptTimeoutMs, rateWindowMs, filePath: path.join(dataDir, 'judge-reviews.json'), inFlight: new Set(), rateMap: new Map(),
    })
    const res = readJsonFailClosed(this.filePath, { version: 1, byUid: {} })
    if (!res.ok) throw res.error
    this.byUid = new Map()
    for (const [uid, list] of Object.entries(res.data?.byUid && typeof res.data.byUid === 'object' ? res.data.byUid : {})) {
      if (uid && Array.isArray(list)) this.byUid.set(uid, list.slice(0, MAX_REVIEWS_PER_UID))
    }
  }

  _save() {
    while (this.byUid.size > MAX_STORED_UIDS) this.byUid.delete(this.byUid.keys().next().value)
    writeJsonAtomic(this.filePath, { version: 1, updatedAt: Date.now(), byUid: Object.fromEntries(this.byUid.entries()) })
  }

  list(uid) {
    const clean = String(uid || '').trim()
    if (!clean) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    const reviews = [...(this.byUid.get(clean) || [])]
    return { ok: true, uid: clean, latest: reviews[0] || null, reviews }
  }

  getLatestSummary(uid) {
    const r = uid ? (this.byUid.get(uid) || [])[0] : null
    return r ? { id: r.id, verdict: r.verdict, summary: r.summary, findingCounts: r.findingCounts, judgePresetId: r.judgePresetId, judgeLabel: r.judgeLabel, createdAt: r.createdAt } : null
  }

  async review({ uid, runId = null, laneId = null, judgePresetId = '', includeVerify = true, origin = 'dsh-ui' } = {}) {
    this.hub.assertWritable(origin)
    const cleanUid = String(uid || '').trim()
    if (!cleanUid) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    if (this.inFlight.has(cleanUid)) throw httpErr('该泳道已有审查任务正在进行中', 409, { code: 'judge_in_progress' })
    if (Date.now() - (this.rateMap.get(cleanUid) || 0) < this.rateWindowMs) throw httpErr('审查请求过于频繁，请 5 秒后重试', 429, { code: 'rate_limited' })

    this.inFlight.add(cleanUid)
    const startedAt = Date.now()
    let poolKey = null, unsub = null
    try {
      if (this.hub.state.agents.length === 0) await this.hub.getState().catch(() => {})
      const agent = this.hub.state.agents.find((a) => a.uid === cleanUid) || null
      if (!agent) throw httpErr(`Agent not found: ${cleanUid}`, 404, { code: 'agent_not_found' })
      if (!agent.cwd) throw httpErr('Target agent has no working directory', 400, { code: 'missing_cwd' })

      const preset = selectJudgePreset(typeof this.listPresets === 'function' ? this.listPresets() : [], { authorFamily: agent.family, judgePresetId })
      if (!preset) throw httpErr('没有可用的只读审查模型引擎', 400, { code: 'judge_engine_unavailable' })

      const diffData = await this.hub.readFullDiffForJudge({ uid: cleanUid, maxBytes: MAX_DIFF_BYTES })
      const verifyRaw = includeVerify !== false ? (this.getVerifyTail?.({ uid: cleanUid, runId, laneId }) || '') : ''
      const verifyTail = verifyRaw ? truncateUtf8(verifyRaw, MAX_VERIFY_TAIL_BYTES) : ''
      if (!diffData.diffText.trim() && !verifyTail.trim()) throw httpErr('当前工作区没有可审查的 Git 变更或验证输出', 400, { code: 'empty_diff' })

      this.rateMap.set(cleanUid, Date.now())
      let rawReply = '', timer = null, activeClient = null, sessionId = ''
      const promptText = buildJudgePrompt({ branch: diffData.branch, authorFamily: agent.family, diffText: diffData.diffText, diffTruncated: diffData.diffTruncated, verifyTail })
      try {
        await Promise.race([
          (async () => {
            const acq = await this.acquireReadOnlyClient(preset, agent.cwd)
            activeClient = acq.client
            poolKey = acq.key || null
            if (poolKey) this.markPoolActive?.(poolKey, 1)
            sessionId = String((await activeClient.sessionNew({ cwd: agent.cwd }))?.sessionId || '')
            if (!sessionId) throw httpErr('Judge engine did not return a sessionId', 500, { code: 'judge_session_failed' })
            unsub = activeClient.onSessionUpdate(sessionId, (params) => {
              const upd = params?.update || params
              if (upd?.sessionUpdate === 'agent_message_chunk' && upd.content?.text) rawReply += String(upd.content.text)
            })
            await activeClient.sessionPrompt({ sessionId, prompt: [{ type: 'text', text: promptText }] })
          })(),
          new Promise((_, reject) => {
            timer = setTimeout(() => { try { if (activeClient && sessionId) activeClient.sessionCancel({ sessionId }) } catch {}; reject(httpErr('审查模型响应超时', 408, { code: 'judge_timeout' })) }, this.promptTimeoutMs)
            timer.unref?.()
          }),
        ])
      } finally { if (timer) clearTimeout(timer) }

      const review = {
        id: `rev_${randomUUID().slice(0, 10)}`, uid: cleanUid, runId: runId ? String(runId) : null, laneId: laneId ? String(laneId) : null,
        authorFamily: String(agent.family || 'custom'), judgePresetId: String(preset.id), judgeLabel: String(preset.label || preset.id),
        ...parseJudgeReply(rawReply), diffBytes: diffData.diffBytes, diffTruncated: Boolean(diffData.diffTruncated),
        durationMs: Date.now() - startedAt, createdAt: Date.now(),
      }
      const next = [review, ...(this.byUid.get(cleanUid) || [])].slice(0, MAX_REVIEWS_PER_UID)
      this.byUid.delete(cleanUid); this.byUid.set(cleanUid, next); this._save()
      try { this.onReviewSaved?.(review) } catch {}
      return { ok: true, review }
    } finally {
      try { unsub?.() } catch {}
      if (poolKey) this.markPoolActive?.(poolKey, -1)
      this.inFlight.delete(cleanUid)
    }
  }
}
