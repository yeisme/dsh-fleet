import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildExpandedPrompt,
  buildMentionDrillRoot,
  DEFAULT_GUARDRAIL_PRESETS,
  filterPopupOptions,
  filterV6SlashCommands,
  getSlashCommands,
  getV6SlashCommands,
  groupPopupOptions,
  isDestructiveCommand,
  mapXtermDataToHerdrPayload,
  normalizeAnsiForXterm,
  parseOscColor,
  resolveMentionCrumbView,
  SLASH_POPUP_COMMANDS,
} from '../src/fleet/composer-helpers.js'

describe('V6 `@` Breadcrumb Drill-Down (MenuView)', () => {
  const sampleFiles = [
    { path: 'src/fleet/composer.jsx', modified: true },
    { path: 'src/fleet/xterm-terminal.jsx', modified: true },
    { path: 'src/fleet/ansi.js', modified: false },
    { path: 'lib/fleet/pty-bridge.js', modified: false },
    { path: 'README.md', modified: false },
  ]
  const samplePanes = [
    {
      id: 'w1:p1',
      title: 'current',
      sessionTitle: '当前会话',
      agent: { kind: 'agy', name: 'self' },
      status: 'working',
    },
    {
      id: 'w1:p2',
      title: 'agy',
      sessionTitle: '实现 xterm v6 终端',
      taskBrief: '正在接入 FitAddon 与 SSH 交互流',
      agent: { kind: 'claude', name: 'terminal-worker' },
      status: 'working',
    },
    {
      id: 'm:air:w2:p1',
      title: 'codex',
      sessionTitle: '远端 GPU 基准测试',
      taskBrief: '跑通远程构建脚本',
      isRemote: true,
      agent: { kind: 'codex', name: 'gpu-runner' },
      status: 'idle',
    },
  ]
  const sampleWorktrees = [
    { path: '/tmp/demo/dsh-fleet', branch: 'main', head: '1111111aaaa' },
    { path: '/tmp/demo/dsh-fleet-v6', branch: 'feat/v6', head: '2222222bbbb' },
  ]
  const sampleCommits = [
    { sha: 'abcdef123456', author: 'dev', subject: 'feat: add xterm v6' },
  ]

  it('builds hierarchical drillable root with folders, agents (sessionTitle), worktrees, commits, and presets', () => {
    const root = buildMentionDrillRoot({
      files: sampleFiles,
      panes: samplePanes,
      worktrees: sampleWorktrees,
      presets: DEFAULT_GUARDRAIL_PRESETS,
      commits: sampleCommits,
      currentPaneId: 'w1:p1',
    })

    // Root contexts
    const gitNode = root.find((i) => i.id === 'ctx:git')
    assert.equal(gitNode.drill, true)
    assert.equal(gitNode.children.length, 1)
    assert.equal(gitNode.children[0].label, 'abcdef1')

    const wtNode = root.find((i) => i.id === 'ctx:worktree')
    assert.equal(wtNode.drill, true)
    assert.equal(wtNode.children.length, 2)

    const checksNode = root.find((i) => i.id === 'ctx:checks')
    assert.equal(checksNode.drill, true)
    assert.deepEqual(checksNode.children.map((c) => c.id), ['ctx:checks', 'ctx:ci'])

    // Guardrail presets group
    const presetGroup = root.find((i) => i.id === 'group:presets')
    assert.equal(presetGroup.drill, true)
    assert.equal(presetGroup.children.length, DEFAULT_GUARDRAIL_PRESETS.length)

    // Folders sorted with modified folders first (`src` has 2 modified files)
    const srcFolder = root.find((i) => i.id === 'folder:src')
    assert.ok(srcFolder)
    assert.equal(srcFolder.drill, true)
    assert.equal(srcFolder.modified, true)

    // Agents exclude currentPaneId and display real `sessionTitle` + drill into 3 views
    const agents = root.filter((i) => i.kind === 'agent')
    assert.equal(agents.length, 2)
    assert.equal(agents[0].label, '实现 xterm v6 终端')
    assert.equal(agents[0].alias, '@terminal-worker')
    assert.equal(agents[0].drill, true)
    assert.deepEqual(agents[0].children.map((c) => c.view), ['summary', 'diff', 'screen'])
    assert.equal(agents[1].isRemote, true)
  })

  it('resolves multi-level breadcrumb trails and filters within drilled levels', () => {
    const root = buildMentionDrillRoot({
      files: sampleFiles,
      panes: samplePanes,
      worktrees: sampleWorktrees,
      presets: DEFAULT_GUARDRAIL_PRESETS,
      currentPaneId: 'w1:p1',
    })

    // At root with empty query -> no breadcrumb bar
    const atRoot = resolveMentionCrumbView(root, [], '')
    assert.deepEqual(atRoot.crumbs, [])
    assert.ok(atRoot.items.some((i) => i.id === 'folder:src'))

    // Drill into `src` -> `src/fleet`
    const inFleet = resolveMentionCrumbView(root, ['folder:src', 'folder:src/fleet'], '')
    assert.deepEqual(inFleet.crumbs, [
      { label: '全部', value: '', current: false },
      { label: 'src', value: 'folder:src', current: false },
      { label: 'fleet', value: 'folder:src/fleet', current: true },
    ])
    assert.deepEqual(
      inFleet.items.map((i) => i.name),
      ['composer.jsx', 'xterm-terminal.jsx', 'ansi.js'],
    )

    // Filter inside drilled folder
    const filteredInFleet = resolveMentionCrumbView(root, ['folder:src', 'folder:src/fleet'], 'xterm')
    assert.deepEqual(filteredInFleet.items.map((i) => i.name), ['xterm-terminal.jsx'])

    // Drill into an Agent
    const inAgent = resolveMentionCrumbView(root, ['agent:w1:p2'], '')
    assert.equal(inAgent.crumbs.length, 2)
    assert.equal(inAgent.crumbs[1].label, '实现 xterm v6 终端')
    assert.equal(inAgent.crumbs[1].current, true)
    assert.equal(inAgent.items.length, 3)

    // Flat global search from root immediately surfaces nested files without manual drilling
    const rootSearch = resolveMentionCrumbView(root, [], 'composer.jsx')
    assert.deepEqual(rootSearch.crumbs, [])
    assert.equal(rootSearch.items[0].path, 'src/fleet/composer.jsx')
  })

  it('expands V6 chips (folder, preset, commit, agent-view, ci, comment) in buildExpandedPrompt', async () => {
    const chips = [
      { id: 'folder:src/fleet', kind: 'folder', path: 'src/fleet' },
      { id: 'preset:test-first', kind: 'preset', label: '测试先行', promptSnippet: '必须先补齐单测' },
      { id: 'commit:abcdef1', kind: 'commit', sha: 'abcdef1', label: 'abcdef1', description: 'add xterm' },
      { id: 'agent-view:w1:p2:summary', kind: 'agent-view', view: 'summary', paneId: 'w1:p2', content: '正在跑 PTY 测试' },
      { id: 'ctx:ci', kind: 'ci', label: '@ci' },
      { id: 'comment:1', kind: 'comment', file: 'src/fleet/composer.jsx', line: 42, code: 'return null', comment: '这里需要保留焦点' },
    ]
    const expanded = await buildExpandedPrompt('请按约束修复', chips, { pane: { id: 'w1:p1' } })
    assert.match(expanded, /- src\/fleet\/ \(directory\)/)
    assert.match(expanded, /<engineering_guardrails>[\s\S]*必须先补齐单测/)
    assert.match(expanded, /<referenced_commits>[\s\S]*abcdef1: add xterm/)
    assert.match(expanded, /<agent_summary pane="w1:p2">正在跑 PTY 测试<\/agent_summary>/)
    assert.match(expanded, /<ci>[\s\S]*GitHub Actions/)
    assert.match(expanded, /<review_comment location="src\/fleet\/composer\.jsx:42">[\s\S]*这里需要保留焦点/)
    assert.ok(expanded.endsWith('请按约束修复'))
  })
})

