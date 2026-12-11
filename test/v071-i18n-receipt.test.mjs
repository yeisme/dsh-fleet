import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { LOCALE_KEY, MESSAGES, createT, detectLocale, normalizeLocale, saveLocale } from '../client/i18n.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EMOJI_RE = /\p{Extended_Pictographic}/u

function loadClientModule(relPath, extraGlobals = {}) {
  const entry = path.join(ROOT, relPath)
  const code = execFileSync(
    'bun',
    [
      '-e',
      `const r = await Bun.build({
        entrypoints: [${JSON.stringify(entry)}],
        target: 'browser',
        format: 'cjs',
        jsx: { runtime: 'automatic', development: false },
        external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
        loader: { '.css': 'text' },
      });
      if (!r.success) throw new Error(r.logs.map((l) => l.message || String(l)).join('\\n'));
      process.stdout.write(await r.outputs[0].text());`,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  )
  const seeds = {
    react: {
      useState: (v) => [v, () => {}],
      useEffect: () => {},
      useMemo: (fn) => fn(),
      useSyncExternalStore: (_sub, get) => get(),
      Component: class {},
    },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' },
    'react-dom': { createPortal: (node) => node },
    '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: () => null },
  }
  const mod = { exports: {} }
  const ctx = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in seeds) return seeds[id]
      throw new Error(`unexpected require: ${id}`)
    },
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Error,
    Promise,
    URL,
    Blob,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  }
  ctx.globalThis = ctx
  vm.runInNewContext(code, ctx, { filename: path.basename(relPath) + '.cjs' })
  return mod.exports
}

function withGlobals(overrides, fn) {
  const prev = {}
  for (const k of Object.keys(overrides)) {
    prev[k] = Object.getOwnPropertyDescriptor(globalThis, k)
    Object.defineProperty(globalThis, k, { value: overrides[k], configurable: true, writable: true })
  }
  try {
    return fn()
  } finally {
    for (const k of Object.keys(overrides)) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k])
      else delete globalThis[k]
    }
  }
}

