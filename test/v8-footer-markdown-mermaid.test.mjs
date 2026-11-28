import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  detectChartableTable,
  extractRuntimeFooter,
  humanizeToolVerb,
  mergeRuntimeInfo,
  parseInlineTokens,
  parseMermaidSpec,
  parseRichMarkdownAst,
  parseScreenDigest,
} from '../src/fleet/screen-digest.js'

describe('V8 universal multi-agent footer extraction & zero-leakage filtering', () => {
  it('extracts GPT-6.2-Sol xhigh + workspaceSlug + branch + Context 39% + warnings from 2-line footer', () => {
    const sample = [
      '已完成结算恢复脚本修复，正在跑回归测试。',
      'GPT-6.2-Sol xhigh · seedance-settle-recovery-20261128 · fix/settlement-recovery-20261128 · Context 39% …',
      '← for agents · ? for shortcuts   ⚠ 1 warning · f2 to view',
    ].join('\n')

    const res = extractRuntimeFooter(sample)
    assert.ok(res.runtime)
    assert.equal(res.runtime.model, 'GPT-6.2-Sol')
    assert.equal(res.runtime.effort, 'xhigh')
    assert.equal(res.runtime.workspaceSlug, 'seedance-settle-recovery-20261128')
    assert.equal(res.runtime.branch, 'fix/settlement-recovery-20261128')
    assert.equal(res.runtime.contextPercent, 39)
    assert.deepEqual(res.runtime.warnings, { count: 1, hint: 'f2 to view' })

    // Verify parseScreenDigest strips 100% of both footer lines while keeping real dialogue
    const blocks = parseScreenDigest(sample)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].kind, 'text')
    assert.equal(blocks[0].body, '已完成结算恢复脚本修复，正在跑回归测试。')

    const joined = blocks.map((b) => `${b.title || ''} ${b.body}`).join('\n')
    for (const forbidden of [
      'GPT-6.2-Sol',
      'seedance-settle-recovery-20261128',
      'fix/settlement-recovery-20261128',
      'Context 39%',
      'for agents',
      'for shortcuts',
      '1 warning',
      'f2 to view',
    ]) {
      assert.equal(joined.includes(forbidden), false, `must not leak footer fragment: ${forbidden}`)
    }
  })

  it('propagates V8 footer fields through mergeRuntimeInfo while preserving V7 compatibility', () => {
    const merged = mergeRuntimeInfo(
      {
        mode: null,
        profile: null,
        model: 'GPT-6.2-Sol',
        effort: 'xhigh',
        workspaceSlug: 'seedance-settle-recovery-20261128',
        branch: 'fix/settlement-recovery-20261128',
        contextPercent: 39,
        warnings: { count: 1, hint: 'f2 to view' },
        raw: 'GPT-6.2-Sol xhigh · seedance-settle-recovery-20261128 · fix/settlement-recovery-20261128 · Context 39% …',
      },
      null,
    )
    assert.equal(merged.model, 'GPT-6.2-Sol')
    assert.equal(merged.effort, 'xhigh')
    assert.equal(merged.workspaceSlug, 'seedance-settle-recovery-20261128')
    assert.equal(merged.branch, 'fix/settlement-recovery-20261128')
    assert.equal(merged.contextPercent, 39)
    assert.deepEqual(merged.warnings, { count: 1, hint: 'f2 to view' })
  })
})

