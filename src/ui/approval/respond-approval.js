/**
 * The one place an approval decision leaves the browser. A button, a hotkey and a free-text box all end up here, so the
 * rules live once: which request goes out, what it is checked against, and how every refusal is worded.
 *
 *  - ACP pane carrying an object `pendingPermission`  -> transport.respondAcpPermission(pane.id, { requestId, optionId, decision })
 *  - any other pane, an option with a key              -> transport.act({ verb: 'keys', keys: [key], expectRevision })
 *  - free text (any pane)                              -> transport.act({ verb: 'answer', text, enter: true, expectRevision })
 *
 * One call and no retry, ever: this types into someone's terminal. A write the host refused is reported, not repeated, and
 * `expectRevision` is the pane's revision as the user saw it, so a screen that moved on is refused by the host, not answered.
 * Both a resolved `{ ok: false, reason }` and a thrown error come out as the same result shape. Nothing here talks to the
 * network itself: the transport is passed in (the SDK adapter, `getSharedFleetStore().transport`).
 */
import { WHITELIST_KEYS } from '../../../shared/contracts/constants.js'
import { approvalOptionsFromPermission, classifyApprovalIntent, parseApprovalOptions } from '../../../shared/fleet/approval-options.js'

/** Contract AnswerRequest.text maxLength, counted in characters (code points) the way the host counts them. */
export const ANSWER_MAX_CHARS = 2000

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const textOf = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const INTENTS = new Set(['allow', 'allow-always', 'deny', 'other'])

const sent = (message) => ({ ok: true, kind: 'done', message, needsRefresh: false })
const refused = (kind, message, needsRefresh = false) => ({ ok: false, kind, message, needsRefresh })
const UNSUPPORTED = '当前后端不支持这种审批方式，未发送任何内容'
const STALE_REQUEST = '审批请求已变化，请确认后重试'

const READ_ONLY_MESSAGES = Object.freeze({
  'policy-read-only': '当前写策略为只读，无法审批',
  'policy-dsh-only': '当前写策略只允许 DSH 创建的 Agent，无法审批该 Agent',
  'not-an-agent': '这是普通终端而不是 Agent，无法审批',
  offline: 'herdr 当前不可达，无法审批',
})

/** Why a write was refused for policy, in words: the pane's own `writableReason` when it has one, else the host's. */
function readOnlyMessage(pane, failure) {
  const reason = textOf(pane?.writableReason)
  if (reason !== null) return Object.hasOwn(READ_ONLY_MESSAGES, reason) ? READ_ONLY_MESSAGES[reason] : `当前不允许审批该 Agent（${reason}）`
  const policy = failure?.detail?.policy
  if (policy === 'dsh-only') return READ_ONLY_MESSAGES['policy-dsh-only']
  if (policy === 'read-only') return READ_ONLY_MESSAGES['policy-read-only']
  if (failure?.reason === 'not-an-agent') return READ_ONLY_MESSAGES['not-an-agent']
  return '当前策略不允许审批该 Agent'
}

/**
 * A host refusal as a result. `failure` is a resolved `{ ok: false, reason, status?, detail? }` or a thrown error that carries
 * a `reason` (FleetError, ApiError). Reasons are the contract's ErrorReason plus the ACP routes' own.
 */
function explain(failure, pane) {
  const reason = textOf(failure?.reason) ?? textOf(failure?.error) ?? ''
  switch (reason) {
    case 'screen-changed':
      return refused('stale', '屏幕已变化，请确认后重试', true)
    case 'permission-expired':
      return refused('stale', STALE_REQUEST, true)
    case 'not-blocked':
    case 'no-pending-permission':
      return refused('not-blocked', '该 Agent 已不在等待审批', true)
    case 'policy-denied':
    case 'not-an-agent':
    case 'forbidden':
      return refused('read-only', readOnlyMessage(pane, failure))
    case 'unsupported':
    case 'unknown-verb':
      return refused('unsupported', UNSUPPORTED)
    case 'unknown-pane':
    case 'unknown-session':
    case 'session-not-found':
      return refused('error', '该 Agent 已不存在或已被关闭', true)
    case 'invalid-permission-decision':
      return refused('error', '这个审批选项已失效，请刷新后重试', true)
    case 'herdr-offline':
    case 'session-offline':
    case 'acp-disabled':
    case 'cli-not-found':
      return refused('error', '无法连接到 Agent，未发送任何内容')
    case 'timeout':
    case 'herdr-error':
    case 'internal':
      return refused('error', '操作没有得到确认，请刷新后确认结果', true)
    case 'aborted':
      return refused('error', '请求已取消')
    default: {
      const status = Number(failure?.status)
      if (status === 501) return refused('unsupported', UNSUPPORTED)
      if (status === 403) return refused('read-only', readOnlyMessage(pane, failure))
      return refused('error', '审批请求没有被接受，请稍后重试')
    }
  }
}