describe('V6 `PopupSelectView` filtering, grouping, and slash commands', () => {
  it('defines popup specs for /handoff, /gate, /ssh, and /diff without breaking V5 getSlashCommands', () => {
    assert.deepEqual(Object.keys(SLASH_POPUP_COMMANDS).sort(), ['diff', 'gate', 'handoff', 'ssh'])

    // V5 contract remains untouched
    const v5 = getSlashCommands('agy')
    assert.deepEqual(v5.fleet.map((c) => c.cmd), ['diff', 'tui', 'checks', 'handoff', 'interrupt', 'compact'])

    // V6 extended commands include /gate and /ssh with popup/destructive flags
    const v6 = getV6SlashCommands('agy')
    assert.ok(v6.fleet.some((c) => c.cmd === 'gate' && c.hasPopup === true))
    assert.ok(v6.fleet.some((c) => c.cmd === 'ssh' && c.hasPopup === true))
    assert.ok(v6.fleet.some((c) => c.cmd === 'handoff' && c.hasPopup === true))
    assert.ok(v6.fleet.some((c) => c.cmd === 'interrupt' && c.destructive === true))

    const filtered = filterV6SlashCommands('agy', 'ssh')
    assert.deepEqual(filtered.fleet.map((c) => c.cmd), ['ssh'])
  })

  it('groups options in first-occurrence order without sorting groups or rows', () => {
    const options = [
      { id: '1', label: 'alpha', group: { name: 'remote', label: '远程主机' } },
      { id: '2', label: 'local-shell', group: { name: 'local', label: '本机' } },
      { id: '3', label: 'beta', group: { name: 'remote', label: '远程主机' } },
      { id: '4', label: 'misc' },
    ]
    const groups = groupPopupOptions(options)
    assert.equal(groups.length, 3)
    assert.equal(groups[0].group.name, 'remote')
    assert.deepEqual(groups[0].rows.map((r) => r.id), ['1', '3'])
    assert.equal(groups[1].group.name, 'local')
    assert.deepEqual(groups[1].rows.map((r) => r.id), ['2'])
    assert.equal(groups[2].group, undefined)
    assert.deepEqual(groups[2].rows.map((r) => r.id), ['4'])
  })

  it('filters popup options by substring (label/detail/badge) and fuzzy-label preserving group order', () => {
    const options = [
      { id: 'r1', label: 'air', badge: 'SSH', detail: 'macbook air remote', group: { name: 'remote', label: '远程' } },
      { id: 'l1', label: '本机 Shell', badge: 'LOCAL', detail: 'local zsh', group: { name: 'local', label: '本机' } },
      { id: 'r2', label: 'gpu-box', badge: '只读', detail: 'dev@gpu-box.example', group: { name: 'remote', label: '远程' } },
    ]

    // Empty search returns grouped display order (r1, r2, l1)
    assert.deepEqual(filterPopupOptions(options, '').map((o) => o.id), ['r1', 'r2', 'l1'])

    // Substring match against detail & badge
    assert.deepEqual(filterPopupOptions(options, 'gpu-box.example').map((o) => o.id), ['r2'])
    assert.deepEqual(filterPopupOptions(options, 'local').map((o) => o.id), ['l1'])

    // Fuzzy-label mode preserves group order
    assert.deepEqual(filterPopupOptions(options, 'gbx', 'fuzzy-label').map((o) => o.id), ['r2'])
  })
})

