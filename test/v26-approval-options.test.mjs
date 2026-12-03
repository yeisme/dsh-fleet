import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { WHITELIST_KEYS } from '../shared/contracts/constants.js'
import { approvalOptionsFromPermission, classifyApprovalIntent, parseApprovalOptions } from '../shared/fleet/approval-options.js'

const source = readFileSync(new URL('../shared/fleet/approval-options.js', import.meta.url), 'utf8')
const INTENTS = ['allow', 'allow-always', 'deny', 'other']
const screen = (...lines) => lines.join('\n')

/** What every parse result must satisfy, whatever the screen: the shape, the intent enum, and keys the contract allows. */
function assertWellFormed(result, context = '') {
  assert.deepEqual(Object.keys(result).sort(), ['options', 'question', 'style', 'truncated'], context)
  assert.ok(['numbered', 'yn', 'none', 'acp'].includes(result.style), context)
  assert.equal(typeof result.question, 'string', context)
  assert.equal(typeof result.truncated, 'boolean', context)
  for (const option of result.options) {
    assert.equal(typeof option.label, 'string', context)
    assert.ok(option.label.length > 0, context)
    assert.ok(INTENTS.includes(option.intent), `${context}: intent ${option.intent}`)
    assert.equal(typeof option.selected, 'boolean', context)
    if (result.style !== 'acp') assert.ok(WHITELIST_KEYS.includes(option.key), `${context}: key ${option.key} is not in the contract's Key enum`)
  }
}
const summarize = (result) => result.options.map((option) => `${option.key}:${option.intent}${option.selected ? '*' : ''}`).join(' ')

// Real-looking screens. Paths are neutral (/repo/demo): this repository is public.
const CLAUDE_BOX = screen(
  '\u001b[38;5;220m╭──────────────────────────────────────────────────────────────╮\u001b[0m',
  '│ Bash command                                                 │',
  '│                                                              │',
  '│   npm test                                                   │',
  '│   Run the unit tests                                         │',
  '│                                                              │',
  '│ Do you want to proceed?                                      │',
  '│ \u001b[36m❯ 1. Yes\u001b[0m                                                       │',
  "│   2. Yes, and don't ask again for npm test commands in /repo/demo │",
  '│   3. No, and tell Claude what to do differently (esc)        │',
  '╰──────────────────────────────────────────────────────────────╯',
)
const CLAUDE_PLAIN = screen(
  ' Edit file',
  ' src/index.ts',
  '',
  ' Do you want to make this edit to src/index.ts?',
  ' ❯ 1. Yes',
  '   2. Yes, allow all edits during this session (shift+tab)',
  '   3. No, and tell Claude what to do differently (esc)',
  '',
  ' Esc to cancel',
)
const CODEX = screen(
  '  Would you like to run the following command?',
  '',
  '  Reason: inspect the working tree',
  '  $ git status',
  '',
  '› 1. Yes, proceed (y)',
  "  2. Yes, and don't ask again for commands that start with `git status` (p)",
  '  3. No, and tell Codex what to do differently (esc)',
  '',
  '  Press enter to confirm or esc to cancel',
)
const GEMINI = screen(
  '│ Apply this change?                │',
  '│ ● 1. Yes, allow once              │',
  '│   2. Yes, allow always            │',
  '│   3. Modify with external editor  │',
  '│   4. No, suggest changes (esc)    │',
)
const CHINESE_MENU = screen('是否允许执行该命令？', '❯ 1. 是', '  2. 是，且本次会话不再询问', '  3. 否，告诉 Claude 应该怎么做（esc）')

