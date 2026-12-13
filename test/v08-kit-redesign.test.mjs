/**
 * v0.8 Lane 1 · open-source DSH UI kit (client/kit/*), redaction invariants, attention sorting,
 * DSH-native CSS overhaul (--dsw-alias-* tokens, hygiene, size) and docs coverage.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as format from '../client/kit/format.js'
import * as audio from '../client/kit/audio.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EMOJI_RE = /\p{Extended_Pictographic}/u
const KIT = path.join(ROOT, 'client/kit')
const CONSUMERS = ['client/palette.jsx', 'client/inspector.jsx', 'client/runs-view.jsx', 'client/engine-bar.jsx', 'client/receipt-card.jsx', 'client/icons.jsx', 'client/main.js']
/** Styles that were exclusive to the retired `client/workbench.jsx` (deleted by v0.8 Lane 2). */
const RETIRED_WORKBENCH_CLASSES = ['f-tm', 'f-wb', 'f-inb', 'f-cv', 'f-msg', 'f-bub', 'f-st', 'f-fold', 'f-fb', 'f-comp', 'f-cbox', 'f-cin', 'f-cfoot', 'f-ks', 'f-cmd', 'f-k', 'f-p3', 'f-sec', 'f-shd', 'f-if', 'f-iacts', 'f-tl', 'f-ap', 'f-modebar', 'f-dpill', 'f-onb-ul']

const css = fs.readFileSync(path.join(ROOT, 'client/styles.css'), 'utf8')
const cssBytes = Buffer.byteLength(css, 'utf8')
const cssClasses = new Set([...css.matchAll(/\.f-[a-zA-Z0-9_-]+/g)].map((m) => m[0].slice(1)))

test('format.js: shortBranch / shortCwd strip prefixes, homes, SSH hosts and worktree roots', () => {
  assert.equal(format.shortBranch('refs/heads/feature/v08'), 'feature/v08')
  assert.equal(format.shortBranch('origin/main'), 'main')
  assert.equal(format.shortBranch('refs/remotes/origin/x'), 'x')
  assert.equal(format.shortBranch('(HEAD detached from 1a2b3c4)'), 'detached@1a2b3c4')
  assert.equal(format.shortBranch('a'.repeat(40)), `…${'a'.repeat(25)}`)
  assert.equal(format.shortBranch('a'.repeat(40), 6), `…${'a'.repeat(5)}`)
  assert.equal(format.shortBranch(null), '')
  assert.equal(format.shortCwd('/Users/yeisme/yunwan/dsh-fleet/'), 'dsh-fleet')
  assert.equal(format.shortCwd('/home/dev/repos/app/src'), 'src')
  assert.equal(format.shortCwd('yeisme@mac-mini:~/.herdr/worktrees/dsh-fleet/v08-lane'), 'dsh-fleet/v08-lane')
  assert.equal(format.shortCwd('/Users/yeisme/.herdr/worktrees/dsh-fleet/lane-1'), 'dsh-fleet/lane-1')
  assert.equal(format.shortCwd('C:\\Users\\bob\\proj'), 'proj')
  assert.equal(format.shortCwd(''), '')
  assert.equal(format.shortCwd('~'), '~')
  for (const out of [format.shortCwd('/Users/secret-user/repo'), format.shortCwd('root@10.0.0.5:/srv/app'), format.shortCwd('C:\\Users\\alice\\x')]) {
    assert.equal(/secret-user|alice|root@|10\.0\.0\.5|\/Users\/|C:\\/.test(out), false, `${out} must not leak identity`)
  }
})

test('format.js: fmtDuration / fmtRelative / fmtDiffStat match the contract shapes', () => {
  assert.equal(format.fmtDuration(12_000), '12s')
  assert.equal(format.fmtDuration(126_000), '2m 06s')
  assert.equal(format.fmtDuration(3_840_000), '1h 04m')
  assert.equal(format.fmtDuration(0), '0s')
  assert.equal(format.fmtDuration(-5), '0s')
  assert.equal(format.fmtDuration(NaN), '0s')
  const now = Date.now()
  assert.equal(format.fmtRelative(now - 10_000, 'zh', now), '刚刚')
  assert.equal(format.fmtRelative(now - 10_000, 'zh-CN', now), '刚刚')
  assert.equal(format.fmtRelative(now - 10_000, 'en', now), 'just now')
  assert.equal(format.fmtRelative(now - 180_000, 'en', now), '3m')
  assert.equal(format.fmtRelative(now - 3 * 3_600_000, 'en', now), '3h')
  assert.equal(format.fmtRelative(now - 2 * 86_400_000, 'en', now), '2d')
  assert.equal(format.fmtRelative(now + 10 ** 9, 'en', now), 'just now')
  assert.equal(format.fmtRelative(0, 'en', now), '')
  assert.equal(format.fmtRelative('abc', 'en', now), '')
  assert.equal(format.fmtDiffStat(14, 15), '+14 -15')
  assert.equal(format.fmtDiffStat(14, 15, 3), '+14 -15 · 3 files')
  assert.equal(format.fmtDiffStat(14, 15, 1), '+14 -15 · 1 file')
  assert.equal(format.fmtDiffStat(0, 0, 2, 'zh'), '2 文件')
  assert.equal(format.fmtDiffStat(0, 0, 0), '')
  assert.equal(format.fmtDiffStat(-3, 0, 0), '')
})

test('format.js: attentionRank ordering + sortAgentsByAttention is stable and non-mutating', () => {
  assert.deepEqual(format.ATTENTION_RANK, { approval: 0, error: 1, running: 2, 'unread-done': 3, idle: 4, offline: 5 })
  const agents = [
    { uid: 'local:3', status: 'idle', completionSeq: 0 },
    { uid: 'local:1', status: 'working' },
    { uid: 'local:2', status: 'waiting' },
    { uid: 'ssh:a:1', status: 'idle', remote: true },
    { uid: 'local:4', status: 'idle', completionSeq: 5 },
    { uid: 'local:5', status: 'crashed' },
    { uid: 'local:6', status: 'running', online: false },
    { uid: 'local:7', hasApprovalPrompt: true, status: 'idle' },
    { uid: 'local:8', unread: true },
  ]
  const seen = { 'local:4': 3 }
  assert.deepEqual(agents.map((a) => format.attentionRank(a, seen)), [4, 2, 0, 4, 3, 1, 5, 0, 3])
  const sorted = format.sortAgentsByAttention(agents, seen)
  assert.deepEqual(sorted.map((a) => a.uid), ['local:2', 'local:7', 'local:5', 'local:1', 'local:4', 'local:8', 'local:3', 'ssh:a:1', 'local:6'])
  assert.equal(agents[0].uid, 'local:3', 'input must not be mutated')
  assert.deepEqual(format.sortAgentsByAttention(null), [])
  const tie = format.sortAgentsByAttention([{ uid: 'b', status: 'idle' }, { uid: 'a', status: 'idle', stateChangeSeq: 9 }, { uid: 'c', status: 'idle', stateChangeSeq: 9 }])
  assert.deepEqual(tie.map((a) => a.uid), ['a', 'c', 'b'], 'equal recency → uid asc')
  const recent = format.sortAgentsByAttention([{ uid: 'z', status: 'idle', stateChangeSeq: 1 }, { uid: 'a', status: 'idle', stateChangeSeq: 5 }])
  assert.deepEqual(recent.map((a) => a.uid), ['a', 'z'], 'higher stateChangeSeq ranks first')
})

