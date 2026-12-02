import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const plain = (value) => JSON.parse(JSON.stringify(value))

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function createFakeDoc() {
  return {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: {
      clientWidth: 1280,
      clientHeight: 800,
      setAttribute() {},
      getAttribute: () => '',
      classList: { contains: () => false, toggle() {} },
    },
    createElement: (tag) => ({
      tagName: tag,
      dataset: {},
      style: {},
      isConnected: true,
      classList: { contains: () => false, toggle() {} },
      setAttribute() {},
      removeAttribute() {},
      appendChild() {},
      remove() {},
      textContent: '',
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  }
}

function createHookHarness(extraSeeds = {}) {
  const buckets = new Map()
  let activeBucket = null
  let pendingEffects = []

  function getBucket(pathKey) {
    let b = buckets.get(pathKey)
    if (!b) {
      b = { states: [], refs: [], effects: [], cleanups: [], stateIdx: 0, refIdx: 0, effectIdx: 0 }
      buckets.set(pathKey, b)
    }
    return b
  }

  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    type,
    props: {
      ...(props || {}),
      ...(children.length === 1 ? { children: children[0] } : children.length > 1 ? { children } : {}),
    },
  })

  const React = {
    Fragment,
    createElement,
    memo: (comp) => comp,
    forwardRef: (fn) => (props) => fn(props || {}, null),
    createContext: (val) => ({ Provider: ({ children }) => children, _val: val }),
    useContext: (ctx) => ctx?._val,
    Component: class Component { constructor(p) { this.props = p } },
    useState(initial) {
      const b = activeBucket
      const idx = b.stateIdx++
      if (!(idx in b.states)) b.states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        b.states[idx] = typeof next === 'function' ? next(b.states[idx]) : next
      }
      return [b.states[idx], setState]
    },
    useRef(initial) {
      const b = activeBucket
      const idx = b.refIdx++
      if (!(idx in b.refs)) b.refs[idx] = { current: initial }
      return b.refs[idx]
    },
    useEffect(fn, deps) {
      const b = activeBucket
      const idx = b.effectIdx++
      const prev = b.effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      b.effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ b, idx, fn })
    },
    useLayoutEffect(fn, deps) { return this.useEffect(fn, deps) },
    useSyncExternalStore(_sub, getSnap) { return getSnap() },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': { createPortal: (node) => ({ type: '__Portal__', props: { children: node } }) },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
    ...extraSeeds,
  }

  function renderElement(node, depth = 0, pathKey = 'root') {
    if (depth > 40 || node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) {
      return node
        .map((n, i) => renderElement(n, depth + 1, `${pathKey}[${n?.key ?? i}]`))
        .filter((v) => v !== null)
    }
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children, depth + 1, `${pathKey}.F`)
      if (typeof node.type === 'function') {
        if (node.type.prototype && typeof node.type.prototype.render === 'function') {
          const inst = new node.type(node.props || {})
          return renderElement(inst.render(), depth + 1, `${pathKey}/${node.type.name || 'Class'}`)
        }
        const compKey = `${pathKey}/${node.type.name || 'Comp'}${node.key != null ? `:${node.key}` : ''}`
        const prevBucket = activeBucket
        const b = getBucket(compKey)
        b.stateIdx = 0
        b.refIdx = 0
        b.effectIdx = 0
        activeBucket = b
        let out
        try {
          out = node.type(node.props || {})
        } finally {
          activeBucket = prevBucket
        }
        return renderElement(out, depth + 1, compKey)
      }
      const props = node.props ? { ...node.props } : {}
      if (props.ref && typeof props.ref === 'object' && !props.ref.current) {
        props.ref.current = {
          getBoundingClientRect: () => ({ top: 100, bottom: 130, left: 100, right: 240, width: 140, height: 30 }),
          focus() {},
          contains: () => false,
          querySelector: () => null,
        }
      }
      if ('children' in props) props.children = renderElement(props.children, depth + 1, `${pathKey}.${String(node.type)}`)
      return { type: node.type, props }
    }
    return null
  }

  function render(Component, props) {
    pendingEffects = []
    const tree = renderElement({ type: Component, props }, 0, 'root')
    const toRun = pendingEffects
    pendingEffects = []
    for (const item of toRun) {
      if (typeof item.b.cleanups[item.idx] === 'function') item.b.cleanups[item.idx]()
      const cleanup = item.fn()
      item.b.cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : null
    }
    return tree
  }

  function unmount() {
    for (const b of buckets.values()) {
      for (let i = 0; i < b.cleanups.length; i += 1) {
        if (typeof b.cleanups[i] === 'function') b.cleanups[i]()
        b.cleanups[i] = null
      }
    }
  }

  return { seeds, render, unmount }
}