describe('numbered menus', () => {
  it('reads a Claude Code dialog drawn in a box, with colours: question, options, intents and the cursor line', () => {
    const result = parseApprovalOptions(CLAUDE_BOX)
    assertWellFormed(result)
    assert.deepEqual(result, {
      question: 'Do you want to proceed?',
      options: [
        { key: '1', label: 'Yes', intent: 'allow', selected: true },
        { key: '2', label: "Yes, and don't ask again for npm test commands in /repo/demo", intent: 'allow-always', selected: false },
        { key: '3', label: 'No, and tell Claude what to do differently (esc)', intent: 'deny', selected: false },
      ],
      style: 'numbered',
      truncated: false,
    })
  })

  it('reads the same dialog without the box, and keeps the hint text in the label', () => {
    const result = parseApprovalOptions(CLAUDE_PLAIN)
    assertWellFormed(result)
    assert.equal(result.question, 'Do you want to make this edit to src/index.ts?')
    assert.equal(summarize(result), '1:allow* 2:allow-always 3:deny')
    assert.equal(result.options[1].label, 'Yes, allow all edits during this session (shift+tab)')
    assert.equal(result.truncated, false)
  })

  it('reads a Codex menu (the cursor is ›), and its footer is not an option', () => {
    const result = parseApprovalOptions(CODEX)
    assertWellFormed(result)
    assert.equal(result.question, 'Would you like to run the following command?')
    assert.equal(summarize(result), '1:allow* 2:allow-always 3:deny')
    assert.deepEqual(result.options.map((option) => option.label), [
      'Yes, proceed (y)',
      "Yes, and don't ask again for commands that start with `git status` (p)",
      'No, and tell Codex what to do differently (esc)',
    ])
  })

  it('reads a Gemini style menu: a filled circle marks the line, four options, one of them "other"', () => {
    const result = parseApprovalOptions(GEMINI)
    assertWellFormed(result)
    assert.equal(result.question, 'Apply this change?')
    assert.equal(summarize(result), '1:allow* 2:allow-always 3:other 4:deny')
  })

  it('reads a Chinese menu', () => {
    const result = parseApprovalOptions(CHINESE_MENU)
    assertWellFormed(result)
    assert.equal(result.question, '是否允许执行该命令？')
    assert.deepEqual(result.options.map((option) => option.label), ['是', '是，且本次会话不再询问', '否，告诉 Claude 应该怎么做（esc）'])
    assert.equal(summarize(result), '1:allow* 2:allow-always 3:deny')
  })

  it('reads a screen full of terminal escapes: colours, cursor moves, private modes, character sets, titles and hyperlinks', () => {
    const noisy = screen(
      '\u001b]0;claude: /repo/demo\u0007\u001b[?25l\u001b[2K\u001b(B\u001b[1m\u001b[38;2;255;193;7mDo you want to proceed?\u001b[0m',
      '\u001b]8;;https://example.invalid/docs\u001b\\\u001b[36m❯ 1. Yes\u001b[39m\u001b]8;;\u001b\\\u0008',
      '\u001b[2m  2. No, and tell Claude what to do differently (esc)\u001b[22m\u0007',
    )
    const result = parseApprovalOptions(noisy)
    assert.equal(result.question, 'Do you want to proceed?')
    assert.deepEqual(result.options.map((option) => option.label), ['Yes', 'No, and tell Claude what to do differently (esc)'])
    assert.equal(summarize(result), '1:allow* 2:deny')
  })

  it('keeps the options even when the screen text is one run of escapes and text with no line structure around it', () => {
    assert.equal(parseApprovalOptions('\u001b[?1049h\u001b[H\u001b[2JContinue? [Y/n]\u001b[?1049l').style, 'yn')
  })

  it('knows the cursor glyphs, the separators and the radio circles', () => {
    for (const glyph of ['❯', '›', '>', '▶', '▸', '►', '➤', '→', '»', '●', '◉']) {
      for (const sep of ['.', ')']) {
        const result = parseApprovalOptions(screen('Proceed?', `${glyph} 1${sep} Yes`, `  2${sep} No`))
        assert.equal(summarize(result), '1:allow* 2:deny', `${glyph} 1${sep}`)
      }
    }
    assert.equal(summarize(parseApprovalOptions(screen('Proceed?', '○ 1. Yes', '◉ 2. No'))), '1:allow 2:deny*')
    assert.equal(summarize(parseApprovalOptions(screen('是否继续？', '1、是', '2、否'))), '1:allow 2:deny')
    assert.equal(summarize(parseApprovalOptions(screen('❯1. Yes', ' 2. No'))), '1:allow* 2:deny', 'no space between the cursor and the number')
  })

  it('selected is only the line the cursor glyph is on: no glyph, nothing selected', () => {
    const result = parseApprovalOptions(screen('Proceed?', '1. Yes', '2. No'))
    assert.deepEqual(result.options.map((option) => option.selected), [false, false])
  })

  it('keeps the first four of more than four, and says it truncated', () => {
    const six = parseApprovalOptions(screen('Pick one?', '1. a', '2. b', '3. c', '4. d', '5. e', '6. f'))
    assertWellFormed(six)
    assert.deepEqual(six.options.map((option) => option.key), ['1', '2', '3', '4'])
    assert.equal(six.truncated, true)
    assert.equal(parseApprovalOptions(screen('Pick one?', '1. a', '2. b', '3. c', '4. d', '5. e')).truncated, true)
    assert.equal(parseApprovalOptions(screen('Pick one?', '1. a', '2. b', '3. c', '4. d')).truncated, false, 'exactly four is not truncated')
    const nine = parseApprovalOptions(screen(...Array.from({ length: 9 }, (_, i) => `${i + 1}. option ${i + 1}`)))
    assert.deepEqual(nine.options.map((option) => option.key), ['1', '2', '3', '4'])
    assert.equal(nine.truncated, true)
  })

  it('needs at least two options, counting up from 1 without a gap: otherwise it is not a menu', () => {
    for (const lines of [['1. Yes'], ['2. a', '3. b'], ['1. a', '3. b'], ['1. a', '1. b']]) {
      const result = parseApprovalOptions(screen('Proceed?', ...lines))
      assert.equal(result.style, 'none', lines.join(' | '))
      assert.deepEqual(result.options, [])
    }
  })

  it('does not take versions, decimals or compact "1.Yes" lines for menu items', () => {
    for (const lines of [['v2.0.1 released', '2.0.1 is out'], ['1.5 seconds', '2.5 seconds'], ['1.Yes', '2.No'], ['12:30 build', '13:30 test']]) {
      assert.equal(parseApprovalOptions(screen('Proceed?', ...lines)).style, 'none', lines.join(' | '))
    }
  })

  it("the agent's own numbered plan above the question is not part of the menu", () => {
    const result = parseApprovalOptions(screen(
      'Here is the plan:', '1. Do A', '2. Do B', 'Would you like to proceed?',
      '❯ 1. Yes, and auto-accept edits', '  2. Yes, and manually approve edits', '  3. No, keep planning',
    ))
    assert.equal(result.question, 'Would you like to proceed?')
    assert.deepEqual(result.options.map((option) => option.label), ['Yes, and auto-accept edits', 'Yes, and manually approve edits', 'No, keep planning'])
  })

  it('a numbered list item is never taken for the question', () => {
    const result = parseApprovalOptions(screen('Plan:', '1. Is this right?', '❯ 1. Yes', '  2. No'), { summary: 'Waiting for you' })
    assert.equal(result.question, 'Waiting for you')
  })

  it('joins a wrapped label (at most two extra lines), but not a footer after the last option', () => {
    const wrapped = parseApprovalOptions(screen(
      'Do you want to proceed?', '❯ 1. Yes',
      "  2. Yes, and don't ask again for commands that start with", '     npm run build in this project',
      '  3. No', '', 'Esc to cancel',
    ))
    assert.deepEqual(wrapped.options.map((option) => option.label), [
      'Yes', "Yes, and don't ask again for commands that start with npm run build in this project", 'No',
    ])
    assert.equal(wrapped.options[1].intent, 'allow-always')
    const tooLong = parseApprovalOptions(screen('Proceed?', '1. Yes', '2. No, because', 'line a', 'line b', 'line c', '3. Maybe'))
    assert.equal(tooLong.style, 'none', 'three stray lines between two options is no longer a wrapped label')
  })

  it('handles CRLF line ends, tabs and non-breaking spaces', () => {
    const result = parseApprovalOptions('Proceed?\r\n ❯ 1. Yes\r\n\t2.\tNo\r\n')
    assert.equal(summarize(result), '1:allow* 2:deny')
    assert.equal(result.question, 'Proceed?')
  })

  it('only looks at the bottom of the screen: a menu scrolled far out of view is history', () => {
    const history = screen('Proceed?', '❯ 1. Yes', '  2. No', ...Array.from({ length: 25 }, (_, i) => `later output ${i}`))
    assert.equal(parseApprovalOptions(history).style, 'none')
    const fresh = screen(...Array.from({ length: 30 }, (_, i) => `earlier output ${i}`), 'Proceed?', '❯ 1. Yes', '  2. No')
    assert.equal(parseApprovalOptions(fresh).style, 'numbered')
  })
})