describe('V8 recursive inline Markdown tokenizer (parseInlineTokens)', () => {
  it('parses nested inline code inside bold with ZERO leaked raw backticks', () => {
    const tokens = parseInlineTokens('**Wave 2 集成（含彻底删除 `gates-panel.jsx`）**')
    assert.equal(tokens.length, 1)
    assert.equal(tokens[0].type, 'strong')
    assert.deepEqual(tokens[0].children, [
      { type: 'text', text: 'Wave 2 集成（含彻底删除 ' },
      { type: 'code', text: 'gates-panel.jsx' },
      { type: 'text', text: '）' },
    ])

    // Confirm no text token leaks raw backticks
    const allText = tokens[0].children
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('')
    assert.equal(allText.includes('`'), false)
  })

  it('parses file:// links into clickable file-link chips with path and line range', () => {
    const tokens = parseInlineTokens('详见 [walkthrough.md](file:///tmp/demo/walkthrough.md#L10-L20) 与 [stage.jsx](file:///repo/workspace/src/fleet/stage.jsx#L12-L30)')
    const fileLinks = tokens.filter((t) => t.type === 'file-link')
    assert.equal(fileLinks.length, 2)
    assert.equal(fileLinks[0].label, 'walkthrough.md')
    assert.equal(fileLinks[0].path, '/tmp/demo/walkthrough.md')
    assert.equal(fileLinks[0].lines, 'L10-L20')

    assert.equal(fileLinks[1].label, 'stage.jsx')
    assert.equal(fileLinks[1].relPath, 'src/fleet/stage.jsx')
    assert.equal(fileLinks[1].lines, 'L12-L30')
  })

  it('parses http/https links safely, rejects javascript: XSS, and parses Unicode progress bars', () => {
    const tokens = parseInlineTokens(
      '参考 [**文档**](https://example.com/docs) 安全 [bad](javascript:alert(1)) 进度 ████░░ 78% 完成',
    )
    const link = tokens.find((t) => t.type === 'link')
    assert.ok(link)
    assert.equal(link.href, 'https://example.com/docs')
    assert.equal(link.children[0].type, 'strong')

    assert.equal(tokens.some((t) => t.href && t.href.startsWith('javascript:')), false)

    const bar = tokens.find((t) => t.type === 'bar')
    assert.ok(bar)
    assert.equal(bar.percent, 78)
    assert.equal(bar.raw, '████░░ 78%')
  })

  it('handles nested strike, italic, and bold combinations', () => {
    const tokens = parseInlineTokens('~~旧方案~~ **新 *斜体* 方案**')
    assert.equal(tokens[0].type, 'del')
    const strong = tokens.find((t) => t.type === 'strong')
    assert.ok(strong)
    assert.ok(strong.children.some((c) => c.type === 'em' && c.children[0].text === '斜体'))
  })
})