test('i18n dictionary: zh and en have identical keys, non-empty strings, matching placeholders, and zero duplicates or missing call sites', () => {
  const zhKeys = Object.keys(MESSAGES.zh).sort()
  const enKeys = Object.keys(MESSAGES.en).sort()
  assert.deepEqual(zhKeys, enKeys, 'zh and en key sets must match identically')
  assert.ok(zhKeys.length >= 250, `expected comprehensive UI dictionary, got ${zhKeys.length} keys`)

  const rawSrc = fs.readFileSync(path.join(ROOT, 'client/i18n.js'), 'utf8')
  const start = rawSrc.indexOf('const RAW = `') + 13
  const end = rawSrc.indexOf('`', start)
  const rows = rawSrc.slice(start, end).split(/\n|;/).map((s) => s.trim()).filter(Boolean)
  const seen = new Set()
  for (const row of rows) {
    const parts = row.split('|')
    assert.ok(parts.length === 2 || parts.length === 3, `malformed i18n row: ${row}`)
    assert.ok(!seen.has(parts[0]), `duplicate i18n key in RAW: ${parts[0]}`)
    seen.add(parts[0])
  }

  for (const key of zhKeys) {
    const z = MESSAGES.zh[key]
    const e = MESSAGES.en[key]
    assert.equal(typeof z, 'string', `${key}.zh must be string`)
    assert.equal(typeof e, 'string', `${key}.en must be string`)
    assert.ok(z.trim().length > 0, `${key}.zh must be non-empty`)
    assert.ok(e.trim().length > 0, `${key}.en must be non-empty`)
    assert.ok(!EMOJI_RE.test(z) && !EMOJI_RE.test(e), `${key} must not contain UI emoji`)
    const zVars = [...z.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    const eVars = [...e.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    assert.deepEqual(zVars, eVars, `placeholder mismatch for key "${key}": zh=${zVars} en=${eVars}`)
  }

  const clientFiles = ['store.js', 'icons.jsx', 'engine-bar.jsx', 'herdr-right-tab.jsx', 'herdr-console.jsx', 'runs-view.jsx', 'inspector.jsx', 'palette.jsx', 'receipt-card.jsx', 'main.js']
  for (const file of clientFiles) {
    const src = fs.readFileSync(path.join(ROOT, 'client', file), 'utf8')
    for (const m of src.matchAll(/(?<![\w.])(?:tr|t)\((?:[^,()]+,\s*)?'([^']+)'/g)) {
      assert.ok(m[1] in MESSAGES.zh && m[1] in MESSAGES.en, `missing i18n key "${m[1]}" referenced in client/${file}`)
    }
  }

  const trEn = createT('en-US')
  const trZh = createT('zh-CN')
  assert.equal(trEn('rwo', { x: 'claude-1' }), 'Winner: claude-1')
  assert.equal(trZh('rwo', { x: 'claude-1' }), '胜者：claude-1')
  assert.equal(trEn('rcvs', { p: 2, f: 1 }), '2 pass · 1 fail')
  assert.equal(trZh('rcvs', { p: 2, f: 1 }), '2 通过 · 1 失败')
  assert.equal(normalizeLocale('ZH-Hant'), 'zh')
  assert.equal(normalizeLocale('en-GB'), 'en')
})

test('locale auto-detection precedence and reactive store.setLocale()', () => {
  const mem = new Map()
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)) },
  }

  withGlobals({ localStorage: storage, document: { documentElement: { lang: 'en-US' } }, navigator: { language: 'en-US' } }, () => {
    mem.set(LOCALE_KEY, 'zh')
    assert.equal(detectLocale(), 'zh', 'localStorage overrides document.lang & navigator.language')
    mem.set(LOCALE_KEY, 'en-GB')
    assert.equal(detectLocale(), 'en', 'localStorage en-* resolves to en')
  })

  mem.clear()
  withGlobals({ localStorage: storage, document: { documentElement: { lang: 'zh-CN' } }, navigator: { language: 'en-US' } }, () => {
    assert.equal(detectLocale(), 'zh', 'document.documentElement.lang overrides navigator.language')
  })

  withGlobals({ localStorage: storage, document: { documentElement: { lang: '' } }, navigator: { language: 'zh-TW' } }, () => {
    assert.equal(detectLocale(), 'zh', 'navigator.language zh-* resolves to zh')
  })

  withGlobals({ localStorage: storage, document: { documentElement: { lang: '' } }, navigator: { language: 'fr-FR' } }, () => {
    assert.equal(detectLocale(), 'en', 'non-zh navigator.language defaults to en')
  })

  withGlobals({ localStorage: undefined, document: undefined, navigator: undefined }, () => {
    assert.equal(detectLocale(), 'en', 'missing browser globals degrade safely to en')
  })

  mem.clear()
  const { createFleetStore } = loadClientModule('client/store.js', {
    localStorage: storage,
    document: { documentElement: { lang: 'en' } },
    navigator: { language: 'en-US' },
  })
  const store = createFleetStore({
    getState: async () => ({}),
    listRuns: async () => ({ runs: [] }),
    subscribeEvents: () => () => {},
  })
  assert.equal(store.getSnapshot().locale, 'en')
  let changes = 0
  const off = store.subscribe(() => { changes++ })
  assert.equal(store.setLocale('zh-CN'), 'zh')
  assert.equal(store.getSnapshot().locale, 'zh')
  assert.equal(mem.get(LOCALE_KEY), 'zh')
  assert.equal(changes, 1)
  assert.equal(store.setLocale('zh'), 'zh')
  assert.equal(changes, 1, 'no redundant notification on identical locale')
  assert.equal(store.setLocale('en'), 'en')
  assert.equal(store.getSnapshot().locale, 'en')
  assert.equal(mem.get(LOCALE_KEY), 'en')
  off()
  store.stop?.()

  withGlobals({ localStorage: storage }, () => {
    assert.equal(saveLocale('zh-HK'), 'zh')
    assert.equal(mem.get(LOCALE_KEY), 'zh')
  })
})