describe('V6 `RiskConfirmation` destructive command detection', () => {
  it('returns confirmation metadata for destructive commands and null for safe commands', () => {
    const intr = isDestructiveCommand('/interrupt')
    assert.ok(intr)
    assert.equal(intr.cmd, 'interrupt')
    assert.equal(intr.severity, 'high')
    assert.ok(intr.title.length > 0 && intr.acknowledgeLabel.length > 0 && intr.confirmLabel.length > 0)

    const disc = isDestructiveCommand('discard')
    assert.ok(disc)
    assert.equal(disc.cmd, 'discard')

    assert.ok(isDestructiveCommand({ cmd: 'close' }))
    assert.ok(isDestructiveCommand('/clear'))

    assert.equal(isDestructiveCommand('/diff'), null)
    assert.equal(isDestructiveCommand('handoff'), null)
    assert.equal(isDestructiveCommand('gate'), null)
    assert.equal(isDestructiveCommand('ssh'), null)
    assert.equal(isDestructiveCommand(''), null)
    assert.equal(isDestructiveCommand(null), null)
  })
})

describe('V6 xterm.js ANSI normalization, OSC color parser & `+` key chord safety', () => {
  it('normalizes raw LF to CRLF without doubling CRLF and preserves ANSI escapes', () => {
    assert.equal(normalizeAnsiForXterm('line1\nline2\n'), 'line1\r\nline2\r\n')
    assert.equal(normalizeAnsiForXterm('line1\r\nline2\nline3\r\n'), 'line1\r\nline2\r\nline3\r\n')
    assert.equal(
      normalizeAnsiForXterm('\x1b[1;32mPASS\x1b[0m\nnext'),
      '\x1b[1;32mPASS\x1b[0m\r\nnext',
    )
    assert.equal(normalizeAnsiForXterm(''), '')
    assert.equal(normalizeAnsiForXterm(null), '')
  })

  it('parses X11 OSC colors cleanly (1:1 DSH terminal-theme.ts)', () => {
    assert.equal(parseOscColor('rgb:ffff/8080/0000'), '#ff8000')
    assert.equal(parseOscColor('rgb:f/0/f'), '#ff00ff')
    assert.equal(parseOscColor('#1a2b3c'), '#1a2b3c')
    assert.equal(parseOscColor('#abc'), '#a0b0c0')
    assert.equal(parseOscColor('rgb:ff/ffff/00'), undefined)
    assert.equal(parseOscColor('not-a-color'), undefined)
  })

  it('maps xterm onData sequences strictly to `+`-separated Herdr key chords (NEVER hyphenated)', () => {
    assert.deepEqual(mapXtermDataToHerdrPayload('\x03'), { type: 'keys', keys: ['ctrl+c'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x04'), { type: 'keys', keys: ['ctrl+d'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1a'), { type: 'keys', keys: ['ctrl+z'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[Z'), { type: 'keys', keys: ['shift+tab'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\t'), { type: 'keys', keys: ['tab'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\r'), { type: 'keys', keys: ['enter'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b'), { type: 'keys', keys: ['esc'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[A'), { type: 'keys', keys: ['up'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[5~'), { type: 'keys', keys: ['pageup'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('\x1b[3~'), { type: 'keys', keys: ['delete'] })
    assert.deepEqual(mapXtermDataToHerdrPayload('hello'), { type: 'text', text: 'hello' })

    // Drops xterm focus reports and protocol replies
    assert.equal(mapXtermDataToHerdrPayload('\x1b[I'), null)
    assert.equal(mapXtermDataToHerdrPayload('\x1b[O'), null)
    assert.equal(mapXtermDataToHerdrPayload('\x1b[<0;12;5M'), null)

    // Verify all control codes Ctrl+A..Ctrl+Z emit `+`-separated chords only
    for (let code = 1; code <= 26; code += 1) {
      const ch = String.fromCharCode(code)
      const res = mapXtermDataToHerdrPayload(ch)
      assert.ok(res && res.type === 'keys')
      for (const k of res.keys) {
        assert.doesNotMatch(k, /^(ctrl|shift|alt|meta)-/i)
      }
    }
  })
})