describe('y/n prompts', () => {
  const prompts = [
    ['Allow Claude to run `npm test`? (y/n)', 'Allow Claude to run `npm test`?'],
    ['Continue? [Y/n]', 'Continue?'],
    ['Overwrite src/a.js? [y/N]', 'Overwrite src/a.js?'],
    ['Proceed? (yes/no)', 'Proceed?'],
    ['Proceed? y/n:', 'Proceed?'],
    ['是否继续？(y/n)', '是否继续？'],
    ['是否继续？（y/n）', '是否继续？'],
    ['是否覆盖该文件？[Y/n]', '是否覆盖该文件？'],
    ['Apply patch [y/n]', 'Apply patch'],
  ]
  for (const [line, question] of prompts) {
    it(`reads "${line}"`, () => {
      const result = parseApprovalOptions(screen('some earlier output', line))
      assertWellFormed(result, line)
      assert.equal(result.style, 'yn')
      assert.equal(result.question, question)
      assert.deepEqual(result.options, [
        { key: 'y', label: 'Yes', intent: 'allow', selected: false },
        { key: 'n', label: 'No', intent: 'deny', selected: false },
      ])
      assert.equal(result.truncated, false)
    })
  }

  it('takes the question from the line above when the marker stands alone', () => {
    const result = parseApprovalOptions(screen('Do you want to delete the build folder', '(y/n)'))
    assert.equal(result.style, 'yn')
    assert.equal(result.question, 'Do you want to delete the build folder')
  })

  it('whichever is lower on the screen wins: a y/n prompt over an old menu, or a menu over an old prompt', () => {
    const promptLast = parseApprovalOptions(screen('Steps:', '1. install', '2. build', 'Proceed? [Y/n]'))
    assert.equal(promptLast.style, 'yn')
    assert.equal(promptLast.question, 'Proceed?')
    const menuLast = parseApprovalOptions(screen('Overwrite old file? (y/n)', 'y', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'))
    assert.equal(menuLast.style, 'numbered')
    assert.equal(menuLast.question, 'Do you want to proceed?')
  })

  it('a prompt scrolled out of the last twenty lines is history', () => {
    const old = screen('Proceed? (y/n)', ...Array.from({ length: 25 }, (_, i) => `output ${i}`))
    assert.equal(parseApprovalOptions(old).style, 'none')
  })
})

describe('nothing to read', () => {
  it('is style none, no options, not truncated, for a screen with no prompt on it', () => {
    for (const text of ['', '   \n\n  ', 'hello world', 'Working...\n\n  esc to interrupt', '$ ls\nfile-a\nfile-b']) {
      assert.deepEqual(parseApprovalOptions(text), { question: '', options: [], style: 'none', truncated: false }, JSON.stringify(text))
    }
  })

  it('survives input that is not a string', () => {
    for (const junk of [undefined, null, 42, {}, [], true]) {
      assert.deepEqual(parseApprovalOptions(junk), { question: '', options: [], style: 'none', truncated: false })
    }
  })

  it('answers with the summary as the question, so a free-text question still has its text', () => {
    assert.deepEqual(
      parseApprovalOptions('What should the new module be called?', { summary: '  What should the new module be called?  ' }),
      { question: 'What should the new module be called?', options: [], style: 'none', truncated: false },
    )
    for (const summary of [undefined, null, 5, {}]) assert.equal(parseApprovalOptions('x', { summary }).question, '')
  })
})

describe('question', () => {
  it('is the nearest line above the options that ends in a question mark, not an older one', () => {
    const result = parseApprovalOptions(screen('Old question?', 'details', 'Do you want to proceed?', '1. Yes', '2. No'))
    assert.equal(result.question, 'Do you want to proceed?')
  })

  it('also counts a line that says "Do you want" or "是否", with no question mark', () => {
    assert.equal(parseApprovalOptions(screen('Do you want to proceed', '1. Yes', '2. No')).question, 'Do you want to proceed')
    assert.equal(parseApprovalOptions(screen('是否允许执行该命令', '1. 是', '2. 否')).question, '是否允许执行该命令')
    assert.equal(parseApprovalOptions(screen('Overwrite src/a.js? (y/N)', '1. Yes', '2. No')).question, 'Overwrite src/a.js? (y/N)', 'a trailing hint still ends like a question')
  })

  it('falls back to the summary when nothing above the options reads like a question', () => {
    const result = parseApprovalOptions(screen('Bash command', 'npm test', '1. Yes', '2. No'), { summary: 'Run npm test' })
    assert.equal(result.question, 'Run npm test')
    assert.equal(parseApprovalOptions(screen('1. Yes', '2. No')).question, '')
  })

  it('is cut to a sane length', () => {
    const long = `Do you want to ${'proceed '.repeat(80)}?`
    const result = parseApprovalOptions(screen(long, '1. Yes', '2. No'))
    assert.ok([...result.question].length <= 240)
    assert.ok(result.question.endsWith('…'))
  })
})

describe('classifyApprovalIntent', () => {
  const table = {
    allow: ['Yes', 'Yes, proceed (y)', 'Yes (recommended)', 'Allow once', 'Allow', 'Approve', 'Accept', 'Proceed', 'Continue', 'Run it', 'OK', 'y', '是', '允许', '允许一次', '同意并继续', '好的', '继续', '确认'],
    'allow-always': [
      "Yes, and don't ask again this session (shift+tab)", 'Yes, allow all edits during this session (shift+tab)', 'Always allow', 'Yes, allow always',
      "Yes, and don’t ask again for this command (a)", 'Yes, and do not ask again', 'Allow for this session', 'Yes, from now on', 'Allow all',
      '是，且本次会话不再询问', '总是允许', '始终允许此命令', '不再询问', '允许全部编辑',
    ],
    deny: [
      'No', 'No, and tell Claude what to do differently (esc)', 'Deny', 'Reject', 'Cancel', "Don't allow", 'Do not run it', 'Decline', 'Skip',
      "No, and don't ask again", 'No, allow nothing all session', '否', '否，告诉 Claude 应该怎么做（esc）', '拒绝', '取消', '不允许', '不同意',
    ],
    other: ['Modify with external editor', 'Tell Claude what to do instead', 'Edit the command', 'Open in editor', '修改命令', '', '   '],
  }
  for (const [intent, labels] of Object.entries(table)) {
    it(`reads ${intent}`, () => {
      for (const label of labels) assert.equal(classifyApprovalIntent(label), intent, JSON.stringify(label))
    })
  }

  it('is never confused by a word that merely contains "all", "no" or "session"', () => {
    for (const label of ['Install the package', 'Call the API', 'Notice this', 'Nothing here']) {
      assert.notEqual(classifyApprovalIntent(label), 'allow-always', label)
    }
    assert.equal(classifyApprovalIntent('Yes, install it'), 'allow')
  })

  it('answers other for anything that is not a string', () => {
    for (const junk of [undefined, null, 7, {}, []]) assert.equal(classifyApprovalIntent(junk), 'other')
  })
})

describe('keys stay inside the contract', () => {
  it('every key of every parse in this file is in the contract Key enum, and the six this file can produce are all there', () => {
    for (const key of ['1', '2', '3', '4', 'y', 'n']) assert.ok(WHITELIST_KEYS.includes(key), key)
    for (const text of [CLAUDE_BOX, CLAUDE_PLAIN, CODEX, GEMINI, CHINESE_MENU, 'Continue? [Y/n]', screen(...Array.from({ length: 9 }, (_, i) => `${i + 1}. option`))]) {
      assertWellFormed(parseApprovalOptions(text), text.slice(0, 30))
    }
  })

  it('never offers a key for an option whose number is past 4, even when the menu goes on', () => {
    const keys = parseApprovalOptions(screen(...Array.from({ length: 12 }, (_, i) => `${i + 1}. option`))).options.map((option) => option.key)
    assert.deepEqual(keys, ['1', '2', '3', '4'])
  })
})

describe('robustness', () => {
  it('is quick on a long run of border characters and on unterminated escape sequences', () => {
    const started = Date.now()
    parseApprovalOptions(screen('│'.repeat(200_000), 'Proceed?', '1. Yes', '2. No'))
    parseApprovalOptions(screen('\u001b]'.repeat(5_000), '\u001b['.repeat(5_000), 'Proceed? (y/n)'))
    parseApprovalOptions('a'.repeat(500_000))
    parseApprovalOptions(`${' '.repeat(100_000)}1. Yes`)
    assert.ok(Date.now() - started < 2_000, `took ${Date.now() - started} ms`)
  })

  it('does not mutate or depend on anything between calls', () => {
    const first = parseApprovalOptions(CLAUDE_BOX)
    first.options.pop()
    first.question = 'changed'
    assert.deepEqual(parseApprovalOptions(CLAUDE_BOX).options.length, 3)
    assert.equal(parseApprovalOptions(CLAUDE_BOX).question, 'Do you want to proceed?')
  })
})

describe('approvalOptionsFromPermission (ACP permission requests)', () => {
  const permission = {
    requestId: '7',
    title: 'Run npm test',
    command: 'npm test',
    options: [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  }

  it("lists the request's own options, keyed by their option ids, with their intent and the request they belong to", () => {
    const result = approvalOptionsFromPermission(permission)
    assertWellFormed(result)
    assert.deepEqual(result, {
      question: 'Run npm test',
      options: [
        { key: 'allow-once', label: 'Allow once', intent: 'allow', selected: false, optionId: 'allow-once', requestId: '7' },
        { key: 'allow-always', label: 'Always allow', intent: 'allow-always', selected: false, optionId: 'allow-always', requestId: '7' },
        { key: 'reject-once', label: 'Reject', intent: 'deny', selected: false, optionId: 'reject-once', requestId: '7' },
      ],
      style: 'acp',
      truncated: false,
    })
  })

  it('binds each option to its request id as the request spells it: a number stays a number, a blank or missing id is left out', () => {
    const idsOf = (requestId) => approvalOptionsFromPermission({ requestId, options: [{ optionId: 'a', name: 'Allow' }] }).options.map((option) => option.requestId)
    assert.deepEqual(idsOf(12), [12])
    assert.deepEqual(idsOf('  abc '), ['abc'])
    for (const requestId of [undefined, null, '', '   ', Number.NaN, Infinity, {}, [], true]) assert.deepEqual(idsOf(requestId), [undefined], String(requestId))
    for (const requestId of [undefined, null, '', Number.NaN]) {
      assert.equal('requestId' in approvalOptionsFromPermission({ requestId }).options[0], false, 'no key at all, not an undefined one')
    }
  })

  it('reads the intent from the kind in either spelling, and from the label when there is no kind', () => {
    const result = approvalOptionsFromPermission({
      options: [
        { optionId: 'a', name: 'x', kind: 'allow-always' },
        { optionId: 'b', name: 'x', kind: 'reject_always' },
        { optionId: 'c', name: 'x', kind: 'cancel' },
        { optionId: 'd', name: 'Yes, and do not ask again' },
        { optionId: 'e', name: 'Deny' },
        { optionId: 'f', name: 'Something else', kind: 'unheard_of' },
      ],
    })
    assert.deepEqual(result.options.map((option) => option.intent), ['allow-always', 'deny', 'deny', 'allow-always', 'deny', 'other'])
  })

  it('accepts the id / label spellings, drops options with no id, and falls back to the id as the label', () => {
    const result = approvalOptionsFromPermission({ options: [{ id: 'one', label: 'Allow' }, { name: 'no id' }, { optionId: 'two' }, 'junk', null] })
    assert.deepEqual(result.options.map((option) => [option.key, option.label]), [['one', 'Allow'], ['two', 'two']])
  })

  it('offers the two decisions every ACP agent understands when the request lists no options (still bound to its request)', () => {
    for (const [bare, bound] of [[{ requestId: '1' }, { requestId: '1' }], [{ options: [] }, {}], [{ options: 'nope' }, {}], [{}, {}], [null, {}], [undefined, {}], ['x', {}]]) {
      const result = approvalOptionsFromPermission(bare)
      assertWellFormed(result)
      assert.deepEqual(result.options, [
        { key: 'allow_once', label: 'Allow', intent: 'allow', selected: false, ...bound },
        { key: 'reject_once', label: 'Deny', intent: 'deny', selected: false, ...bound },
      ])
      assert.equal(result.style, 'acp')
    }
  })

  it('the question comes from the title, then the tool call, the summary and the command', () => {
    assert.equal(approvalOptionsFromPermission({ title: 'T', summary: 'S', command: 'C' }).question, 'T')
    assert.equal(approvalOptionsFromPermission({ toolCall: { title: 'TC' }, summary: 'S', command: 'C' }).question, 'TC')
    assert.equal(approvalOptionsFromPermission({ summary: 'S', command: 'C' }).question, 'S')
    assert.equal(approvalOptionsFromPermission({ command: 'C' }).question, 'C')
    assert.equal(approvalOptionsFromPermission({}).question, '')
  })
})

describe('shared/fleet/approval-options.js stays a pure shared module', () => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '')

  it('imports nothing and touches no clock, randomness, network, storage or Node API', () => {
    assert.doesNotMatch(code, /^\s*import\s/m)
    assert.doesNotMatch(code, /\bimport\s*\(|\brequire\s*\(/)
    assert.doesNotMatch(code, /node:|\bprocess\b|\bBuffer\b|\bglobalThis\b|\bwindow\b|\bdocument\b|\blocalStorage\b|\bfetch\b/)
    assert.doesNotMatch(code, /Date\.now|new Date|Math\.random|performance\./)
  })

  it('runs in a bare JavaScript realm that has no Node or browser API at all', () => {
    const realm = vm.createContext({})
    const api = vm.runInContext(`${source.replace(/^export /gm, '')}\n;({ parseApprovalOptions, classifyApprovalIntent })`, realm)
    const result = api.parseApprovalOptions(CLAUDE_PLAIN)
    assert.equal(result.style, 'numbered')
    assert.equal(result.options.length, 3)
    assert.equal(api.classifyApprovalIntent('No'), 'deny')
  })
})