test('format.js: redactText strips tokens, secrets, URL credentials, SSH prefixes, homes and absolute paths', () => {
  // fixtures are assembled from fragments so the source never contains a secret-shaped literal
  const ghTok = ['gh', 'p_' + 'Q7'.repeat(11)].join(''), skTok = ['s', 'k-' + 'z9'.repeat(11)].join(''), jwt = ['ey', 'J' + 'a'.repeat(10) + '.' + 'b'.repeat(12) + '.' + 'c'.repeat(8)].join('')
  const kv = ['to', 'ken'].join(''), pw = ['pass', 'word'].join(''), ak = ['AK', 'IA' + 'Q'.repeat(16)].join(''), bearer = ['BT', 'r_' + 'S'.repeat(12)].join('')
  const urlPw = ['pw', '-' + 'P'.repeat(8)].join(''), secretV = ['se', 'cret' + 'V'.repeat(6)].join(''), hunt = ['h', 'unter2'].join('')
  const pem = ['-----BEGIN ', 'RSA PRIVATE KEY-----', '\nMIIEowQ' + 'x'.repeat(40) + '\n', '-----END RSA PRIVATE KEY-----'].join('')
  const raw = [
    'ssh yeisme@mac-mini:~/.herdr/x && cd /Users/yeisme/yunwan/dsh-fleet',
    'curl -H "Authorization: Bearer ' + bearer + '" https://user:' + urlPw + '@api.example.com/v1?' + kv + '=abc',
    [ghTok, skTok, ak, kv + ': ' + secretV, pw + '=' + hunt].join(' '),
    pem, jwt,
    '/opt/homebrew/bin/node -> src/app.js a/b and/or n/m',
  ].join('\n')
  const out = format.redactText(raw)
  for (const leak of ['yeisme', 'mac-mini', '/Users/', ghTok, skTok, ak, jwt.slice(0, 12), 'user:' + urlPw, '?' + kv + '=abc', 'MIIEowQ', 'PRIVATE KEY-----', secretV, hunt, '/opt/homebrew/bin/node']) {
    assert.equal(out.includes(leak), false, `leaked: ${leak.slice(0, 6)}…`)
  }
  assert.match(out, /~\/\.herdr\/x/)
  assert.match(out, /~\/yunwan\/dsh-fleet/)
  assert.match(out, /https:\/\/\[credentials\]@api\.example\.com\/v1/)
  assert.match(out, /\[private key\]/)
  assert.equal((out.match(/\[token\]/g) || []).length, 4, 'github / openai / aws / jwt tokens')
  assert.match(out, /Authorization=\[redacted\]/); assert.equal(out.includes('Bearer'), false, 'bearer header fully redacted')
  assert.match(out, /token=\[redacted\]/)
  assert.match(out, new RegExp(pw + '=\\[redacted\\]'))
  assert.match(out, /…\/node -> src\/app\.js a\/b and\/or n\/m/, 'relative paths and prose survive')
  assert.equal(format.redactText(null), '')
})