describe('V8 multi-level nested lists, Mermaid blocks & chartable GFM tables (parseRichMarkdownAst)', () => {
  it('parses 3-level nested lists with mixed tasklists and continuation lines accurately', () => {
    const md = [
      '- [x] Level 1 done task',
      '  - Level 2 bullet A',
      '    1. Level 3 ordered one',
      '    2. Level 3 ordered two',
      '  - [ ] Level 2 open task',
      '    continuation detail line',
      '- Level 1 second item',
    ].join('\n')

    const ast = parseRichMarkdownAst(md)
    assert.equal(ast.length, 1)
    assert.equal(ast[0].type, 'ul')
    assert.equal(ast[0].hasTasks, true)
    assert.equal(ast[0].items.length, 2)

    const root0 = ast[0].items[0]
    assert.deepEqual(root0.task, { checked: true })
    assert.equal(root0.text, 'Level 1 done task')
    assert.equal(root0.children.length, 1)

    const lvl2 = root0.children[0]
    assert.equal(lvl2.type, 'ul')
    assert.equal(lvl2.hasTasks, true)
    assert.equal(lvl2.items.length, 2)
    assert.equal(lvl2.items[0].text, 'Level 2 bullet A')

    const lvl3 = lvl2.items[0].children[0]
    assert.equal(lvl3.type, 'ol')
    assert.equal(lvl3.items.length, 2)
    assert.equal(lvl3.items[0].text, 'Level 3 ordered one')
    assert.equal(lvl3.items[1].text, 'Level 3 ordered two')

    assert.deepEqual(lvl2.items[1].task, { checked: false })
    assert.match(lvl2.items[1].text, /Level 2 open task/)
    assert.match(lvl2.items[1].text, /continuation detail line/)

    assert.equal(ast[0].items[1].text, 'Level 1 second item')
  })

  it('tags mermaid fenced blocks and detects chartable numeric GFM tables with alignments', () => {
    const md = [
      '## 性能总览',
      '',
      '> [!TIP]',
      '> 缓存命中率保持在 85% 以上。',
      '',
      '| 模块 | 耗时 (ms) | 缓存命中 |',
      '| :--- | ---: | ---: |',
      '| Chat | 42 | 92% |',
      '| Topology | 68 | 86% |',
      '| Monitor | 55 | 89% |',
      '',
      '```mermaid',
      'flowchart TD',
      '  A[输入] --> B[渲染]',
      '```',
    ].join('\n')

    const ast = parseRichMarkdownAst(md)
    const table = ast.find((b) => b.type === 'table')
    assert.ok(table)
    assert.deepEqual(table.alignments, ['left', 'right', 'right'])
    assert.equal(table.chartable, true)
    assert.equal(table.chartMeta.labelCol, 0)
    assert.equal(table.chartMeta.valueCols.length, 2)
    assert.equal(table.chartMeta.valueCols[0].isPercent, false)
    assert.equal(table.chartMeta.valueCols[1].isPercent, true)
    assert.equal(table.chartMeta.data.length, 3)

    const mermaid = ast.find((b) => b.type === 'mermaid')
    assert.ok(mermaid)
    assert.match(mermaid.content, /flowchart TD/)

    const alert = ast.find((b) => b.type === 'alert')
    assert.ok(alert)
    assert.equal(alert.alertKind, 'tip')

    // Pure text table should NOT be marked chartable
    const nonNumeric = detectChartableTable(
      ['模块', '状态', '说明'],
      [
        ['Auth', 'Done', '已上线'],
        ['Billing', 'Pending', '排期中'],
      ],
    )
    assert.equal(nonNumeric.chartable, false)
  })
})