/** What the transport returned, as a result. Success is exactly `ok === true`; anything else is a refusal. */
function settle(response, pane, doneMessage) {
  if (!isObject(response)) return refused('error', '没有收到审批结果，请刷新后确认', true)
  return response.ok === true ? sent(doneMessage) : explain(response, pane)
}

function settleThrown(error, pane) {
  if (textOf(error?.reason) !== null) return explain(error, pane)
  if (error?.name === 'AbortError') return explain({ reason: 'aborted' }, pane)
  // The request may or may not have left: say so and ask for a refresh. The raw message stays out of the UI (it can be anything).
  return refused('error', '审批请求失败，请刷新后确认结果', true)
}

const revisionOf = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
const MISSING_REVISION = '缺少屏幕版本号，无法确认你看到的就是当前屏幕，请刷新后重试'
/** A request id as the permission carries it (string or number), or null; compared by its trimmed text. */
const requestIdOf = (value) => (typeof value === 'string' ? (value.trim() === '' ? null : value) : (Number.isFinite(value) ? value : null))
const sameRequest = (a, b) => String(a).trim() === String(b).trim()

function isAcpPane(pane) {
  return String(pane?.id ?? '').startsWith('acp:') || pane?.provider === 'acp' || pane?.engine === 'acp' || pane?.engineId === 'acp'
}

const DECISION_KIND = /^(?:allow|reject)_(?:once|always)$/
const DECISION_BY_INTENT = Object.freeze({ allow: 'allow_once', 'allow-always': 'allow_always', deny: 'reject_once' })

/**
 * The body of POST acp/sessions/:id/permission. The route needs an `optionId` or a `decision`; it matches `optionId`
 * against the request's own options and takes `decision` (allow_once / allow_always / reject_once / reject_always) as the
 * record of what was chosen. The request's own option id is used whenever the option names one (or its intent can be found
 * among the request's options); otherwise only the decision goes, and the host picks the option of that kind. null: the
 * option means neither a known option nor an allow / deny, so there is nothing safe to send.
 */
function acpPayload(pane, option) {
  const permission = pane.pendingPermission
  const raw = Array.isArray(permission.options) ? permission.options.filter(isObject) : []
  const offered = approvalOptionsFromPermission(permission).options.filter((candidate) => candidate.optionId !== undefined)
  const asked = textOf(option.optionId) ?? textOf(option.id) ?? textOf(option.key)
  const labelIntent = classifyApprovalIntent(textOf(option.label) ?? textOf(option.name) ?? '')
  const wanted = INTENTS.has(option.intent) ? option.intent : labelIntent

  let chosen = asked === null ? undefined : offered.find((candidate) => candidate.optionId === asked)
  if (chosen === undefined && wanted !== 'other') chosen = offered.find((candidate) => candidate.intent === wanted)
  // The kind the request itself gave the chosen option (reject_always stays reject_always), else the kind its intent implies.
  const rawChosen = chosen === undefined ? undefined : raw.find((item) => (textOf(item.optionId) ?? textOf(item.id)) === chosen.optionId)
  const rawKind = String(rawChosen?.kind ?? '').toLowerCase().replace(/-/g, '_')
  const decision = DECISION_KIND.test(rawKind) ? rawKind : DECISION_BY_INTENT[chosen?.intent ?? wanted]

  const payload = {}
  const requestId = requestIdOf(permission.requestId) ?? requestIdOf(option.requestId)
  if (requestId !== null) payload.requestId = requestId
  if (chosen !== undefined) payload.optionId = chosen.optionId
  if (decision !== undefined) payload.decision = decision
  return payload.optionId === undefined && payload.decision === undefined ? null : payload
}

