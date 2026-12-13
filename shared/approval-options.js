/**
 * Pure parser detecting live approval / permission prompts from stripped terminal screen text.
 * Extracts structured clickable options (`1-4` or `y/n`) for the inline ApprovalCard.
 */

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g

export function stripAnsi(input) {
  return String(input || '').replace(ANSI_RE, '')
}

const APPROVAL_CUE_RE = /(allow|approve|permission|confirm|proceed|run this command|do you want to|execute|trust|continue|folder|是否允许|确认执行|授权|审批)/i
const NUMBERED_OPT_RE = /^\s*(?:[›❯>▸•]\s*)?([1-4])[.)]\s+(.{2,100})$/
const YN_PROMPT_RE = /(\[y\/n\]|\(y\/n\)|\[Y\/n\]|\(Y\/n\)|yes\s*\/\s*no)/i
const DENY_WORD_RE = /\b(no|back|deny|reject|cancel|abort|decline|esc)\b|拒绝|取消|否/i

export function parseApprovalOptions(screenText) {
  const clean = stripAnsi(screenText)
  if (!clean.trim()) return null

  const rawLines = clean.split(/\r?\n/).map((l) => l.trimEnd())
  // Focus on the bottom 28 non-empty lines where active TUI prompts appear
  const nonEmpty = rawLines.filter((l) => l.trim().length > 0).slice(-28)
  if (nonEmpty.length === 0) return null

  // 1. Numbered selection menu (Claude Code / Codex / AGY TUI prompts)
  const options = []
  let firstOptIdx = -1
  for (let i = 0; i < nonEmpty.length; i += 1) {
    const m = nonEmpty[i].match(NUMBERED_OPT_RE)
    if (m) {
      const key = m[1]
      const label = m[2].trim()
      if (!options.some((o) => o.key === key)) {
        if (firstOptIdx === -1) firstOptIdx = i
        options.push({
          key,
          label,
          sendKeys: [key, 'enter'],
          danger: DENY_WORD_RE.test(label),
        })
      }
    }
  }

  if (options.length >= 2) {
    const contextBefore = nonEmpty.slice(Math.max(0, firstOptIdx - 5), firstOptIdx).join(' ')
    const allLabels = options.map((o) => o.label).join(' ')
    if (APPROVAL_CUE_RE.test(contextBefore) || APPROVAL_CUE_RE.test(allLabels)) {
      const question = nonEmpty[Math.max(0, firstOptIdx - 1)]?.trim() || '等待确认操作'
      return {
        kind: 'numbered',
        question: question.slice(0, 140),
        options,
      }
    }
  }

  // 2. Classic [y/n] confirmation line near the bottom
  const tail = nonEmpty.slice(-6)
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const line = tail[i].trim()
    if (YN_PROMPT_RE.test(line)) {
      return {
        kind: 'yn',
        question: line.slice(0, 140),
        options: [
          { key: 'y', label: '允许 (y)', sendKeys: ['y', 'enter'], danger: false },
          { key: 'n', label: '拒绝 (n)', sendKeys: ['n', 'enter'], danger: true },
        ],
      }
    }
  }

  return null
}
