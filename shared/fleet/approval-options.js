/**
 * Approval options: what a blocked agent is asking, and which key answers it. Read off the agent's visible terminal
 * screen (Herdr panes) or off an ACP permission request, as plain data a button row can render. Pure on purpose: text in,
 * data out, no imports, no I/O, no clock. The browser bundle uses it to draw the buttons and the same file is safe to run anywhere.
 *
 * A parse is a best effort and it fails closed: when the screen does not clearly show a menu or a y/n prompt the answer is
 * `style: 'none'` with no options, and the caller falls back to showing the raw screen. It never guesses a key. Keys are
 * limited to what the Fleet contract lets `keys` send (1-4, y, n); the contract's Key enum is the authority and
 * test/v26-approval-options.test.mjs keeps this file inside it.
 */

const WINDOW = 20 // the dialog is at the bottom of the screen; older lines are history
const KEY_LIMIT = 4 // contract Key enum: '1'..'4' (and y, n)
const MAX_WRAP = 2 // lines of a wrapped label that may sit between two menu lines
const SCREEN_TAIL_MAX = 20000 // characters of the screen worth reading: a screenful is a few KB
const QUESTION_MAX = 240
const LABEL_MAX = 200

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const tidy = (value) => value.replace(/\s+/g, ' ').trim()
const clip = (value, max) => {
  const chars = [...value]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value
}

// ANSI: same grammar the host strips with (lib/fleet/model.js). Newline and tab survive; any other control byte goes.
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g
const ESCAPE = /\u001b[ -/]*[0-~]/g
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g
const stripAnsi = (value) => value.replace(OSC, '').replace(CSI, '').replace(ESCAPE, '').replace(CONTROL, '')

// Box drawing (U+2500-U+257F) is the frame a dialog is drawn in. Trimmed by hand, not by an end-anchored regex, which
// backtracks quadratically on a long run of border characters.
const isFrame = (char) => char.trim() === '' || (char >= '─' && char <= '╿')
function trimFrame(line) {
  let start = 0
  let end = line.length
  while (start < end && isFrame(line[start])) start += 1
  while (end > start && isFrame(line[end - 1])) end -= 1
  return line.slice(start, end)
}

// A menu line: an optional cursor glyph, the number, a separator, the label. The separator needs a space after it
// ("1. Yes"), which keeps versions ("2.0.1") and decimals out; the Chinese enumeration comma needs none. Group 1 is the
// glyph of the line the cursor is on; the radio circles mark a line that is NOT selected.
const OPTION_LINE = /^(?:([❯›>▶▸►➤→»●◉])|[○◯])?\s*(\d{1,2})(?:[.)]\s+|、\s*)(\S.*)$/u
function matchOption(line) {
  const found = OPTION_LINE.exec(line)
  if (found === null) return null
  return { num: Number(found[2]), label: tidy(found[3]), selected: found[1] !== undefined }
}

// "(y/n)", "[Y/n]", "[y/N]", "(yes/no)", also in full-width brackets; or a bare "y/n" ending the line ("Proceed? y/n:").
const YES_NO = /[(\[（【]\s*y(?:es)?\s*\/\s*n(?:o)?\s*[)\]）】]/i
const YES_NO_BARE = /(?:^|\s)y\/n\s*[:：]?\s*$/i
// "...?", "...？", or "...? [y/N]": a line that ends like a question. Same shape the host reads a blocked summary with.
const QUESTION_END = /[?？]\s*(?:[(\[（【][^)\]）】]{0,24}[)\]）】])?$/u
const QUESTION_WORDS = /do you want|是否/i

const isQuestion = (line) => QUESTION_END.test(line) || QUESTION_WORDS.test(line)