test('buildReceiptSvg renders deterministic 840x440 Obsidian Dark SVG in EN and ZH for Parallel and Arena runs', () => {
  const { buildReceiptSvg, sanitizeReceiptText, escapeXml } = loadClientModule('client/receipt-card.jsx')
  assert.equal(escapeXml(`<a & "b" 'c'>`), '&lt;a &amp; &quot;b&quot; &#39;c&#39;&gt;')
  assert.equal(sanitizeReceiptText('EN/ZH i18n & CI/CD Pipeline'), 'EN/ZH i18n & CI/CD Pipeline')

  const arenaRun = {
    id: 'run-arena-1',
    title: 'v0.7.1 Bilingual UI & Receipt',
    mode: 'arena',
    createdAt: 1_000,
    updatedAt: 135_000,
    winnerLaneId: 'lane-a',
    summary: { total: 3, done: 3, changedFiles: 9, added: 412, removed: 108, collisions: 0 },
    lanes: [
      { id: 'lane-a', name: 'claude-impl', kind: 'claude', state: 'done', verify: { status: 'pass' } },
      { id: 'lane-b', name: 'codex-impl', kind: 'codex', state: 'discarded', verify: { status: 'fail' } },
      { id: 'lane-c', name: 'agy-audit', kind: 'agy', state: 'done', verify: { status: 'pass' } },
    ],
  }

  const svgEn = buildReceiptSvg(arenaRun, 'en')
  const svgEnRepeat = buildReceiptSvg(arenaRun, 'en')
  assert.equal(svgEn, svgEnRepeat, 'buildReceiptSvg must be pure and deterministic')
  assert.ok(svgEn.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="840" height="440" viewBox="0 0 840 440">'))
  assert.ok(svgEn.endsWith('</svg>'))
  for (const expected of [
    'dsh-fleet',
    'RUN RECEIPT',
    'Best-of-N Arena',
    '0 collisions',
    'v0.7.1 Bilingual UI &amp; Receipt',
    '3 lanes',
    '2m 14s',
    'Winner: claude-impl',
    '3/3',
    '+412',
    '-108',
    '9 files',
    '2/3',
    '2 pass · 1 fail',
    'Claude',
    'Codex',
    'AGY',
    'github.com/yeisme/dsh-fleet',
  ]) {
    assert.ok(svgEn.includes(expected), `EN Arena SVG missing "${expected}"`)
  }

  const parallelRun = {
    id: 'run-par-2',
    title: '并行编排交付测试',
    mode: 'parallel',
    createdAt: 2_000,
    updatedAt: 49_000,
    summary: { total: 2, done: 2, changedFiles: 4, added: 180, removed: 42, collisions: 2 },
    lanes: [
      { id: 'l1', name: '后端API', kind: 'codex', state: 'done', verify: { status: 'pass' } },
      { id: 'l2', name: '前端UI', kind: 'claude', state: 'done', verify: { status: 'pass' } },
    ],
  }

  const svgZh = buildReceiptSvg(parallelRun, 'zh')
  assert.ok(svgZh.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="840" height="440" viewBox="0 0 840 440">'))
  assert.ok(svgZh.endsWith('</svg>'))
  for (const expected of [
    'dsh-fleet',
    '运行战报',
    'Parallel 并行',
    '冲突 2',
    '并行编排交付测试',
    '2 泳道',
    '47s',
    '2/2',
    '+180',
    '-42',
    '4 文件',
    '2 通过 · 0 失败',
    'Codex',
    'Claude',
    'github.com/yeisme/dsh-fleet',
  ]) {
    assert.ok(svgZh.includes(expected), `ZH Parallel SVG missing "${expected}"`)
  }

  const emptySvg = buildReceiptSvg({}, 'en')
  assert.ok(emptySvg.startsWith('<svg ') && emptySvg.endsWith('</svg>'))
  assert.ok(!emptySvg.includes('NaN') && !emptySvg.includes('undefined'))
})

test('buildReceiptSvg XML escaping and STRICT REDACTION INVARIANT (zero paths, URLs, secrets, prompts, or code leakage)', () => {
  const { buildReceiptSvg } = loadClientModule('client/receipt-card.jsx')
  const hostileRun = {
    id: 'run-hostile',
    title: 'Fix <script>alert(1)</script> in /Users/alice/secret/repo /tmp/dump.log C:\\Users\\bob\\key.pem ~/private/id_rsa https://user:pass@github.com/acme/private.git sk-live-secret123456 Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb password=hunter2 ./src/secret.ts ../.env server/herdr/runs.js',
    mode: 'arena',
    taskPrompt: 'RAW_PROMPT_TOP_SECRET_INSTRUCTIONS do not leak this prompt or const apiKey = "xyz"',
    repoCwd: '/Users/alice/Documents/top-secret-repo',
    baseRef: 'secret/internal-branch',
    createdAt: 1000,
    updatedAt: 12000,
    winnerLaneId: 'l1',
    summary: { total: 2, done: 2, changedFiles: 3, added: 50, removed: 10, collisions: 1 },
    collisions: [{ file: 'server/secret/billing-keys.js', lanes: ['l1', 'l2'] }],
    lanes: [
      {
        id: 'l1',
        name: '<img src=x> /Users/alice/lane1 ghp_1234567890abcdef1234',
        kind: 'claude',
        branch: 'feat/secret-branch-name',
        cwd: '/tmp/worktree-secret-1',
        prompt: 'LANE_PROMPT_SECRET_CODE_SNIPPET function leakMe() {}',
        state: 'done',
        error: 'EACCES /etc/shadow',
        verify: { status: 'pass', command: 'cat /etc/passwd', outputTail: 'VERIFY_TAIL_SECRET_OUTPUT' },
        judge: { verdict: 'approve', summary: 'JUDGE_SUMMARY_SECRET_TEXT' },
        pr: { number: 42, url: 'https://github.com/acme/private-corp/pull/42' },
      },
      {
        id: 'l2',
        name: 'git@github.com:acme/private.git \\\\corp\\share\\db',
        kind: 'codex',
        cwd: 'C:\\Users\\bob\\worktree-2',
        prompt: 'SECOND_LANE_SECRET_PROMPT',
        state: 'done',
        verify: { status: 'fail', outputTail: 'STACK_TRACE_SECRET_LINE' },
      },
    ],
  }

  for (const lang of ['en', 'zh']) {
    const svg = buildReceiptSvg(hostileRun, lang)
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="840" height="440" viewBox="0 0 840 440">'))
    assert.ok(svg.endsWith('</svg>'))

    // Safe XML escaping: zero raw <script or <img tags, zero unescaped ampersands
    assert.ok(!/<script\b/i.test(svg), `raw <script> tag leaked in ${lang} SVG`)
    assert.ok(!/<img\b/i.test(svg), `raw <img> tag leaked in ${lang} SVG`)
    assert.ok(!/&(?!(?:amp|lt|gt|quot|#39);)/.test(svg), `unescaped & entity in ${lang} SVG`)

    // Strict redaction invariant: none of these sensitive tokens/paths/prompts/URLs may ever appear
    const forbidden = [
      '/Users/',
      '/tmp/',
      '/etc/',
      'C:\\Users',
      '\\\\corp',
      '~/private',
      'id_rsa',
      'dump.log',
      'key.pem',
      'secret.ts',
      '.env',
      'server/herdr/runs.js',
      'billing-keys.js',
      'acme/private',
      'user:pass',
      'git@github',
      'sk-live-',
      'ghp_1234',
      'eyJhbGci',
      'Bearer',
      'hunter2',
      'RAW_PROMPT_TOP_SECRET',
      'LANE_PROMPT_SECRET',
      'SECOND_LANE_SECRET_PROMPT',
      'VERIFY_TAIL_SECRET',
      'STACK_TRACE_SECRET',
      'JUDGE_SUMMARY_SECRET',
      'top-secret-repo',
      'secret-branch-name',
      'worktree-secret',
      'cat /etc/passwd',
      'leakMe',
    ]
    for (const needle of forbidden) {
      assert.ok(!svg.includes(needle), `REDACTION VIOLATION in ${lang} SVG: leaked "${needle}"`)
    }
    // Intentional footer URL remains present
    assert.ok(svg.includes('github.com/yeisme/dsh-fleet'))
  }
})

test('UI wiring hygiene: ReceiptModal & i18n toggle stay free of forbidden primitives', () => {
  const receiptSrc = fs.readFileSync(path.join(ROOT, 'client/receipt-card.jsx'), 'utf8')
  const paletteSrc = fs.readFileSync(path.join(ROOT, 'client/palette.jsx'), 'utf8')
  const runsSrc = fs.readFileSync(path.join(ROOT, 'client/runs-view.jsx'), 'utf8')
  for (const [name, src] of [['receipt-card.jsx', receiptSrc], ['palette.jsx', paletteSrc], ['runs-view.jsx', runsSrc]]) {
    assert.ok(!src.includes('dangerouslySetInnerHTML'), `${name} must never use dangerouslySetInnerHTML`)
    assert.ok(!src.includes('backdrop-filter'), `${name} must never use backdrop-filter`)
    assert.ok(!src.includes('<select'), `${name} must never use <select>`)
    assert.ok(!EMOJI_RE.test(src), `${name} must never contain UI emoji`)
  }
  assert.ok(paletteSrc.includes('store.setLocale'), 'palette Settings tab must wire store.setLocale toggle')
  assert.ok(paletteSrc.includes("['zh', '中文']") && paletteSrc.includes("['en', 'English']"), 'palette Settings tab must render 中文 | English toggle')
  assert.ok(runsSrc.includes('ReceiptModal'), 'runs-view must render ReceiptModal')
})