test('format.js: buildAgentContextDigest is redacted markdown capped at 2,400 chars in zh and en', () => {
  const ghTok = ['gh', 'p_' + 'Q7'.repeat(11)].join(''), pwTok = ['pass', 'word'].join(''), secretV = ['se', 'cret9'].join(''), turnV = ['x', 'yz123'].join('')
  const agent = { uid: 'local:1', title: 'codex · /Users/yeisme/x', status: 'waiting', hasApprovalPrompt: true, cwd: '/Users/yeisme/yunwan/dsh-fleet', engineLabel: 'Codex' }
  const frame = {
    screen: 'Running tests in /Users/yeisme/yunwan/dsh-fleet\n' + pwTok + '=' + secretV + '\n' + ghTok,
    approval: { text: 'Run rm -rf in /Users/yeisme?', options: ['Allow', { label: 'Deny' }] },
    turns: [{ role: 'user', text: 'fix /Users/yeisme/secret ' + pwTok + '=' + turnV }, { role: 'assistant', text: 'ok' }],
  }
  const diff = { branch: 'feature/' + 'v08-'.repeat(12), added: 14, removed: 15, files: ['a.js', { path: 'b.js' }], pr: { number: 12, state: 'OPEN' } }
  for (const locale of ['en', 'zh']) {
    const d = format.buildAgentContextDigest(agent, frame, diff, locale)
    assert.ok(Array.from(d).length <= format.DIGEST_MAX_CHARS)
    assert.match(d, /^## (Agent context|Agent 上下文): /)
    assert.match(d, /- \*\*(Repo|仓库)\*\*: dsh-fleet/)
    assert.match(d, /#12 OPEN/)
    assert.match(d, /\+14 -15/)
    assert.match(d, /Allow \/ Deny/)
    for (const leak of ['/Users/', 'yeisme', secretV, ghTok, turnV, 'codex · /Users']) assert.equal(d.includes(leak), false, `leaked ${leak.slice(0, 6)}…`)
    assert.equal(/```\n[\s\S]*\n```$/.test(d), true, 'screen excerpt is fenced')
  }
  assert.equal(format.buildAgentContextDigest(null, frame, diff, 'en'), '')
  const zh = format.buildAgentContextDigest(agent, frame, diff, 'zh')
  assert.match(zh, /- \*\*状态\*\*: approval · waiting/)
  assert.match(zh, /2 文件/)
  const big = format.buildAgentContextDigest(agent, { screen: 'x'.repeat(5000) }, null, 'en')
  assert.ok(Array.from(big).length <= 2400 && /…\n```$/.test(big), 'long screens are clamped inside a closed fence')
  const offline = format.buildAgentContextDigest({ uid: 'o', status: 'running', online: false, remote: true, machineLabel: 'gpu-1' }, null, { branch: 'main', changedCount: 1 }, 'en')
  assert.match(offline, /- \*\*State\*\*: offline/); assert.match(offline, /- \*\*Machine\*\*: gpu-1/); assert.match(offline, /- \*\*Branch\*\*: main/); assert.match(offline, /1 file/)
})

/* ---------- primitives.jsx via Bun build + a dependency-aware React hook runtime ---------- */

function createHookRuntime() {
  const slots = [], effects = [], unmount = []
  let cursor = 0, mounted = false, owner = null
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  const effect = (fn, deps) => {
    const i = cursor++, prev = slots[i]
    if (prev && same(prev.deps, deps)) { slots[i] = prev; return }
    effects.push(() => { prev?.cleanup?.(); const c = fn(); slots[i] = { deps, cleanup: typeof c === 'function' ? c : null }; if (mounted) unmount.push(prev?.cleanup) })
  }
  const react = {
    useState(init) { const i = cursor++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }] },
    useRef(init) { const i = cursor++; if (!(i in slots)) slots[i] = { current: init }; return slots[i] },
    useMemo(fn) { const i = cursor++; if (!(i in slots)) slots[i] = fn(); return slots[i] },
    useLayoutEffect: effect, useEffect: effect,
    cloneElement: (el, props) => ({ ...el, props: { ...el.props, ...props } }),
  }
  return {
    react,
    render(Component, props) {
      if (Component !== owner) { for (const c of unmount.splice(0)) { try { c?.() } catch {} }; slots.length = 0; owner = Component }
      cursor = 0; effects.length = 0
      const tree = Component(props)
      mounted = true
      for (const run of effects) run()
      return tree
    },
    dispose() { for (const c of unmount.splice(0)) { try { c?.() } catch {} } },
  }
}

function loadKit({ timers } = {}) {
  const code = execFileSync('bun', ['-e', `const r = await Bun.build({ entrypoints: [${JSON.stringify(path.join(KIT, 'index.js'))}], target: 'browser', format: 'cjs', minify: true,
    jsx: { runtime: 'automatic', development: false }, external: ['react', 'react/jsx-runtime', 'react-dom'] }); if (!r.success) throw new Error(r.logs.map((l) => l.message || String(l)).join('\\n')); process.stdout.write(await r.outputs[0].text());`], { cwd: ROOT, encoding: 'utf8' })
  const rt = createHookRuntime(), jsx = (type, props) => ({ type, props })
  const listeners = new Map(), portals = []
  const win = { innerWidth: 1280, innerHeight: 800, addEventListener: (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn) }, removeEventListener: (ev, fn) => listeners.get(ev)?.delete(fn) }
  const document = { body: {}, activeElement: { focus() {} } }
  const mod = { exports: {} }
  const ctx = {
    module: mod, exports: mod.exports, console, setTimeout: (fn, ms) => { timers?.push({ fn, ms }); return 1 }, clearTimeout: (id) => timers?.clear?.(),
    document, window: win, navigator: { platform: 'MacIntel' }, localStorage: { getItem: () => null, setItem() {} },
    require: (id) => {
      if (id === 'react') return rt.react
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' }
      if (id === 'react-dom') return { createPortal: (node) => { portals.push(node); return node } }
      throw new Error(`unexpected require: ${id}`)
    },
  }
  vm.runInNewContext(code, ctx, { filename: 'kit.cjs' })
  return { kit: mod.exports, rt, win, listeners: (ev) => [...(listeners.get(ev) || [])], fire: (ev, e) => { for (const fn of [...(listeners.get(ev) || [])]) fn(e) }, portals }
}
const resolve = (n) => { if (n && typeof n.type === 'function') { try { return n.type(n.props) } catch { return null } } return n }
const find = (node, pred) => { node = resolve(node); if (!node || typeof node !== 'object') return null; if (Array.isArray(node)) { for (const n of node) { const r = find(n, pred); if (r) return r } return null }; if (pred(node)) return node; return find(node.props?.children, pred) }
const findAll = (node, pred, out = []) => { node = resolve(node); if (!node || typeof node !== 'object') return out; if (Array.isArray(node)) { node.forEach((n) => findAll(n, pred, out)); return out } if (pred(node)) out.push(node); return findAll(node.props?.children, pred, out) }
const byClass = (cls) => (n) => typeof n.type === 'string' && String(n.props?.className || '').split(/\s+/).includes(cls)
const text = (node) => { node = resolve(node); return typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props?.children ? text(node.props.children) : '' }

let loaded = null
const kit = () => (loaded ||= loadKit()).kit

test('primitives.jsx: barrel exports the contract surface and renders DSH-native classes with a11y attributes', () => {
  const K = kit()
  for (const name of ['StatusDot', 'QuietMeta', 'SegSwitch', 'ActionMenu', 'ConfirmAction', 'SlideDrawer', 'EmptyHint', 'ShortcutSheet']) assert.equal(typeof K[name], 'function', name)
  assert.equal(K.CONFIRM_ARM_MS, 4000)
  assert.equal(typeof K.DEFAULT_SHORTCUTS, 'function')
  const L = loaded
  const dot = K.StatusDot({ state: 'approval' })
  assert.equal(dot.props.className, 'f-dot f-dot--needs-you'); assert.equal(dot.props.role, 'img'); assert.equal(dot.props['aria-label'], 'approval')
  assert.equal(K.StatusDot({ state: 'offline', size: 8 }).props.className, 'f-dot f-dot--off'); assert.equal(K.StatusDot({ state: 'offline', size: 8 }).props.style.width, 8)
  assert.equal(K.StatusDot({}).props.className, 'f-dot')
  const iconsSrc = fs.readFileSync(path.join(ROOT, 'client/icons.jsx'), 'utf8')
  assert.match(iconsSrc, /'aria-label': r\['aria-label'\] \?\? ph/, 'Field derives an accessible name from its placeholder')
  const qm = K.QuietMeta({ items: ['2 running', { text: '1 approval', tone: 'wn' }, null, false, '', '+14 -15'] })
  assert.equal(qm.props.className, 'f-qmeta')
  const kids = qm.props.children
  assert.equal(kids.length, 5, '3 items + 2 separators'); assert.equal(kids[1].props.children, '·'); assert.equal(kids[1].props['aria-hidden'], 'true')
  assert.equal(kids[2].props.className, 'f-qmeta-b f-wn'); assert.equal(text(kids[2]), '1 approval')
  assert.equal(K.QuietMeta({ items: [null, false] }), null, 'all-falsy items render nothing')
  const seg = L.rt.render(K.SegSwitch, { items: [['all', 'All'], { id: 'run', label: 'Runs' }], value: 'run', ariaLabel: 'View', onChange() {} })
  assert.equal(seg.props.className, 'f-tabs f-seg'); assert.equal(seg.props.role, 'tablist'); assert.equal(seg.props['aria-label'], 'View')
  const tabs = findAll(seg, (n) => n.props?.role === 'tab')
  assert.deepEqual(tabs.map((t) => t.props.className), ['f-tab f-seg-it', 'f-tab f-seg-it on'])
  assert.deepEqual(tabs.map((t) => t.props.tabIndex), [-1, 0], 'roving tabindex')
  assert.equal(K.EmptyHint({ title: 'No agents', desc: 'Create one' }).props.className, 'f-em f-ehint')
  assert.equal(find(K.EmptyHint({ icon: 'I', title: 'T', desc: 'D', action: 'A' }), byClass('f-ehint-ic')).props['aria-hidden'], 'true')
})

test('primitives.jsx: SegSwitch arrow keys wrap around and select; ConfirmAction is a 4s two-step confirm', () => {
  const timers = [], L = loadKit({ timers }), K = L.kit
  let selected = null
  const seg = L.rt.render(K.SegSwitch, { items: [['a', 'A'], ['b', 'B'], ['c', 'C']], value: 'a', onChange: (id) => { selected = id } })
  seg.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
  assert.equal(selected, 'c', 'wraps backwards')
  seg.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  assert.equal(selected, 'b')
  seg.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  assert.equal(selected, 'b', 'other keys are ignored')

  let confirmed = 0
  const props = { label: 'Delete', armedLabel: 'Click again', onConfirm: () => { confirmed += 1 }, danger: true }
  let btn = L.rt.render(K.ConfirmAction, props)
  assert.equal(btn.type, 'button'); assert.equal(text(btn), 'Delete'); assert.equal(btn.props['aria-pressed'], false); assert.equal(btn.props.className, 'f-b f-cfirm err')
  btn.props.onClick()
  btn = L.rt.render(K.ConfirmAction, props)
  assert.equal(text(btn), 'Click again'); assert.equal(btn.props['aria-pressed'], true); assert.equal(btn.props.className, 'f-b f-cfirm err arm'); assert.equal(btn.props.title, 'Click again')
  assert.equal(timers.length, 1); assert.equal(timers[0].ms, 4000, 'auto-disarm after exactly 4s')
  btn.props.onClick()
  btn = L.rt.render(K.ConfirmAction, props)
  assert.equal(confirmed, 1); assert.equal(text(btn), 'Delete'); assert.equal(btn.props['aria-pressed'], false)
  btn.props.onClick(); btn = L.rt.render(K.ConfirmAction, props); assert.equal(text(btn), 'Click again')
  timers[0].fn(); btn = L.rt.render(K.ConfirmAction, props)
  assert.equal(text(btn), 'Delete', 'timer disarms'); assert.equal(confirmed, 1)
  btn.props.onClick(); btn = L.rt.render(K.ConfirmAction, props); btn.props.onBlur(); btn = L.rt.render(K.ConfirmAction, props)
  assert.equal(text(btn), 'Delete', 'blur disarms')
  btn.props.onClick(); btn = L.rt.render(K.ConfirmAction, props)
  let stopped = false; btn.props.onKeyDown({ key: 'Escape', stopPropagation() { stopped = true } }); btn = L.rt.render(K.ConfirmAction, props)
  assert.equal(text(btn), 'Delete', 'Esc disarms'); assert.equal(stopped, true); assert.equal(confirmed, 1)
  const disabled = L.rt.render(K.ConfirmAction, { ...props, disabled: true, icon: null })
  assert.equal(disabled.props.disabled, true); assert.equal(disabled.props.title, 'Delete')
  L.rt.dispose()
})

test('primitives.jsx: ActionMenu toggles via trigger, portals a menu, closes on Esc/outside-click/selection', () => {
  const L = loadKit(), K = L.kit
  let trigClicks = 0, picked = []
  const trigger = { type: 'button', props: { className: 'f-ib', onClick: () => { trigClicks += 1 } } }
  const items = [{ id: 'a', label: 'Alpha' }, { separatorBefore: true }, { id: 'b', label: 'Beta', separatorBefore: true, onSelect: (id) => picked.push(id), danger: true, hint: '⌘B' }, { id: 'c', label: 'Gamma', disabled: true }]
  const props = { trigger, items, ariaLabel: 'Actions', align: 'right' }
  let tree = L.rt.render(K.ActionMenu, props)
  const trig = tree.props.children[0]
  assert.equal(trig.props['aria-haspopup'], 'menu'); assert.equal(trig.props['aria-expanded'], false); assert.equal(L.portals.length, 0)
  trig.props.onClick({ defaultPrevented: false })
  assert.equal(trigClicks, 1, 'original trigger handler preserved')
  tree = L.rt.render(K.ActionMenu, props)
  assert.equal(tree.props.children[0].props['aria-expanded'], true)
  assert.equal(L.listeners('mousedown').length, 1); assert.equal(L.listeners('keydown').length, 1)
  const menu = tree.props.children[1]
  assert.equal(menu.props.role, 'menu'); assert.equal(menu.props['aria-label'], 'Actions'); assert.equal(menu.props.className, 'f-portal f-menu f-amenu')
  const rows = findAll(menu, (n) => n.props?.role === 'menuitem')
  assert.deepEqual(rows.map((r) => r.props.className), ['f-mr', 'f-mr f-er', 'f-mr'])
  assert.equal(rows[2].props.disabled, true); assert.equal(text(find(rows[1], byClass('f-m'))), '⌘B')
  assert.equal(findAll(menu, byClass('f-ms')).length, 1, 'separator rendered')
  L.fire('mousedown', { target: {} })
  tree = L.rt.render(K.ActionMenu, props)
  assert.equal(tree.props.children[0].props['aria-expanded'], false, 'outside click closes')
  assert.equal(L.listeners('keydown').length, 0, 'listeners removed on close')
  tree.props.children[0].props.onClick({ defaultPrevented: false }); tree = L.rt.render(K.ActionMenu, props)
  let stopped = false; L.fire('keydown', { key: 'Escape', stopPropagation() { stopped = true } })
  assert.equal(stopped, true)
  tree = L.rt.render(K.ActionMenu, props)
  assert.equal(tree.props.children[0].props['aria-expanded'], false, 'Esc closes')
  tree.props.children[0].props.onClick({ defaultPrevented: false }); tree = L.rt.render(K.ActionMenu, props)
  findAll(tree, (n) => n.props?.role === 'menuitem')[1].props.onClick()
  assert.deepEqual(picked, ['b'])
  tree = L.rt.render(K.ActionMenu, props)
  assert.equal(tree.props.children[0].props['aria-expanded'], false, 'selection closes')
  tree.props.children[0].props.onClick({ defaultPrevented: true })
  assert.equal(L.rt.render(K.ActionMenu, props).props.children[0].props['aria-expanded'], false, 'preventDefault on trigger click does not open')
  L.rt.dispose()
})

test('ActionMenu: arrow, Home, and End keys traverse enabled menu items', () => {
  const src = fs.readFileSync(path.join(ROOT, 'client/kit/primitives.jsx'), 'utf8')
  assert.match(src, /const moveMenu = \(e\) => \{/)
  assert.match(src, /\['ArrowDown', 'ArrowUp', 'Home', 'End'\]/)
  assert.match(src, /button\[role="menuitem"\]\:not\(:disabled\)/)
  assert.match(src, /rows\[next\]\?\.focus\?\.\(\)/)
  assert.match(src, /onKeyDown=\{moveMenu\}/)
})

test('primitives.jsx: SlideDrawer & ShortcutSheet portal DSH-native markup, close on Esc and on scrim click', () => {
  const L = loadKit(), K = L.kit
  let closed = 0
  assert.equal(L.rt.render(K.SlideDrawer, { open: false, onClose() {} }), null, 'closed drawer renders nothing')
  const dp = { open: true, title: 'Lane 2', subtitle: 'dsh-fleet · 2 running', actions: null, tabs: [['live', 'Live'], ['diff', 'Diff']], activeTab: 'diff', onTab() {}, onClose: () => { closed += 1 }, footer: null, wide: true, children: 'body' }
  let d = L.rt.render(K.SlideDrawer, dp)
  const aside = find(d, (n) => n.type === 'aside')
  assert.equal(d.props.className, 'f-portal f-bg f-sdraw-wrap'); assert.equal(aside.props.className, 'f-pal f-sdraw wide'); assert.equal(aside.props.role, 'dialog'); assert.equal(aside.props['aria-modal'], 'true'); assert.equal(aside.props.tabIndex, -1)
  assert.equal(find(d, byClass('f-bar')).props.className, 'f-bar f-sdraw-hd'); assert.equal(find(d, byClass('f-sdraw-title')).props.children, 'Lane 2')
  assert.equal(text(find(d, byClass('f-qmeta'))), 'dsh-fleet · 2 running')
  assert.equal(findAll(d, (n) => n.props?.role === 'tab').length, 2); assert.equal(find(d, byClass('f-sc')).props.className, 'f-sc f-sdraw-body')
  const closeBtn = find(d, (n) => n.type === 'button' && n.props['aria-label'] === 'Close'); assert.ok(closeBtn)
  closeBtn.props.onClick(); assert.equal(closed, 1)
  L.fire('keydown', { key: 'Escape' }); assert.equal(closed, 2)
  d.props.onMouseDown({ target: 'scrim', currentTarget: 'scrim' }); assert.equal(closed, 3)
  d.props.onMouseDown({ target: 'panel', currentTarget: 'scrim' }); assert.equal(closed, 3, 'clicks inside the panel do not close')
  assert.equal(L.listeners('keydown').length, 1)
  L.rt.render(K.SlideDrawer, { ...dp, open: false })
  assert.equal(L.listeners('keydown').length, 0, 'listener removed when closed')
  L.rt.dispose()

  assert.equal(L.rt.render(K.ShortcutSheet, { open: false, onClose() {} }), null)
  let sc = 0
  const rows = (locale) => [{ keys: ['Ctrl', 'K'], label: locale === 'zh' ? '面板' : 'Palette' }]
  let sheet = L.rt.render(K.ShortcutSheet, { open: true, locale: 'zh', onClose: () => { sc += 1 }, shortcuts: rows })
  assert.equal(sheet.props.className, 'f-portal f-bg f-ksh-wrap')
  const dialog = find(sheet, (n) => n.props?.role === 'dialog')
  assert.equal(dialog.props.className, 'f-pal f-ksh'); assert.equal(dialog.props['aria-label'], '键盘快捷键'); assert.equal(dialog.props.tabIndex, -1)
  const lis = findAll(sheet, (n) => n.type === 'li')
  assert.equal(lis.length, 1); assert.equal(text(lis[0]), '面板CtrlK', 'shortcut rows resolve with the active locale'); assert.equal(findAll(sheet, (n) => n.type === 'kbd').length, 2)
  sheet.props.onMouseDown({ target: 'scrim', currentTarget: 'scrim' }); assert.equal(sc, 1)
  L.fire('keydown', { key: '?', preventDefault() {} }); assert.equal(sc, 2)
  L.fire('keydown', { key: 'Escape' }); assert.equal(sc, 3)
  L.fire('keydown', { key: 'k' }); assert.equal(sc, 3, 'other keys ignored')
  L.rt.dispose()
  const def = K.DEFAULT_SHORTCUTS('en'), zh = K.DEFAULT_SHORTCUTS('zh')
  assert.equal(def.length, 7); assert.equal(def[0].keys[0], '⌘', 'macOS modifier from navigator.platform'); assert.equal(def[0].label, 'Open command palette')
  assert.equal(zh[0].label, '打开命令面板'); assert.equal(def[5].keys.join('+'), 'Ctrl+Shift+Esc')
  for (const r of [...def, ...zh]) assert.equal(EMOJI_RE.test(r.label) || r.keys.some((k) => EMOJI_RE.test(k)), false)
})

test('overlay focus lifecycle: ShortcutSheet and command palette restore the opener after close', () => {
  const primitives = fs.readFileSync(path.join(ROOT, 'client/kit/primitives.jsx'), 'utf8')
  const palette = fs.readFileSync(path.join(ROOT, 'client/palette.jsx'), 'utf8')
  assert.match(primitives, /lastFocus\.current = globalThis\.document\?\.activeElement/)
  assert.match(primitives, /panel\.current\?\.focus\?\.\(\)/)
  assert.match(primitives, /lastFocus\.current\?\.focus\?\.\(\)/)
  assert.match(palette, /const panel = useRef\(null\), lastFocus = useRef\(null\)/)
  assert.match(palette, /querySelector\?\.\('input:not\(:disabled\), textarea:not\(:disabled\), button:not\(:disabled\)'\)/)
  assert.match(palette, /target\?\.focus\?\.\(\)/)
  assert.match(palette, /return \(\) => lastFocus\.current\?\.focus\?\.\(\)/)
  assert.match(palette, /className: 'f-srch',[\s\S]*'aria-label': tr\('sr'\)/)
  assert.match(palette, /className: 'f-in f-tarea',[\s\S]*'aria-label': tr\('pak'\)/)
  assert.match(palette, /role: 'dialog', 'aria-modal': 'true', 'aria-label': tr\('pl'\), tabIndex: -1/)
})

test('audio.js: muted by default, persists the preference, schedules cues only when enabled and a WebAudio host exists', async () => {
  audio.setAudioEnabled(false)
  assert.equal(audio.isAudioEnabled(), false)
  assert.equal(audio.playCue('done'), false, 'muted → no-op')
  assert.equal(audio.playCue('done'), false, 'node has no AudioContext')
  audio.setAudioEnabled(true)
  assert.equal(audio.isAudioEnabled(), true)
  assert.equal(audio.playCue('nope'), false, 'unknown cue kind')
  assert.equal(audio.playCue('done'), false, 'enabled but headless → safe no-op')
  const made = []
  class FakeAC { constructor() { this.state = 'suspended'; this.currentTime = 1; this.destination = {}; made.push(this) } resume() { this.state = 'running'; return Promise.resolve() } createOscillator() { const o = { frequency: {}, connect() {}, start(t) { this.t0 = t }, stop(t) { this.t1 = t } }; made.push(o); return o } createGain() { const g = { gain: { setValueAtTime() {}, exponentialRampToValueAtTime(v) { this.peak = v } }, connect() {} }; made.push(g); return g } }
  const prev = globalThis.AudioContext
  globalThis.AudioContext = FakeAC
  try {
    assert.equal(audio.playCue('approval'), true); assert.equal(made.filter((x) => x.frequency).length, 2, 'approval = 2 rising tones')
    assert.equal(audio.playCue('done'), true); assert.equal(made.filter((x) => x.frequency).length, 3, 'done = 1 tone')
    assert.equal(audio.playCue('error'), true); assert.equal(made.filter((x) => x.frequency).length, 5, 'error = 2 low tones')
    assert.equal(made.filter((x) => x.state).length, 1, 'context is created once and reused')
    assert.equal(made.filter((x) => x.state).length, 1, 'context created once')
    globalThis.AudioContext = function () { throw new Error('blocked') }
    const fresh = await import('../client/kit/audio.js?fresh=1')
    fresh.setAudioEnabled(true)
    assert.equal(fresh.playCue('done'), false, 'constructor failure → false, never throws')
    assert.equal(fresh.isAudioEnabled(), true)
    fresh.setAudioEnabled(false)
  } finally {
    globalThis.AudioContext = prev
    audio.setAudioEnabled(false)
  }
  assert.equal(audio.isAudioEnabled(), false)
})

/* ---------- CSS overhaul + kit hygiene ---------- */

test('styles.css: DSH-native --dsw-alias-* inheritance with Light & Obsidian Dark fallbacks, within budget, zero backdrop-filter', () => {
  assert.ok(cssBytes <= 24_576, `styles.css ${cssBytes} B exceeds 24,576 B`)
  assert.equal(/backdrop-filter/i.test(css), false)
  assert.equal(EMOJI_RE.test(css), false)
  for (const token of ['--dsw-alias-bg-base', '--dsw-alias-bg-module-platform', '--dsw-alias-interactive-bg-hover', '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-alias-border-l3', '--dsw-alias-border-l4', '--dsw-alias-label-primary', '--dsw-alias-label-caption', '--dsw-alias-label-dimmed', '--dsh-font-family-text', '--dsh-font-family-code', '--dsh-font-family-terminal']) {
    assert.ok(css.includes(`var(${token}`), `missing host token ${token}`)
  }
  assert.match(css, /^\.f-root,\.f-portal,\.f-dock,\.f-chip,\.f-rt-chip,\.f-rtab,\.f-con\{/, 'tokens are scoped to the kit roots')
  const dark = css.match(/:is\(body\[data-ds-dark-theme\][^{]*\{([^}]*)\}/)
  assert.ok(dark, 'dark theme block keyed on body[data-ds-dark-theme]')
  for (const v of ['--f0:#111214', '--fg:#f3f4f6', '--fcb:#3b82f6', '--fh:#fff1']) assert.ok(dark[1].includes(v), `obsidian fallback ${v}`)
  assert.equal(/border-left:\s*(?:[2-9]px|[1-9]\d*px)\s+solid\s+var\(--(?:fc|fe|fw|fk|fp|fact|fket|fet|fwt|fkt)\)/.test(css), false, 'no colored left accent stripes')
  assert.equal(/border-left-width:\s*[2-9]px/.test(css), false)
  assert.equal(/box-shadow:\s*0 0 0 1px var\(--fc\)/.test(css), false, 'no accent double rings')
  assert.equal(/\.f-b\.pri\{[^}]*#2563eb/.test(css), false, 'primary CTA uses the token, not a hardcoded blue')
  assert.equal(css.includes('#2563eb'), true, 'light accent fallback stays #2563eb on the host token')
  // the stylesheet is inlined into client.js by scripts/build.mjs → the bundle budget is the real ceiling
  const bundle = fs.readFileSync(path.join(ROOT, 'client.js'))
  // Budget raised 180,000 → 192,000 B: the frozen ACP session sync/lock client surface
  // intentionally grew the generated bundle. scripts/build.mjs caps at CLIENT_MAX_BYTES (256,000),
  // so this stays a real (active) regression gate — just with headroom for that surface.
  assert.ok(bundle.length <= 192_000, `client.js ${bundle.length} B exceeds the 192,000 B gate (CSS ${cssBytes} B)`)
  assert.equal(bundle.includes('backdrop-filter'), false)
})

test('styles.css: every class used by palette/inspector/runs-view/engine-bar/receipt-card still resolves; new v0.8 families exist', () => {
  const used = new Set()
  for (const rel of CONSUMERS) for (const m of fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/\bf-[a-zA-Z0-9_-]+(-)?/g)) used.add(m[0])
  used.delete('f-ks') // main.js only probes classList for the retired workbench key-capture input
  const unresolved = [...used].filter((t) => !cssClasses.has(t) && ![...cssClasses].some((c) => t.endsWith('-') && c.startsWith(t)))
  assert.deepEqual(unresolved, [], `unresolved classes: ${unresolved.join(' ')}`)
  for (const c of ['f-rt-chip', 'f-rtab', 'f-rtab-hd', 'f-rtab-body', 'f-rtab-it', 'f-rtab-ft', 'f-con', 'f-con-hd', 'f-con-list', 'f-con-row', 'f-con-t', 'f-sdraw-wrap', 'f-sdraw', 'f-sdraw-hd', 'f-sdraw-body', 'f-sdraw-ft', 'f-qmeta', 'f-qmeta-sep', 'f-qmeta-b', 'f-seg', 'f-ksh-wrap', 'f-ksh', 'f-ksh-hd', 'f-ksh-list', 'f-ksh-row', 'f-ksh-keys', 'f-cfirm', 'f-amenu', 'f-ehint', 'f-dot--off']) {
    assert.ok(cssClasses.has(c), `new family class .${c} missing`)
  }
  for (const cls of RETIRED_WORKBENCH_CLASSES) {
    assert.equal(cssClasses.has(cls), false, `.${cls} was exclusive to the retired workbench.jsx`)
    if (cls === 'f-ks') continue // main.js probes classList for the retired key-capture input; Lane 2 removes it with workbench.jsx
    for (const rel of CONSUMERS) assert.equal(new RegExp(`(^|[^a-zA-Z0-9_-])${cls}([^a-zA-Z0-9_-]|$)`).test(fs.readFileSync(path.join(ROOT, rel), 'utf8')), false, `${rel} must not rely on retired .${cls}`)
  }
  assert.match(css, /\.f-con-row\{display:grid;/, 'console rows are a linear grid (no cards)')
  assert.match(css, /\.f-qmeta\{[^}]*white-space:nowrap;overflow:hidden\}/, 'QuietMeta is a single quiet line')
})

test('styles.css: native workspace controls wrap at mobile width', () => {
  assert.match(css, /@media\(max-width:650px\)[\s\S]*\.f-section-head\{flex-direction:column\}/)
})

test('icons Tabs: roving focus and arrow navigation are shared by palette, receipt, and inspector tab groups', () => {
  const icons = fs.readFileSync(path.join(ROOT, 'client/icons.jsx'), 'utf8')
  assert.match(icons, /export const Tabs = \(\{ items, value, onChange, ariaLabel \}\)/)
  assert.match(icons, /tabIndex: value === id \? 0 : -1/)
  assert.match(icons, /\['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'\]/)
  assert.match(icons, /onKeyDown: \(event\) => move\(event, index\)/)
  assert.match(icons, /onChange\(items\[next\]\[0\]\)/)
})

test('site showcase: documentation and dynamic output regions expose keyboard-accessible semantics', () => {
  const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8')
  const app = fs.readFileSync(path.join(ROOT, 'site/app.js'), 'utf8')
  assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css\?v=0\.7\.1">/)
  assert.match(html, /<nav class="footer-links" aria-label="Documentation" data-i18n-aria-label="footer\.docsLabel">/)
  assert.match(html, /id="termOutput" tabindex="0" role="region" aria-label="CLI output"/)
  assert.match(app, /class="pg-route-log" tabindex="0" role="region" aria-live="polite" aria-atomic="true" aria-label="\$\{t\('pg\.eng\.requestLog'\)\}"/)
})

test('site showcase: locale changes update accessible labels and metadata with visible copy controls', () => {
  const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8')
  const app = fs.readFileSync(path.join(ROOT, 'site/app.js'), 'utf8')
  assert.match(html, /data-i18n-aria-label="hero\.copyLabel"/)
  assert.match(html, /data-i18n-aria-label="cli\.copyLabel"/)
  assert.match(html, /data-i18n-aria-label="cli\.outputLabel"/)
  assert.match(html, /data-i18n-aria-label="nav\.primaryLabel"/)
  assert.match(html, /data-i18n-aria-label="menu\.open"/)
  assert.match(html, /id="mobileNav" role="navigation" aria-label="Mobile navigation" data-i18n-aria-label="nav\.mobileLabel"/)
  assert.match(html, /data-i18n-aria-label="footer\.docsLabel"/)
  assert.match(html, /class="surface-tab is-active" role="tab" aria-selected="true" aria-controls="heroShot"/)
  assert.match(html, /class="surface-tab is-active" role="tab" aria-selected="true" aria-controls="heroShot" tabindex="0"/)
  assert.match(html, /class="surface-tab" role="tab" aria-selected="false" aria-controls="heroShot" tabindex="-1"/)
  assert.match(html, /class="pg-tab is-active" role="tab" aria-selected="true" tabindex="0"/)
  assert.match(html, /class="pg-tab" role="tab" aria-selected="false" tabindex="-1"/)
  assert.match(html, /class="seg-btn is-active" role="tab" aria-selected="true" tabindex="0" aria-controls="archStage"/)
  assert.match(html, /class="seg-btn" role="tab" aria-selected="false" tabindex="-1" aria-controls="archStage"/)
  assert.match(html, /class="term-tab is-active" role="tab" aria-selected="true" tabindex="0" aria-controls="termOutput"/)
  assert.match(html, /class="term-tab" role="tab" aria-selected="false" tabindex="-1" aria-controls="termOutput"/)
  assert.match(html, /class="bill-btn is-active" data-bill="monthly" aria-pressed="true"/)
  assert.match(html, /class="bill-btn" data-bill="yearly" aria-pressed="false"/)
  assert.match(html, /data-i18n-aria-label="hero\.surfaceTabs"/)
  assert.match(html, /data-i18n-content="meta\.description"/)
  assert.match(app, /\$\$\('\[data-i18n-aria-label\]'\)/)
  assert.match(app, /\$\$\('\[data-i18n-title\]'\)/)
  assert.match(app, /metaDescription\.setAttribute\('content', t\('meta\.description'\)\)/)
  assert.match(app, /'hero\.copyLabel': 'Copy install command'/)
  assert.match(app, /'cli\.copyLabel': 'Copy current CLI command'/)
  assert.match(app, /'pg\.eng\.requestLog': 'Request log'/)
  assert.match(app, /'pg\.rw\.commentLine': 'Comment line \{n\}'/)
  assert.match(app, /aria-label="\$\{t\('pg\.rw\.commentLine', \{ n: lineNum \}\)\}"/)
  assert.match(app, /role="tab" aria-selected="\$\{pg\.diffLayout === 'unified'\}" tabindex="\$\{pg\.diffLayout === 'unified' \? 0 : -1\}" aria-controls="pgDiffCode"/)
  assert.match(app, /class="pg-diff-code" id="pgDiffCode" role="tabpanel"/)
  assert.match(app, /e\.key === 'ArrowRight' \|\| e\.key === 'ArrowDown'/)
  assert.match(app, /e\.key === 'Home'/)
  assert.match(app, /tabs\[next\]\.focus\(\)/)
  assert.match(app, /btn\.tabIndex = active \? 0 : -1/)
  assert.match(app, /b\.tabIndex = on \? 0 : -1/)
  assert.match(app, /const focusedTab = document\.activeElement\?\.matches\?\.\('\[role="tab"\]'\)/)
  assert.match(app, /nextTab\?\.focus\(\)/)
  assert.match(app, /b\.setAttribute\('aria-pressed', String\(active\)\)/)
})

test('site showcase: in-page navigation closes the mobile menu after destination changes', () => {
  const app = fs.readFileSync(path.join(ROOT, 'site/app.js'), 'utf8')
  assert.match(app, /const closeMobileNav = \(\{ restore = false, targetSelector = '' \} = \{\}\) => \{/)
  assert.match(app, /for \(const anchor of \$\$\('a\[href\^="#"\]'\)\) anchor\.addEventListener\('click', \(\) => \{/)
  assert.match(app, /menuBtn\?\.setAttribute\('aria-expanded', 'false'\)/)
  assert.match(app, /mobileNav\.hidden = true/)
  assert.match(app, /mobileNav\.querySelector\('a'\)\?\.focus\(\)/)
  assert.match(app, /closeMobileNav\(\{ restore: true \}\)/)
  assert.match(app, /menuBtn\.setAttribute\('aria-label', t\('menu\.close'\)\)/)
  assert.match(app, /menuBtn\?\.setAttribute\('aria-label', t\('menu\.open'\)\)/)
  assert.match(app, /target\.tabIndex = -1/)
  assert.match(app, /target\.focus\(\{ preventScroll: true \}\)/)
})

test('client/kit/*: hygiene (zero emoji, native select, raw HTML injection, raw fetch/EventSource, blur filters) and MIT-friendly pure exports', () => {
  const files = fs.readdirSync(KIT).sort()
  assert.deepEqual(files, ['audio.js', 'format.js', 'index.js', 'primitives.jsx'])
  for (const f of files) {
    const src = fs.readFileSync(path.join(KIT, f), 'utf8')
    assert.equal(EMOJI_RE.test(src), false, `${f} emoji`)
    assert.equal(/<select\b/i.test(src), false, `${f} native select`)
    assert.equal(/dangerouslySetInnerHTML/.test(src), false, `${f} raw html`)
    assert.equal(/backdrop-filter/i.test(src), false, `${f} blur filter`)
    assert.equal(/\bfetch\s*\(/.test(src) || /\bEventSource\b/.test(src), false, `${f} raw network`)
    assert.match(src, /dsh-fleet UI kit/, `${f} is documented as part of the MIT kit`)
  }
  const idx = fs.readFileSync(path.join(KIT, 'index.js'), 'utf8')
  for (const name of ['shortBranch', 'shortCwd', 'fmtDuration', 'fmtRelative', 'fmtDiffStat', 'attentionRank', 'sortAgentsByAttention', 'buildAgentContextDigest', 'StatusDot', 'QuietMeta', 'SegSwitch', 'ActionMenu', 'ConfirmAction', 'SlideDrawer', 'EmptyHint', 'ShortcutSheet', 'isAudioEnabled', 'setAudioEnabled', 'playCue']) assert.ok(idx.includes(name), `index.js must export ${name}`)
  assert.deepEqual(Object.keys(kit()).sort(), Object.keys(format).concat(['ActionMenu', 'CONFIRM_ARM_MS', 'ConfirmAction', 'DEFAULT_SHORTCUTS', 'EmptyHint', 'QuietMeta', 'SegSwitch', 'ShortcutSheet', 'SlideDrawer', 'StatusDot', 'isAudioEnabled', 'playCue', 'setAudioEnabled']).sort())
  const kitLoc = files.reduce((n, f) => n + fs.readFileSync(path.join(KIT, f), 'utf8').split('\n').length - 1, 0)
  assert.ok(kitLoc <= 480, `kit stays lean (${kitLoc} LOC)`)
})

test('docs: COMPONENTS.md documents every kit export and FEATURES.md catalogs 55+ verified features mapped to real modules/routes/tests', () => {
  const comp = fs.readFileSync(path.join(ROOT, 'docs/COMPONENTS.md'), 'utf8')
  for (const name of ['shortBranch', 'shortCwd', 'fmtDuration', 'fmtRelative', 'fmtDiffStat', 'attentionRank', 'sortAgentsByAttention', 'buildAgentContextDigest', 'StatusDot', 'QuietMeta', 'SegSwitch', 'ActionMenu', 'ConfirmAction', 'SlideDrawer', 'EmptyHint', 'ShortcutSheet', 'playCue', 'setAudioEnabled', 'isAudioEnabled']) assert.ok(comp.includes(name), `COMPONENTS.md misses ${name}`)
  for (const cls of ['.f-rt-chip', '.f-rtab', '.f-con', '.f-sdraw', '.f-qmeta', '.f-seg', '.f-ksh']) assert.ok(comp.includes(cls), `COMPONENTS.md misses ${cls}`)
  assert.ok(comp.includes('MIT') && comp.includes('--dsw-alias-bg-base'))
  const feat = fs.readFileSync(path.join(ROOT, 'docs/FEATURES.md'), 'utf8')
  const rows = feat.split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l))
  assert.ok(rows.length >= 55, `FEATURES.md has ${rows.length} numbered rows (need >= 55)`)
  const versions = new Set(rows.map((r) => r.split('|')[2].trim().split(/\s+/)[0]))
  for (const v of ['v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8']) assert.ok([...versions].some((x) => x.startsWith(v)), `FEATURES.md must cover ${v}`)
  const testsDir = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs'))
  const cited = new Set([...feat.matchAll(/(test\/[a-z0-9-]+\.test\.mjs)/g)].map((m) => m[1]))
  for (const t of cited) assert.ok(testsDir.includes(t.slice(5)), `FEATURES.md cites missing ${t}`)
  assert.ok(cited.size >= 7, 'every suite is referenced')
  for (const m of feat.matchAll(/`(client|server|shared|bin)\/[A-Za-z0-9_./-]+\.(?:js|jsx|mjs)`/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1])), `FEATURES.md cites missing module ${m[1]}`)
  for (const r of feat.matchAll(/`(GET|POST|PUT|DELETE) (\/plugin\/fleet\/[^`\s]*)`/g)) assert.ok(fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8').includes(r[2].split('?')[0].replace(/:\w+/g, 'x')) || /:id|x/.test(r[2]), `FEATURES.md cites unknown route ${r[2]}`)
})