async function sendOption(pane, paneId, option, revision, transport) {
  if (isObject(pane.pendingPermission)) {
    // The option says which request it was shown for. If another request has taken its place, the user never saw this
    // one: refuse here rather than approve it with their click (the host checks the id too, this just says so first).
    const shown = requestIdOf(option.requestId)
    const current = requestIdOf(pane.pendingPermission.requestId)
    if (shown !== null && current !== null && !sameRequest(shown, current)) return refused('stale', STALE_REQUEST, true)
    const payload = acpPayload(pane, option)
    if (payload === null) return refused('error', '无法确定这个选项的含义，未发送任何内容')
    if (typeof transport?.respondAcpPermission !== 'function') return refused('unsupported', UNSUPPORTED)
    return settle(await transport.respondAcpPermission(paneId, payload), pane, '已提交审批')
  }
  // The key goes out exactly as the option spells it and only if the contract knows it: no trimming, no guessing.
  const key = option.key
  if (typeof key !== 'string' || !WHITELIST_KEYS.includes(key)) return refused('error', '这个选项没有可以发送的按键，未发送任何内容')
  if (revision === null) return refused('error', MISSING_REVISION, true)
  if (typeof transport?.act !== 'function') return refused('unsupported', UNSUPPORTED)
  // An ACP session has no keyboard: its `answer` takes a 1-based option number or y / n, which is what the key already is.
  const request = isAcpPane(pane)
    ? { verb: 'answer', pane: paneId, text: key, enter: true, expectRevision: revision }
    : { verb: 'keys', pane: paneId, keys: [key], expectRevision: revision }
  return settle(await transport.act(request), pane, request.verb === 'keys' ? '已发送选择' : '已提交审批')
}

async function sendAnswer(pane, paneId, raw, revision, transport) {
  const body = raw.trim()
  if (body === '') return refused('error', '回答内容不能为空，未发送任何内容')
  const length = [...body].length
  if (length > ANSWER_MAX_CHARS) return refused('error', `回答太长：最多 ${ANSWER_MAX_CHARS} 个字符，现在是 ${length} 个。未发送任何内容`)
  if (revision === null) return refused('error', MISSING_REVISION, true)
  if (typeof transport?.act !== 'function') return refused('unsupported', UNSUPPORTED)
  return settle(await transport.act({ verb: 'answer', pane: paneId, text: body, enter: true, expectRevision: revision }), pane, '已发送回答')
}

/**
 * Sends one approval decision. Give an `option` (from approvalOptionsForPane) or free `text`; with both, the option wins.
 * Resolves, never rejects: `{ ok, kind, message, needsRefresh }`.
 *  - kind 'done'        sent (needsRefresh false: the pane's new state arrives on the normal stream)
 *  - kind 'stale'       the screen / request moved on after the user looked (needsRefresh true)
 *  - kind 'not-blocked' the agent is no longer waiting for an approval (needsRefresh true)
 *  - kind 'read-only'   the write policy or the pane's nature forbids it
 *  - kind 'unsupported' the transport has no way to send this
 *  - kind 'error'       anything else, including input that was refused before any request was made
 * `message` is a sentence for the user. `needsRefresh`: the caller should re-read the pane before the user decides again.
 *
 * `expectRevision` is the revision of the screen the user decided on, and the host refuses the write if the screen has moved
 * on from it. It defaults to `pane.revision`, which is right when `pane` is the pane as it was shown. A UI that keeps
 * updating the pane under the user, or reads the screen separately, should pass the revision it displayed: with the live
 * revision the host's check cannot tell that the screen changed after the user looked.
 *
 * @param {{ pane: object, option?: { key?: string, optionId?: string, requestId?: string | number, label?: string, intent?: string }, text?: string, expectRevision?: number, transport: object }} input
 * @returns {Promise<{ ok: boolean, kind: 'done' | 'stale' | 'not-blocked' | 'read-only' | 'unsupported' | 'error', message: string, needsRefresh: boolean }>}
 */
export async function respondApproval({ pane, option, text, expectRevision, transport } = {}) {
  const paneId = textOf(pane?.id)
  if (paneId === null) return refused('error', '缺少目标 Agent，未发送任何内容')
  // An explicit revision is used as given, valid or not: a bad one must fail, not fall back to the live revision it replaces.
  const revision = revisionOf(expectRevision === undefined ? pane.revision : expectRevision)
  try {
    if (isObject(option)) return await sendOption(pane, paneId, option, revision, transport)
    if (typeof text === 'string') return await sendAnswer(pane, paneId, text, revision, transport)
    return refused('error', '没有选择任何选项，未发送任何内容')
  } catch (error) {
    return settleThrown(error, pane)
  }
}

/**
 * The options to offer for a pane: an ACP permission request's own options (style 'acp'), else the menu or y/n prompt read
 * off the visible screen (see parseApprovalOptions; its `summary` fallback is the pane's own summary).
 * @param {object} pane
 * @param {string} [screenText] the pane's visible screen
 */
export function approvalOptionsForPane(pane, screenText) {
  if (isObject(pane?.pendingPermission)) {
    const parsed = approvalOptionsFromPermission(pane.pendingPermission)
    if (parsed.question === '' && typeof pane.summary === 'string') parsed.question = pane.summary.trim()
    return parsed
  }
  return parseApprovalOptions(screenText, { summary: pane?.summary })
}