// Intent of an option, from its label. Order matters: "No, ..." is a refusal even when it goes on to say "always";
// "Yes, and don't ask again" is a yes that is also a standing rule, so the always words are checked before a plain yes.
// `\b` only sees ASCII word characters, which is why the Chinese words are listed without it.
const DENY_LEAD = /^(?:no\b|deny|denied|reject|decline|cancel|abort|skip|stop\b|never\b|don['’]?t\b|do not\b|拒绝|否|不(?!再)|取消|终止|跳过)/i
const ALWAYS = /\balways\b|don['’]?t ask again|do not ask again|never ask again|\ball\b|\bsession\b|every time|in the future|from now on|permanently|总是|始终|一律|不再询问|不再提示|不再确认|本次会话|整个会话|会话期间|全部/i
const ALLOW_LEAD = /^(?:yes\b|y\b|allow|approve|accept|proceed|continue|ok\b|okay\b|run\b|confirm|trust|apply|sure\b|go ahead|是|好|允许|同意|确认|继续|运行|执行|批准|信任|应用)/i

/**
 * What choosing this option means: 'allow' (once), 'allow-always' (a standing yes), 'deny', or 'other' (anything that is
 * not clearly one of those, e.g. "Modify with external editor"). English and Chinese.
 * @param {string} label
 * @returns {'allow' | 'allow-always' | 'deny' | 'other'}
 */
export function classifyApprovalIntent(label) {
  const value = typeof label === 'string' ? label.trim() : ''
  if (value === '') return 'other'
  if (DENY_LEAD.test(value)) return 'deny'
  if (ALWAYS.test(value)) return 'allow-always'
  if (ALLOW_LEAD.test(value)) return 'allow'
  return 'other'
}

/** ACP permission option kinds: allow_once, allow_always, reject_once, reject_always. null when the kind says nothing. */
function intentOfKind(kind) {
  const value = typeof kind === 'string' ? kind.toLowerCase().replace(/-/g, '_') : ''
  if (value.startsWith('allow') || value === 'approve') return value.includes('always') ? 'allow-always' : 'allow'
  if (value.startsWith('reject') || value === 'deny' || value.startsWith('cancel')) return 'deny'
  return null
}

function readRows(screenText) {
  const raw = typeof screenText === 'string' ? screenText.slice(-SCREEN_TAIL_MAX) : ''
  const rows = []
  for (const line of stripAnsi(raw.replace(/\r\n?/g, '\n')).split('\n')) {
    const content = trimFrame(line)
    if (content !== '') rows.push({ text: content, option: matchOption(content) })
  }
  return rows.slice(-WINDOW)
}

/**
 * The numbered menu at the bottom of the screen, as row indexes top-down, or null. The lowest numbered line is the bottom
 * of the menu; from there the numbers must count down to 1 (a wrapped label may put up to MAX_WRAP plain lines between two
 * of them). Counting from the bottom is what keeps an agent's own numbered plan, printed above the question, out of it.
 */
function findMenu(rows) {
  let bottom = rows.length - 1
  while (bottom >= 0 && rows[bottom].option === null) bottom -= 1
  if (bottom < 0) return null
  const picked = [bottom]
  let at = bottom
  while (rows[at].option.num > 1) {
    const want = rows[at].option.num - 1
    let found = -1
    for (let back = 1; back <= MAX_WRAP + 1 && at - back >= 0; back += 1) {
      const candidate = rows[at - back]
      if (candidate.option !== null) {
        if (candidate.option.num === want) found = at - back
        break
      }
    }
    if (found < 0) return null
    picked.push(found)
    at = found
  }
  return picked.length >= 2 ? picked.reverse() : null
}

function findYesNo(rows) {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (YES_NO.test(rows[index].text) || YES_NO_BARE.test(rows[index].text)) return index
  }
  return -1
}

/** The nearest line above `before` that reads like a question; a numbered line is a list item, never the question. */
function findQuestion(rows, before) {
  for (let index = before - 1; index >= 0; index -= 1) {
    if (rows[index].option === null && isQuestion(rows[index].text)) return clip(tidy(rows[index].text), QUESTION_MAX)
  }
  return ''
}

/**
 * Reads the approval prompt at the bottom of a terminal screen.
 *
 * - A numbered menu (`❯ 1. Yes`, `› 1.`, `> 1)`, `▶ 2.`, `1、是`): one option per line, `key` is the number as the contract's
 *   Key enum spells it ('1'..'4'); more than four options keep the first four and set `truncated`. `selected` is the line
 *   the cursor glyph is on.
 * - A y/n prompt (`(y/n)`, `[Y/n]`, `[y/N]`): options y (allow) and n (deny).
 * - Anything else: style 'none', no options.
 * Whichever of the two is lower on the screen wins, so an old menu cannot hide the prompt the agent is waiting on now.
 *
 * `question` is the nearest line above the options that ends in a question mark or says "Do you want" / "是否" (for a
 * y/n prompt: the prompt line itself, minus the "(y/n)"); when there is none it is `summary`.
 *
 * @param {string} screenText the pane's visible screen, ANSI allowed
 * @param {{ summary?: string }} [context] `summary`: the pane's own one-line summary, the fallback question
 * @returns {{ question: string, options: { key: string, label: string, intent: 'allow' | 'allow-always' | 'deny' | 'other', selected: boolean }[], style: 'numbered' | 'yn' | 'none', truncated: boolean }}
 */
export function parseApprovalOptions(screenText, { summary } = {}) {
  const fallback = typeof summary === 'string' ? summary.trim() : ''
  const rows = readRows(screenText)
  const menu = findMenu(rows)
  const yesNo = findYesNo(rows)

  if (menu !== null && menu[menu.length - 1] >= yesNo) {
    const listed = menu.map((rowIndex, at) => {
      const { option } = rows[rowIndex]
      let label = option.label
      // Lines between this option and the next are the rest of a wrapped label; lines after the last one are a footer.
      if (at + 1 < menu.length) for (let line = rowIndex + 1; line < menu[at + 1]; line += 1) label = `${label} ${rows[line].text}`
      return { num: option.num, label: tidy(label), selected: option.selected }
    })
    return {
      question: findQuestion(rows, menu[0]) || fallback,
      options: listed.slice(0, KEY_LIMIT).map(({ num, label, selected }) => ({
        key: String(num),
        label: clip(label, LABEL_MAX),
        intent: classifyApprovalIntent(label),
        selected,
      })),
      style: 'numbered',
      truncated: listed.length > KEY_LIMIT,
    }
  }

  if (yesNo >= 0) {
    const own = tidy(rows[yesNo].text.replace(YES_NO, '').replace(YES_NO_BARE, '')).replace(/\s*[:：]$/, '')
    return {
      question: clip(own, QUESTION_MAX) || findQuestion(rows, yesNo) || fallback,
      options: [
        { key: 'y', label: 'Yes', intent: 'allow', selected: false },
        { key: 'n', label: 'No', intent: 'deny', selected: false },
      ],
      style: 'yn',
      truncated: false,
    }
  }

  return { question: fallback, options: [], style: 'none', truncated: false }
}

/**
 * The options of an ACP permission request (`pane.pendingPermission`), in the same shape parseApprovalOptions returns, with
 * style 'acp'. `key` and `optionId` are the request's own option id, which is what the permission route takes; an agent that
 * offered no options gets the two decisions every ACP agent understands (`allow_once` / `reject_once`, no option id).
 * Every option also carries the `requestId` of the request it was read from, so a click can be tied to what the user saw:
 * if another request has replaced it since, the responder refuses instead of approving a request nobody looked at.
 * @param {object} permission `{ requestId, title, command, summary, options?: [{ optionId | id, name | label, kind }] }`
 * @returns {{ question: string, options: { key: string, label: string, intent: 'allow' | 'allow-always' | 'deny' | 'other', selected: boolean, optionId?: string, requestId?: string | number }[], style: 'acp', truncated: false }}
 */
export function approvalOptionsFromPermission(permission) {
  const perm = isObject(permission) ? permission : {}
  const requestId = typeof perm.requestId === 'string' ? text(perm.requestId) : (Number.isFinite(perm.requestId) ? perm.requestId : null)
  const bound = requestId === null ? {} : { requestId }
  const listed = []
  for (const raw of Array.isArray(perm.options) ? perm.options : []) {
    if (!isObject(raw)) continue
    const id = text(raw.optionId) ?? text(raw.id)
    if (id === null) continue
    const label = text(raw.name) ?? text(raw.label) ?? id
    listed.push({ key: id, label, intent: intentOfKind(raw.kind) ?? classifyApprovalIntent(label), selected: false, optionId: id, ...bound })
  }
  const options = listed.length > 0
    ? listed
    : [
        { key: 'allow_once', label: 'Allow', intent: 'allow', selected: false, ...bound },
        { key: 'reject_once', label: 'Deny', intent: 'deny', selected: false, ...bound },
      ]
  const question = text(perm.title) ?? text(perm.toolCall?.title) ?? text(perm.summary) ?? text(perm.command) ?? ''
  return { question: clip(tidy(question), QUESTION_MAX), options, style: 'acp', truncated: false }
}