function loadBundle(code, seeds, { fileName = 'v22-bundle.js', document = createFakeDoc() } = {}) {
  let handoff
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    setTimeout: () => 0,
    clearTimeout() {},
    document,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: fileName }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`require("${spec}") missed module table`)
  }
  return { id: handoff.id, plugin: handoff.factory(hostRequire) }
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props?.children !== undefined) collectNodes(node.props.children, predicate, out)
  return out
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (typeof node === 'object' && node.props?.children !== undefined) return extractText(node.props.children)
  return ''
}

describe('V22 UnifiedDiffViewer, DSH Highlighter Bridge, TrajectoryCompare & CSS Hard Rules', { skip: !hasBun && 'bun is not installed' }, () => {
  let bridgeCode
  let viewerCode
  let compareCode
  let diffViewCode

  before(() => {
    const compile = (rel) => {
      const res = build(['--entry', path.join(ROOT, rel), '--no-legacy'])
      assert.equal(res.status, 0, `${rel} bundle failed:\n${res.stderr}`)
      return res.code
    }
    bridgeCode = compile('src/ui/dsh-bridge.jsx')
    viewerCode = compile('src/ui/primitives/unified-diff-viewer.jsx')
    compareCode = compile('src/features/teams/trajectory-compare.jsx')
    diffViewCode = compile('src/fleet/diff-view.jsx')
  })

  it('dsh-bridge exports useDshCodeHighlighter, DshTag, DshButton, DshHoverCard with graceful headless fallback', () => {
    // 1. Headless (no DSH primitives)
    const h1 = createHookHarness()
    delete h1.seeds['@deepseek-ai/dsh-client-ui-primitives']
    const { plugin: headless } = loadBundle(bridgeCode, h1.seeds, { fileName: 'v22-bridge-headless.js' })
    for (const name of ['useDshCodeHighlighter', 'DshTag', 'DshButton', 'DshHoverCard']) {
      assert.equal(typeof headless[name], 'function', `dsh-bridge must export ${name}`)
    }
    assert.equal(headless.useDshCodeHighlighter('src/app.ts'), null, 'must return null gracefully without throwing')

    // 2. Host runtime with useCodeHighlighter + languageForPath
    const calledLangs = []
    const h2 = createHookHarness({
      '@deepseek-ai/dsh-client-ui-primitives': {
        languageForPath: (p) => (p.endsWith('.ts') ? 'typescript' : 'text'),
        useCodeHighlighter: (lang) => {
          calledLangs.push(lang)
          return (line) => `shiki:${lang}:${line}`
        },
      },
    })
    const { plugin: hosted } = loadBundle(bridgeCode, h2.seeds, { fileName: 'v22-bridge-hosted.js' })
    const hl = hosted.useDshCodeHighlighter('src/demo.ts')
    assert.equal(typeof hl, 'function')
    assert.deepEqual(calledLangs, ['typescript'])
    assert.equal(hl('const x = 1'), 'shiki:typescript:const x = 1')
  })

  it('UnifiedDiffViewer supports Unified/Split, single-sided auto-collapse, path split, binary/empty/truncated states', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(viewerCode, harness.seeds, { fileName: 'v22-udiff.js' })
    const { UnifiedDiffViewer, splitFilePath } = plugin

    assert.deepEqual(plain(splitFilePath('src/ui/primitives/unified-diff-viewer.jsx')), {
      dir: 'src/ui/primitives/',
      name: 'unified-diff-viewer.jsx',
    })
    assert.deepEqual(plain(splitFilePath('README.md')), { dir: '', name: 'README.md' })

    const files = [
      {
        path: 'src/app/auth.js',
        status: 'M',
        added: 1,
        removed: 1,
        isBinary: false,
        hunks: [
          {
            header: '@@ -1,2 +1,2 @@',
            oldStart: 1,
            newStart: 1,
            lines: [
              { type: 'del', oldNum: 1, newNum: null, text: 'const mode = "old"' },
              { type: 'add', oldNum: null, newNum: 1, text: 'const mode = "new"' },
            ],
          },
        ],
      },
      {
        path: 'src/app/new-file.ts',
        status: 'A',
        added: 2,
        removed: 0,
        isBinary: false,
        hunks: [
          {
            header: '@@ -0,0 +1,2 @@',
            oldStart: 0,
            newStart: 1,
            lines: [
              { type: 'add', oldNum: null, newNum: 1, text: 'export const ok = true' },
              { type: 'add', oldNum: null, newNum: 2, text: 'export const v = 22' },
            ],
          },
        ],
      },
      {
        path: 'assets/logo.png',
        status: 'M',
        added: 0,
        removed: 0,
        isBinary: true,
        hunks: [],
      },
    ]

    const copied = []
    const opened = []
    const props = {
      files,
      truncated: true,
      onCopyPatch: (patch, f) => copied.push({ path: f.path, patch }),
      onOpenFile: (fp) => opened.push(fp),
    }

    // Unified mode (default)
    const t1 = harness.render(UnifiedDiffViewer, props)
    assert.equal(t1.props['data-unified-diff-viewer'], 'true')
    assert.equal(t1.props['data-udiff-mode'], 'unified')
    assert.equal(collectNodes(t1, (n) => n.props?.['data-udiff-truncated'] === 'true').length, 1)
    assert.equal(collectNodes(t1, (n) => n.props?.['data-udiff-state'] === 'binary').length, 1)
    const dirNode = collectNodes(t1, (n) => n.props?.className === 'fl-udiff-dir')[0]
    const nameNode = collectNodes(t1, (n) => n.props?.className === 'fl-udiff-name')[0]
    assert.equal(extractText(dirNode), 'src/app/')
    assert.equal(extractText(nameNode), 'auth.js')

    // Copy patch & open file callbacks
    const copyBtn = collectNodes(t1, (n) => n.props?.['data-udiff-copy-patch'] === 'src/app/auth.js')[0]
    const openBtn = collectNodes(t1, (n) => n.props?.['data-udiff-open-file'] === 'src/app/auth.js')[0]
    copyBtn.props.onClick({ stopPropagation() {} })
    openBtn.props.onClick({ stopPropagation() {} })
    assert.equal(copied.length, 1)
    assert.ok(copied[0].patch.includes('+const mode = "new"'))
    assert.deepEqual(opened, ['src/app/auth.js'])

    // Switch to Split mode: modified file -> split, addition-only file -> single-sided auto-collapse
    const splitBtn = collectNodes(t1, (n) => n.props?.['data-udiff-mode-btn'] === 'split')[0]
    assert.ok(splitBtn)
    splitBtn.props.onClick()
    const tSplit = harness.render(UnifiedDiffViewer, props)
    assert.equal(tSplit.props['data-udiff-mode'], 'split')
    const modCard = collectNodes(tSplit, (n) => n.props?.['data-udiff-file'] === 'src/app/auth.js')[0]
    const addCard = collectNodes(tSplit, (n) => n.props?.['data-udiff-file'] === 'src/app/new-file.ts')[0]
    assert.equal(modCard.props['data-udiff-layout'], 'split')
    assert.equal(addCard.props['data-udiff-layout'], 'single-sided')

    // Empty state
    const tEmpty = harness.render(UnifiedDiffViewer, { files: [], diffText: '' })
    assert.equal(collectNodes(tEmpty, (n) => n.props?.['data-udiff-state'] === 'empty').length, 1)
    harness.unmount()
  })

  it('TrajectoryComparePanel renders UnifiedDiffViewer and supports compare target switching (working-tree / HEAD / checkpoint)', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(compareCode, harness.seeds, { fileName: 'v22-compare.js' })
    const { TrajectoryComparePanel } = plugin

    const diffCalls = []
    const cpList = [
      { id: 'cp-1', sessionId: 's1', cwd: '/repo/demo', branch: 'main', fileCount: 1, turn: 1, step: 2, label: '快照 A', createdAt: 1700000000000 },
      { id: 'cp-2', sessionId: 's1', cwd: '/repo/demo', branch: 'main', fileCount: 2, turn: 2, step: 4, label: '快照 B', createdAt: 1700000060000 },
    ]
    const mockTransport = {
      listCheckpoints: async () => ({ ok: true, checkpoints: cpList }),
      diffCheckpoint: async (id, opts) => {
        diffCalls.push({ id, against: opts?.against ?? 'working-tree' })
        return {
          ok: true,
          stat: '1 file changed, 1 insertion(+)',
          diff: '',
          structuredFiles: [
            {
              path: 'src/demo.js',
              status: 'M',
              added: 1,
              removed: 0,
              isBinary: false,
              hunks: [
                {
                  header: '@@ -1,1 +1,2 @@',
                  oldStart: 1,
                  newStart: 1,
                  lines: [
                    { type: 'add', oldNum: null, newNum: 2, text: `against=${opts?.against ?? 'working-tree'}` },
                  ],
                },
              ],
            },
          ],
        }
      },
    }

    const panelProps = {
      transport: mockTransport,
      tracks: [],
      panes: [],
      initialCheckpoints: cpList,
    }

    const t1 = harness.render(TrajectoryComparePanel, panelProps)
    const diffBtn = collectNodes(t1, (n) => n.props?.['data-tt-cp-diff'] === 'cp-1')[0]
    await diffBtn.props.onClick()
    await flushMicrotasks()

    const tOpen = harness.render(TrajectoryComparePanel, panelProps)
    const udiff = collectNodes(tOpen, (n) => n.props?.['data-unified-diff-viewer'] === 'true')
    assert.equal(udiff.length, 1, 'TrajectoryComparePanel must render UnifiedDiffViewer')
    assert.equal(collectNodes(tOpen, (n) => n.props?.className?.includes('fl-tt-diff-pre')).length, 0, 'raw <pre> diff must be removed')
    assert.ok(extractText(udiff[0]).includes('against=working-tree'))

    // Switch compare target to cp-2
    const targetWrap = collectNodes(tOpen, (n) => n.props?.['data-tt-compare-target'] === 'cp-1')[0]
    assert.ok(targetWrap)
    const pickerTrigger = collectNodes(targetWrap, (n) => n.props?.['aria-label'] === '选择快照对比目标')[0]
    assert.ok(pickerTrigger)
    pickerTrigger.props.onClick()
    harness.render(TrajectoryComparePanel, panelProps) // runs useEffect -> updatePosition()
    const tPickerOpen = harness.render(TrajectoryComparePanel, panelProps)
    const cp2Opt = collectNodes(tPickerOpen, (n) => n.props?.role === 'option' && extractText(n).includes('快照 B'))[0]
    assert.ok(cp2Opt, 'should list other checkpoint in same repo as compare target')
    cp2Opt.props.onClick()
    await flushMicrotasks()

    const tSwitched = harness.render(TrajectoryComparePanel, panelProps)
    const udiff2 = collectNodes(tSwitched, (n) => n.props?.['data-unified-diff-viewer'] === 'true')[0]
    assert.ok(extractText(udiff2).includes('against=cp-2'))
    assert.deepEqual(diffCalls, [
      { id: 'cp-1', against: 'working-tree' },
      { id: 'cp-1', against: 'cp-2' },
    ])
    harness.unmount()
  })

  it('GitDiffView preserves all backwards-compatible exports and removes scattered --dsw-* variables', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(diffViewCode, harness.seeds, { fileName: 'v22-diff-view.js' })
    for (const exp of [
      'parseUnifiedDiff',
      'computeWordDiff',
      'computeDiffStatBlocks',
      'buildDiffReviewPrompt',
      'highlightCodeLine',
      'buildFileTree',
      'buildHunkPatch',
      'formatRelativeTime',
      'GitDiffView',
    ]) {
      assert.equal(typeof plugin[exp], 'function', `diff-view.jsx must preserve export ${exp}`)
    }
    const diffSrc = readFileSync(path.join(ROOT, 'src/fleet/diff-view.jsx'), 'utf8')
    assert.equal(diffSrc.includes('--dsw-'), false, 'diff-view.jsx must use bridged --fl-diff-* / --fleet-* tokens, zero --dsw-*')
  })

  it('enforces V22 CSS budget (<= 198,000 B), exact 13 files, --dsw-* isolation, and hard rules', () => {
    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected 13 CSS files, got ${cssFiles.length}`)

    const stateDoneRe = new RegExp(['state', 'done', ''].join('-'))
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    let totalBytes = 0

    for (const file of cssFiles) {
      const full = path.join(stylesDir, file)
      const size = statSync(full).size
      totalBytes += size
      const css = readFileSync(full, 'utf8')
      assert.doesNotMatch(css, /backdrop-filter/i, `${file}: zero backdrop-filter`)
      assert.equal(stateDoneRe.test(css), false, `${file}: zero state-done-*`)
      if (file !== '00-tokens.css') {
        assert.equal(css.includes('--dsw-'), false, `${file}: zero --dsw-* outside 00-tokens.css`)
      }
      if (file === '12d-composer.css') {
        assert.ok(size <= 4100, `12d-composer.css (${size} B) must remain <= 4,100 B`)
      }
    }
    assert.ok(totalBytes <= 198_000, `total CSS (${totalBytes} B) must stay <= 198,000 B`)

    const tokensCss = readFileSync(path.join(stylesDir, '00-tokens.css'), 'utf8')
    for (const tok of [
      '--fl-diff-add-bg:',
      '--fl-diff-add-gutter:',
      '--fl-diff-add-marker:',
      '--fl-diff-del-bg:',
      '--fl-diff-del-gutter:',
      '--fl-diff-del-marker:',
      '--fl-diff-empty-bg:',
      '--fl-tag-blue-bg:',
      '--fl-tag-indigo-bg:',
      '--fl-tag-purple-bg:',
      '--fl-tag-emerald-bg:',
      '--fl-tag-amber-bg:',
      '--fl-tag-rose-bg:',
      '--fl-tag-teal-bg:',
      '--fl-tag-slate-bg:',
    ]) {
      assert.ok(tokensCss.includes(tok), `00-tokens.css must define ${tok}`)
    }

    for (const rel of [
      'src/ui/dsh-bridge.jsx',
      'src/ui/primitives/unified-diff-viewer.jsx',
      'src/features/teams/trajectory-compare.jsx',
      'src/fleet/diff-view.jsx',
    ]) {
      const src = readFileSync(path.join(ROOT, rel), 'utf8')
      assert.deepEqual(scanText(src, rel), [], `${rel}: zero hard-rule violations`)
      assert.doesNotMatch(src, /backdrop-?filter|backdropFilter/iu, `${rel}: zero backdrop-filter`)
      assert.doesNotMatch(src, /<select\b/iu, `${rel}: zero native <select>`)
      assert.equal(emojiRe.test(src), false, `${rel}: zero UI emoji`)
      assert.equal(stateDoneRe.test(src), false, `${rel}: zero state-done-*`)
      assert.doesNotMatch(src, /\bfetch\s*\(/, `${rel}: zero raw fetch`)
      assert.doesNotMatch(src, /\/plugin\/fleet\//, `${rel}: zero /plugin/fleet/`)
    }
  })
})