describe('V8 Mermaid diagram parser (parseMermaidSpec)', () => {
  it('parses flowchart TD with subgraphs, shapes, labeled edges, and & fan-out', () => {
    const code = [
      'flowchart TD',
      '  subgraph Engines["Bundled Engines"]',
      '    EC["ECharts 5\\nCanvas"]',
      '    TH(["Three.js 3D"])',
      '  end',
      '  EC -->|renders| MON[Monitor] & CHAT[Chat]',
      '  TH -.-> TOPO{Topology}',
    ].join('\n')

    const spec = parseMermaidSpec(code)
    assert.ok(spec)
    assert.equal(spec.type, 'flowchart')
    assert.equal(spec.direction, 'TD')
    assert.equal(spec.subgraphs.length, 1)
    assert.equal(spec.subgraphs[0].title, 'Bundled Engines')
    assert.deepEqual(spec.subgraphs[0].nodeIds, ['EC', 'TH'])
    assert.equal(spec.nodes.find((n) => n.id === 'EC').label, 'ECharts 5\nCanvas')
    assert.equal(spec.nodes.find((n) => n.id === 'TH').shape, 'stadium')
    assert.equal(spec.nodes.find((n) => n.id === 'TOPO').shape, 'diamond')
    assert.equal(spec.edges.length, 3)
    assert.equal(spec.edges[0].from, 'EC')
    assert.equal(spec.edges[0].to, 'MON')
    assert.equal(spec.edges[0].label, 'renders')
    assert.equal(spec.edges[1].to, 'CHAT')
    assert.equal(spec.edges[2].style, 'dotted')
  })

  it('parses sequenceDiagram, stateDiagram-v2, erDiagram, xychart-beta, and pie', () => {
    const seq = parseMermaidSpec([
      'sequenceDiagram',
      '  participant U as User',
      '  participant A as Agent',
      '  U->>A: Run tests',
      '  Note right of A: Executes node --test',
      '  A-->>U: All green',
    ].join('\n'))
    assert.equal(seq.type, 'sequence')
    assert.equal(seq.participants.length, 2)
    assert.equal(seq.messages.length, 2)
    assert.equal(seq.messages[0].arrow, 'solid')
    assert.equal(seq.messages[1].arrow, 'dashed')
    assert.equal(seq.notes.length, 1)

    const state = parseMermaidSpec([
      'stateDiagram-v2',
      '  [*] --> Idle',
      '  Idle --> Working : prompt',
      '  Working --> Done : finish',
      '  Done --> [*]',
    ].join('\n'))
    assert.equal(state.type, 'state')
    assert.ok(state.states.some((s) => s.isStart))
    assert.ok(state.states.some((s) => s.isEnd))
    assert.equal(state.transitions.length, 4)
    assert.equal(state.transitions[1].label, 'prompt')

    const er = parseMermaidSpec([
      'erDiagram',
      '  HOST ||--o{ PANE : runs',
      '  PANE {',
      '    string id PK',
      '    string status',
      '  }',
    ].join('\n'))
    assert.equal(er.type, 'er')
    assert.equal(er.entities.length, 2)
    assert.equal(er.entities.find((e) => e.id === 'PANE').attributes.length, 2)
    assert.equal(er.relations.length, 1)
    assert.equal(er.relations[0].label, 'runs')

    const xy = parseMermaidSpec([
      'xychart-beta',
      '  title "Token Throughput"',
      '  x-axis [Mon, Tue, Wed]',
      '  y-axis "Tokens (K)" 0 --> 100',
      '  bar [32, 48, 75]',
      '  line [28, 52, 81]',
    ].join('\n'))
    assert.equal(xy.type, 'xychart')
    assert.equal(xy.title, 'Token Throughput')
    assert.deepEqual(xy.xAxis, ['Mon', 'Tue', 'Wed'])
    assert.equal(xy.yAxis, 'Tokens (K)')
    assert.equal(xy.series.length, 2)
    assert.deepEqual(xy.series[0], { type: 'bar', name: 'Bar', data: [32, 48, 75] })
    assert.deepEqual(xy.series[1], { type: 'line', name: 'Line', data: [28, 52, 81] })

    const pie = parseMermaidSpec([
      'pie',
      '  title Tool Mix',
      '  "Read" : 45',
      '  "Edit" : 30',
      '  "Bash" : 25',
    ].join('\n'))
    assert.equal(pie.type, 'pie')
    assert.equal(pie.title, 'Tool Mix')
    assert.deepEqual(pie.slices, [
      { name: 'Read', value: 45 },
      { name: 'Edit', value: 30 },
      { name: 'Bash', value: 25 },
    ])

    assert.equal(parseMermaidSpec('not a valid mermaid diagram'), null)
  })
})

describe('V8 humanized tool verb classifier (humanizeToolVerb)', () => {
  it('maps technical tool names to clean human labels and macOS tones', () => {
    assert.equal(humanizeToolVerb('run_command').label, '运行命令')
    assert.equal(humanizeToolVerb('run_command').tone, 'slate')
    assert.equal(humanizeToolVerb('read_file').label, '读取文件')
    assert.equal(humanizeToolVerb('read_file').tone, 'blue')
    assert.equal(humanizeToolVerb('edit_file').label, '编辑代码')
    assert.equal(humanizeToolVerb('edit_file').tone, 'amber')
    assert.equal(humanizeToolVerb('write_file').label, '写入文件')
    assert.equal(humanizeToolVerb('write_file').tone, 'emerald')
    assert.equal(humanizeToolVerb('search_web').label, '联网检索')
    assert.equal(humanizeToolVerb('search_web').tone, 'teal')
    for (const swarmVerb of ['swarm', 'post_message', 'read_board', 'swarm_wait']) {
      assert.equal(humanizeToolVerb(swarmVerb).label, 'Swarm 编排')
      assert.equal(humanizeToolVerb(swarmVerb).tone, 'violet')
    }
  })
})
