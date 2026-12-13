const SURFACES = {
  board: {
    dark: './assets/board-diff-dark.png',
    light: './assets/board-diff-light.png',
    altZh: 'dsh-fleet 并行编排任务板与双栏代码 Diff 抽屉界面',
    altEn: 'dsh-fleet Parallel Fleet Mission Board with dual-gutter Git Diff drawer',
  },
  engine: {
    dark: './assets/engine-popover-dark.png',
    light: './assets/engine-popover-dark.png',
    altZh: 'dsh-fleet 顶部 4.9 ms 本地 ACP 引擎快速切换气泡',
    altEn: 'dsh-fleet header quick popover for 4.9 ms local ACP engine switching',
  },
  launcher: {
    dark: './assets/launcher-dark.png',
    light: './assets/launcher-dark.png',
    altZh: 'dsh-fleet ⌘K 多路 Git Worktree 并行启动器',
    altEn: 'dsh-fleet Cmd+K multi-lane Git Worktree parallel launcher',
  },
  telemetry: {
    dark: './assets/telemetry-dark.png',
    light: './assets/telemetry-dark.png',
    altZh: 'dsh-fleet 实时运行态遥测与集成自检面板',
    altEn: 'dsh-fleet live runtime telemetry and integration check settings view',
  },
}

const CLI_SNIPPETS = {
  install: {
    cmd: 'npx dsh-fleet install',
    zh: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install</span>
<span class="t-dim">[backup]</span>  ~/.dsh/profiles/web/package.json.bak-20261208-155800
<span class="t-ok">[write]</span>   registered <span class="t-accent">"dsh-fleet"</span> in ~/.dsh/profiles/web/package.json
<span class="t-ok">[verify]</span>  GET /plugin/fleet/health <span class="t-ok">200 OK</span> <span class="t-dim">{"version":"0.7.1","activeViewports":0}</span>

<span class="t-dim"># 仅查看变更计划不写文件：</span>
<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install --dry-run</span>`,
    en: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install</span>
<span class="t-dim">[backup]</span>  ~/.dsh/profiles/web/package.json.bak-20261208-155800
<span class="t-ok">[write]</span>   registered <span class="t-accent">"dsh-fleet"</span> in ~/.dsh/profiles/web/package.json
<span class="t-ok">[verify]</span>  GET /plugin/fleet/health <span class="t-ok">200 OK</span> <span class="t-dim">{"version":"0.7.1","activeViewports":0}</span>

<span class="t-dim"># Preview registration plan without writing files:</span>
<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install --dry-run</span>`,
  },
  doctor: {
    cmd: 'npx dsh-fleet doctor',
    zh: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet doctor</span>
<span class="t-accent">dsh-fleet doctor v0.7.1</span> <span class="t-dim">(只读检测 · shell:false)</span>

  <span class="t-ok">PASS</span>  node          Node v24.x runtime verified
  <span class="t-ok">PASS</span>  dsh-home      ~/.dsh profile registered
  <span class="t-ok">PASS</span>  bundle        client.js fresh (within 180 KiB target / 256 KiB cap)
  <span class="t-ok">PASS</span>  herdr-daemon  ~/.config/herdr/herdr.sock reachable
  <span class="t-ok">PASS</span>  herdr-hooks   6/6 integrations current
  <span class="t-ok">PASS</span>  acp-engines   4/4 engines installed (AGY, Claude, Codex, OpenCode)
  <span class="t-ok">PASS</span>  git-gh        git 2.49 + gh authenticated (write-tree ready)
  <span class="t-warn">WARN</span>  license       Community tier <span class="t-dim">(MIT core active · optional DSHF1 token)</span>

<span class="t-dim">Summary: 7 pass · 1 warn · 0 fail   (--json 输出完整结构化契约)</span>`,
    en: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet doctor</span>
<span class="t-accent">dsh-fleet doctor v0.7.1</span> <span class="t-dim">(read-only checks · shell:false)</span>

  <span class="t-ok">PASS</span>  node          Node v24.x runtime verified
  <span class="t-ok">PASS</span>  dsh-home      ~/.dsh profile registered
  <span class="t-ok">PASS</span>  bundle        client.js fresh (within 180 KiB target / 256 KiB cap)
  <span class="t-ok">PASS</span>  herdr-daemon  ~/.config/herdr/herdr.sock reachable
  <span class="t-ok">PASS</span>  herdr-hooks   6/6 integrations current
  <span class="t-ok">PASS</span>  acp-engines   4/4 engines installed (AGY, Claude, Codex, OpenCode)
  <span class="t-ok">PASS</span>  git-gh        git 2.49 + gh authenticated (write-tree ready)
  <span class="t-warn">WARN</span>  license       Community tier <span class="t-dim">(MIT core active · optional DSHF1 token)</span>

<span class="t-dim">Summary: 7 pass · 1 warn · 0 fail   (pass --json for machine output)</span>`,
  },
  license: {
    cmd: 'npx dsh-fleet license activate DSHF1.<payload>.<signature>',
    zh: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet license activate DSHF1.eyJ0aWVyIjoicHJvIi...</span>
<span class="t-ok">[verify]</span>  Ed25519 offline signature valid (zero network call)
<span class="t-ok">[store]</span>   atomic write ~/.dsh/plugins-data/dsh-fleet/license.json <span class="t-dim">(mode 0600)</span>

  tier      <span class="t-accent">Pro</span>
  status    <span class="t-ok">active</span>
  org       Acme Engineering
  seats     5
  expires   2027-12-08`,
    en: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet license activate DSHF1.eyJ0aWVyIjoicHJvIi...</span>
<span class="t-ok">[verify]</span>  Ed25519 offline signature valid (zero network call)
<span class="t-ok">[store]</span>   atomic write ~/.dsh/plugins-data/dsh-fleet/license.json <span class="t-dim">(mode 0600)</span>

  tier      <span class="t-accent">Pro</span>
  status    <span class="t-ok">active</span>
  org       Acme Engineering
  seats     5
  expires   2027-12-08`,
  },
}

const PG_ENGINES = [
  {
    id: 'dsh',
    nameZh: 'DSH 原生',
    nameEn: 'DSH Native',
    dot: 'eng-dsh',
    statusZh: '原生 · 0 DOM',
    statusEn: 'Native · 0 DOM',
    poolZh: '宿主直连 (0 DOM)',
    poolEn: 'Host direct (0 DOM)',
    latencyMs: 0.0,
    models: ['DeepSeek-V3.2', 'DeepSeek-R1'],
    efforts: ['Standard', 'Deep'],
    replyZh: '已由 DSH 原生会话直连响应，插件未向页面注入额外气泡 DOM。',
    replyEn: 'Handled directly by DSH native runtime with zero injected DOM nodes.',
  },
  {
    id: 'agy',
    nameZh: 'Antigravity (AGY)',
    nameEn: 'Antigravity (AGY)',
    dot: 'eng-agy',
    statusZh: '热池 #4821',
    statusEn: 'Warm #4821',
    poolZh: '热池命中 (3/4 PID)',
    poolEn: 'Warm hit (3/4 PIDs)',
    latencyMs: 4.6,
    models: ['Gemini 4 Neon', 'Claude Opus 4.6'],
    efforts: ['Medium', 'High', 'Max'],
    replyZh: '复用常驻 AGY stdio 进程，已读取当前仓库上下文准备执行修改。',
    replyEn: 'Reused warm AGY stdio worker with active repository context intact.',
  },
  {
    id: 'claude',
    nameZh: 'Claude Code',
    nameEn: 'Claude Code',
    dot: 'eng-claude',
    statusZh: '热池 #4904',
    statusEn: 'Warm #4904',
    poolZh: '热池命中 (3/4 PID)',
    poolEn: 'Warm hit (3/4 PIDs)',
    latencyMs: 4.9,
    models: ['claude-opus-4-6', 'claude-sonnet-4-6'],
    efforts: ['Default', 'High', 'Max'],
    replyZh: '已切换至 Claude Code ACP 适配器，保留原对话上下文与写入策略。',
    replyEn: 'Switched to Claude Code ACP adapter while preserving thread context.',
  },
  {
    id: 'codex',
    nameZh: 'Codex',
    nameEn: 'Codex',
    dot: 'eng-codex',
    statusZh: '热池 #5012',
    statusEn: 'Warm #5012',
    poolZh: '热池命中 (3/4 PID)',
    poolEn: 'Warm hit (3/4 PIDs)',
    latencyMs: 4.8,
    models: ['gpt-5.4-codex', 'gpt-5.3-mini'],
    efforts: ['Medium', 'High', 'xHigh'],
    replyZh: '已切入 Codex 本地热进程，推理强度同步生效，可直接运行验证命令。',
    replyEn: 'Routed to warm Codex worker with reasoning effort applied in place.',
  },
  {
    id: 'opencode',
    nameZh: 'OpenCode',
    nameEn: 'OpenCode',
    dot: 'eng-oc',
    statusZh: '目录缓存就绪',
    statusEn: 'Catalog ready',
    poolZh: '冷热按需池 (3/4 PID)',
    poolEn: 'On-demand pool (3/4 PIDs)',
    latencyMs: 5.1,
    models: ['deepseek-v3.2', 'qwen3-coder'],
    efforts: ['Low', 'Medium', 'High'],
    replyZh: '命中本地磁盘模型目录缓存，已通过 ACP 协议建立 OpenCode 会话路由。',
    replyEn: 'Hit disk model catalog cache and bound OpenCode session over ACP.',
  },
]

const PG_EXEC_MODES = [
  { id: 'Default', zh: 'Default', en: 'Default' },
  { id: 'Accept edits', zh: 'Accept edits', en: 'Accept edits' },
  { id: 'Plan', zh: 'Plan 只读规划', en: 'Plan (read-only)' },
]

const PG_RADAR_LANES = [
  {
    id: 'api-lane',
    engine: 'Codex',
    dot: 'eng-codex',
    branch: 'wt/v07-api-lane',
    port: ':3101',
    env: 'PORT=3101 · FLEET_LANE_INDEX=1 · COMPOSE_PROJECT_NAME=dsh_fleet_lane_1',
    baseFiles: [
      { path: 'server/routes/checkout.ts', add: 48, del: 12, shared: false },
      { path: 'shared/rate-limit.ts', add: 19, del: 4, shared: true },
    ],
    diffFile: 'server/routes/checkout.ts',
    diffLines: [
      { old: 14, nw: 14, type: 'ctx', html: '<span class="syn-kw">export async function</span> <span class="syn-fn">createCharge</span>(req, res) {' },
      { old: 15, nw: '', type: 'del', html: '  <span class="syn-kw">const</span> allowed = <span class="syn-fn">checkLimit</span>(req.ip)' },
      { old: '', nw: 15, type: 'add', html: '  <span class="syn-kw">const</span> allowed = <span class="syn-fn">checkLimit</span>(req.tenantId, { windowMs: <span class="syn-num">60_000</span> })' },
      { old: '', nw: 16, type: 'add', html: '  <span class="syn-kw">if</span> (!allowed.ok) <span class="syn-kw">return</span> res.<span class="syn-fn">status</span>(<span class="syn-num">429</span>).<span class="syn-fn">json</span>({ retryAfter: allowed.resetMs })' },
      { old: 16, nw: 17, type: 'ctx', html: '  <span class="syn-kw">return</span> <span class="syn-fn">dispatchGateway</span>(req.body)' },
    ],
  },
  {
    id: 'billing-lane',
    engine: 'Claude Code',
    dot: 'eng-claude',
    branch: 'wt/v07-billing-lane',
    port: ':3102',
    env: 'PORT=3102 · FLEET_LANE_INDEX=2 · COMPOSE_PROJECT_NAME=dsh_fleet_lane_2',
    baseFiles: [
      { path: 'server/billing/stripe.ts', add: 62, del: 9, shared: false },
    ],
    collisionFile: { path: 'shared/rate-limit.ts', add: 14, del: 7, shared: true },
    diffFile: 'server/billing/stripe.ts',
    diffLines: [
      { old: 31, nw: 31, type: 'ctx', html: '<span class="syn-kw">export function</span> <span class="syn-fn">buildIdempotencyKey</span>(invoiceId, attempt) {' },
      { old: 32, nw: '', type: 'del', html: '  <span class="syn-kw">return</span> <span class="syn-str">`inv_${invoiceId}_${attempt}`</span>' },
      { old: '', nw: 32, type: 'add', html: '  <span class="syn-kw">return</span> <span class="syn-str">`inv_${invoiceId}_v2`</span> <span class="syn-cmt">// stable across retries</span>' },
      { old: 33, nw: 33, type: 'ctx', html: '}' },
    ],
  },
  {
    id: 'ui-lane',
    engine: 'Antigravity (AGY)',
    dot: 'eng-agy',
    branch: 'wt/v07-ui-lane',
    port: ':3103',
    env: 'PORT=3103 · FLEET_LANE_INDEX=3 · COMPOSE_PROJECT_NAME=dsh_fleet_lane_3',
    baseFiles: [
      { path: 'client/checkout-card.tsx', add: 54, del: 11, shared: false },
      { path: 'client/checkout.css', add: 22, del: 0, shared: false },
    ],
    diffFile: 'client/checkout-card.tsx',
    diffLines: [
      { old: 22, nw: 22, type: 'ctx', html: '<span class="syn-kw">export function</span> <span class="syn-fn">RetryNotice</span>({ resetMs }) {' },
      { old: '', nw: 23, type: 'add', html: '  <span class="syn-kw">const</span> sec = Math.<span class="syn-fn">ceil</span>(resetMs / <span class="syn-num">1000</span>)' },
      { old: '', nw: 24, type: 'add', html: '  <span class="syn-kw">return</span> &lt;span className=<span class="syn-str">"retry-pill"</span>&gt;{sec}s&lt;/span&gt;' },
      { old: 23, nw: 25, type: 'ctx', html: '}' },
    ],
  },
]

const PG_COLLISION_DIFF = {
  file: 'shared/rate-limit.ts',
  lane1: [
    { old: 11, nw: '', type: 'del', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key) {' },
    { old: '', nw: 11, type: 'add', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(tenantId, opts = {}) {' },
    { old: '', nw: 12, type: 'add', html: '  <span class="syn-kw">const</span> windowMs = opts.windowMs ?? <span class="syn-num">60_000</span>' },
    { old: 12, nw: 13, type: 'ctx', html: '  <span class="syn-kw">const</span> bucket = store.<span class="syn-fn">get</span>(tenantId)' },
  ],
  lane2: [
    { old: 11, nw: '', type: 'del', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key) {' },
    { old: '', nw: 11, type: 'add', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(invoiceKey, burst = <span class="syn-num">5</span>) {' },
    { old: '', nw: 12, type: 'add', html: '  <span class="syn-kw">const</span> quota = Math.<span class="syn-fn">max</span>(<span class="syn-num">1</span>, burst)' },
    { old: 12, nw: 13, type: 'ctx', html: '  <span class="syn-kw">const</span> bucket = store.<span class="syn-fn">get</span>(invoiceKey)' },
  ],
}

const PG_DIFF_SNAPSHOTS = {
  v1: {
    stats: '+0 -0',
    lines: [
      { old: 10, nw: 10, type: 'ctx', html: '<span class="syn-kw">const</span> buckets = <span class="syn-kw">new</span> <span class="syn-fn">Map</span>()' },
      { old: 11, nw: 11, type: 'ctx', html: '' },
      { old: 12, nw: 12, type: 'ctx', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, maxReq = <span class="syn-num">60</span>) {' },
      { old: 13, nw: 13, type: 'ctx', html: '  <span class="syn-kw">const</span> hits = (buckets.<span class="syn-fn">get</span>(key) ?? <span class="syn-num">0</span>) + <span class="syn-num">1</span>' },
      { old: 14, nw: 14, type: 'ctx', html: '  buckets.<span class="syn-fn">set</span>(key, hits)' },
      { old: 15, nw: 15, type: 'ctx', html: '  <span class="syn-kw">return</span> { ok: hits &lt;= maxReq, remaining: Math.<span class="syn-fn">max</span>(<span class="syn-num">0</span>, maxReq - hits) }' },
      { old: 16, nw: 16, type: 'ctx', html: '}' },
    ],
  },
  v2: {
    stats: '+8 -2',
    lines: [
      { old: 10, nw: 10, type: 'ctx', html: '<span class="syn-kw">const</span> buckets = <span class="syn-kw">new</span> <span class="syn-fn">Map</span>()' },
      { old: 12, nw: '', type: 'del', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, maxReq = <span class="syn-num">60</span>) {' },
      { old: '', nw: 12, type: 'add', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, { maxReq = <span class="syn-num">60</span>, windowMs = <span class="syn-num">60_000</span> } = {}) {' },
      { old: '', nw: 13, type: 'add', html: '  <span class="syn-kw">const</span> now = Date.<span class="syn-fn">now</span>()' },
      { old: 13, nw: '', type: 'del', html: '  <span class="syn-kw">const</span> hits = (buckets.<span class="syn-fn">get</span>(key) ?? <span class="syn-num">0</span>) + <span class="syn-num">1</span>' },
      { old: '', nw: 14, type: 'add', html: '  <span class="syn-kw">const</span> entry = buckets.<span class="syn-fn">get</span>(key) ?? { hits: <span class="syn-num">0</span>, resetAt: now + windowMs }' },
      { old: '', nw: 15, type: 'add', html: '  entry.hits += <span class="syn-num">1</span>' },
      { old: 14, nw: 16, type: 'ctx', html: '  buckets.<span class="syn-fn">set</span>(key, entry)' },
      { old: 15, nw: 17, type: 'ctx', html: '  <span class="syn-kw">return</span> { ok: entry.hits &lt;= maxReq, resetMs: entry.resetAt - now }' },
      { old: 16, nw: 18, type: 'ctx', html: '}' },
    ],
  },
  v3: {
    stats: '+14 -5',
    lines: [
      { old: 10, nw: 10, type: 'ctx', html: '<span class="syn-kw">const</span> buckets = <span class="syn-kw">new</span> <span class="syn-fn">Map</span>()' },
      { old: 12, nw: '', type: 'del', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, maxReq = <span class="syn-num">60</span>) {' },
      { old: '', nw: 12, type: 'add', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, { maxReq = <span class="syn-num">60</span>, windowMs = <span class="syn-num">60_000</span> } = {}) {' },
      { old: '', nw: 13, type: 'add', html: '  <span class="syn-kw">const</span> now = Date.<span class="syn-fn">now</span>()' },
      { old: 13, nw: '', type: 'del', html: '  <span class="syn-kw">const</span> hits = (buckets.<span class="syn-fn">get</span>(key) ?? <span class="syn-num">0</span>) + <span class="syn-num">1</span>' },
      { old: '', nw: 14, type: 'add', html: '  <span class="syn-kw">const</span> prev = buckets.<span class="syn-fn">get</span>(key)' },
      { old: '', nw: 15, type: 'add', html: '  <span class="syn-kw">const</span> active = prev &amp;&amp; prev.resetAt &gt; now' },
      { old: '', nw: 16, type: 'add', html: '  <span class="syn-kw">const</span> entry = active ? { hits: prev.hits + <span class="syn-num">1</span>, resetAt: prev.resetAt } : { hits: <span class="syn-num">1</span>, resetAt: now + windowMs }' },
      { old: 14, nw: 17, type: 'ctx', html: '  buckets.<span class="syn-fn">set</span>(key, entry)' },
      { old: 15, nw: 18, type: 'ctx', html: '  <span class="syn-kw">return</span> { ok: entry.hits &lt;= maxReq, resetMs: Math.<span class="syn-fn">max</span>(<span class="syn-num">0</span>, entry.resetAt - now) }' },
      { old: 16, nw: 19, type: 'ctx', html: '}' },
    ],
  },
  v4: {
    stats: '+20 -5',
    lines: [
      { old: 10, nw: 10, type: 'ctx', html: '<span class="syn-kw">const</span> buckets = <span class="syn-kw">new</span> <span class="syn-fn">Map</span>()' },
      { old: '', nw: 11, type: 'add', patch: true, html: '<span class="syn-kw">const</span> MAX_KEYS = <span class="syn-num">5000</span> <span class="syn-cmt">// patched from inline review comment</span>' },
      { old: 12, nw: '', type: 'del', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, maxReq = <span class="syn-num">60</span>) {' },
      { old: '', nw: 12, type: 'add', html: '<span class="syn-kw">export function</span> <span class="syn-fn">checkLimit</span>(key, { maxReq = <span class="syn-num">60</span>, windowMs = <span class="syn-num">60_000</span> } = {}) {' },
      { old: '', nw: 13, type: 'add', patch: true, html: '  <span class="syn-kw">const</span> safeWindow = Math.<span class="syn-fn">max</span>(<span class="syn-num">1000</span>, Number(windowMs) || <span class="syn-num">60_000</span>)' },
      { old: '', nw: 14, type: 'add', html: '  <span class="syn-kw">const</span> now = Date.<span class="syn-fn">now</span>()' },
      { old: 13, nw: '', type: 'del', html: '  <span class="syn-kw">const</span> hits = (buckets.<span class="syn-fn">get</span>(key) ?? <span class="syn-num">0</span>) + <span class="syn-num">1</span>' },
      { old: '', nw: 15, type: 'add', html: '  <span class="syn-kw">const</span> prev = buckets.<span class="syn-fn">get</span>(key)' },
      { old: '', nw: 16, type: 'add', html: '  <span class="syn-kw">const</span> active = prev &amp;&amp; prev.resetAt &gt; now' },
      { old: '', nw: 17, type: 'add', html: '  <span class="syn-kw">const</span> entry = active ? { hits: prev.hits + <span class="syn-num">1</span>, resetAt: prev.resetAt } : { hits: <span class="syn-num">1</span>, resetAt: now + safeWindow }' },
      { old: '', nw: 18, type: 'add', patch: true, html: '  <span class="syn-kw">if</span> (buckets.size &gt;= MAX_KEYS) buckets.<span class="syn-fn">delete</span>(buckets.<span class="syn-fn">keys</span>().<span class="syn-fn">next</span>().value)' },
      { old: 14, nw: 19, type: 'ctx', html: '  buckets.<span class="syn-fn">set</span>(key, entry)' },
      { old: 15, nw: 20, type: 'ctx', html: '  <span class="syn-kw">return</span> { ok: entry.hits &lt;= maxReq, resetMs: Math.<span class="syn-fn">max</span>(<span class="syn-num">0</span>, entry.resetAt - now) }' },
      { old: 16, nw: 21, type: 'ctx', html: '}' },
    ],
  },
}

const I18N = {
  zh: {
    'meta.description': 'dsh-fleet v0.7 是面向 DeepSeek Shell Host (DSH) 的多 Agent 控制面插件：4.9 ms ACP 引擎热切、零冲突 Git Worktree 端口与碰撞雷达、Best-of-N 跨模型 Judge、行内批注 Diff 与每轮 Checkpoint 回溯。',
    'lang.label': '切换语言',
    'menu.open': '打开导航菜单',
    'menu.close': '关闭导航菜单',
    'nav.primaryLabel': '主导航',
    'nav.mobileLabel': '移动导航',
    'theme.toLight': '切换浅色主题',
    'theme.toDark': '切换深色主题',
    'theme.label': '切换浅色主题',
    'theme.title': '切换浅色 / 深色主题',
    skip: '跳至正文',
    'nav.playground': '交互演练',
    'nav.capabilities': '架构',
    'nav.benchmarks': '性能基准',
    'nav.cli': 'CLI 安装',
    'nav.pricing': '授权',
    'nav.install': '立即安装',
    'hero.eyebrow': 'DSH 原生插件 v0.7 · 4.9 ms 热切引擎 · MIT 核心',
    'hero.title': '在一个窗口里，同时驾驭所有本地 Coding Agent',
    'hero.sub': '为 DeepSeek Shell Host 打造：4.9 ms 热切 AGY、Claude Code、Codex 与 OpenCode，以端口隔离 Worktree 并行或 Best-of-N 竞速推进，配合碰撞雷达、跨模型 Judge 与 Checkpoint 一键回溯交付 PR。',
    'hero.copy': '复制',
    'hero.copyLabel': '复制安装命令',
    'hero.surfaceTabs': '产品界面切换',
    'hero.tryDemo': '30 秒交互演练',
    'hero.tab.board': '并行编排 & Diff',
    'hero.tab.engine': '4.9 ms 引擎热切',
    'hero.tab.launcher': '多路 Worktree 启动',
    'hero.tab.telemetry': '实时诊断与自检',

    'pg.kicker': 'v0.7 免安装交互沙盒',
    'pg.title': '30 秒上手 v0.7 四项核心控制面能力',
    'pg.lead': '无需本地安装 DSH 或 CLI，直接在浏览器内体验 4.9 ms 引擎热切、Worktree 文件碰撞雷达、Best-of-N 跨模型裁判与行内 Diff 回溯。',
    'pg.sandboxBadge': '纯前端确定性演练',
    'pg.reset': '重置演示',
    'pg.zeroDb': '0 DSH 库写入',
    'pg.tabsLabel': '交互演练标签页',
    'pg.tab.engine': '4.9 ms 引擎热切',
    'pg.tab.radar': '碰撞雷达 & 端口隔离',
    'pg.tab.arena': 'Best-of-N + 跨模型 Judge',
    'pg.tab.rewind': '行内批注 + Checkpoint 回溯',

    'pg.eng.title': '顶部引擎快切气泡',
    'pg.eng.meta': '无原生下拉 · 键盘友好',
    'pg.eng.model': '模型目录（本地磁盘缓存）',
    'pg.eng.effort': '推理强度',
    'pg.eng.mode': '执行模式',
    'pg.eng.session': 'DSH 实时会话顶栏',
    'pg.eng.latencyWarm': '命中常驻 ACP 热进程池 · 免冷启动',
    'pg.eng.latencyNative': 'DSH 原生直连 · 0 额外气泡 DOM 注入',
    'pg.eng.statPool': '进程池状态',
    'pg.eng.statCatalog': '模型目录读取',
    'pg.eng.statCatalogVal': '磁盘命中 · 0.4 ms',
    'pg.eng.statCount': '本会话切换次数',
    'pg.eng.dispatch': '派发测试指令',
    'pg.eng.dispatchHint': '在同一线程内切换引擎后继续追问，零中断重连。',
    'pg.eng.promptSample': '检查 server/rate-limit.ts 的并发边界并给出补丁方案',
    'pg.eng.requestLog': '请求日志',

    'pg.rad.envBadge': '.worktreeinclude 已同步 (.env.local, .npmrc)',
    'pg.rad.cowBadge': 'APFS CoW node_modules (0.18 s)',
    'pg.rad.toggleSim': '触发同文件碰撞',
    'pg.rad.toggleFix': '解决碰撞',
    'pg.rad.warnTag': '文件租约碰撞预警',
    'pg.rad.warnText': '被并行修改：',
    'pg.rad.cleanTag': '碰撞归零',
    'pg.rad.cleanText': '3 路 Worktree 文件集合完全互斥，端口与 Compose 环境独立隔离。',
    'pg.rad.jumpDiff': '一键跳至碰撞 Diff',
    'pg.rad.resolveLane': '仅保留 api-lane 修改',
    'pg.rad.inspectDiff': '看 Diff',
    'pg.rad.openTab4': '转到 Diff 批注视图',
    'pg.rad.collisionTitle': '同文件碰撞对比 · shared/rate-limit.ts',
    'pg.rad.lanePeekTitle': '泳道 Diff 预览',
    'pg.rad.sharedTag': '碰撞文件',

    'pg.arena.taskLabel': '同题竞速任务',
    'pg.arena.taskText': '修复 Webhook 并发重试下的幂等竞态并补齐测试',
    'pg.arena.rerun': '重跑 verify',
    'pg.arena.verifying': '验证执行中...',
    'pg.arena.tests': '测试结果',
    'pg.arena.time': '验证耗时',
    'pg.arena.diff': '变更行数',
    'pg.arena.adopt': '采纳胜者',
    'pg.arena.adopted': '已采纳胜者',
    'pg.arena.cleaned': 'Worktree 已移除 · 窗格已关闭',
    'pg.arena.recommended': '裁判推荐',
    'pg.arena.verdictApprove': 'Approve',
    'pg.arena.verdictRisk': 'High Risk',
    'pg.arena.verdictChanges': 'Changes Requested',
    'pg.arena.sumClaude': '使用数据库唯一键 + INSERT ON CONFLICT 保证幂等，12/12 测试通过。',
    'pg.arena.sumCodex': '采用应用层先查后插，速度最快但并发下存在竞态窗口。',
    'pg.arena.sumCodexFixed': '已改为事务内唯一约束写入，并发重试测试与只读裁判全部通过。',
    'pg.arena.sumAgy': '重试逻辑覆盖全面，但指数退避缺少 30 s 上限导致 1 条超时用例失败。',
    'pg.arena.sumAgyFixed': '已补齐 30 s 退避上限，重跑 bun test 12/12 全部通过。',
    'pg.arena.judgeHead': '跨模型只读 Judge 审查结论',
    'pg.arena.judgeMeta': '只读评审 git diff + test 输出 · 0 写工具权限',
    'pg.arena.sendFix': '一键发回修复',
    'pg.arena.fixedBadge': '已修复并重验',
    'pg.arena.f1Title': '先查后插非原子操作，并发投递可能造成重复扣款',
    'pg.arena.f1Fix': '建议：改用 UNIQUE(idempotency_key) 配合 ON CONFLICT DO NOTHING。',
    'pg.arena.f2Title': '指数退避循环缺少 30 s 上限，触发第 12 条超时断言失败',
    'pg.arena.f2Fix': '建议：使用 Math.min(30_000, base * 2 ** attempt) 封顶。',
    'pg.arena.receipt': '已采纳胜者分支并保留待建 PR，其余 2 路落选 Worktree 与终端窗格已归零清理。',
    'pg.arena.resetArena': '重置竞速',

    'pg.rw.clickHint': '点按任意行号添加批注',
    'pg.rw.commentLine': '批注第 {n} 行',
    'pg.rw.diffLayout': 'Diff 视图布局',
    'pg.rw.unified': 'Unified',
    'pg.rw.split': 'Split',
    'pg.rw.composerTitle': '行内代码批注',
    'pg.rw.placeholder': '输入评审意见（将附带 file:line 发回泳道修复）',
    'pg.rw.preset1': '校验 windowMs <= 0 边界',
    'pg.rw.preset2': '限制 Map 容量防止内存增长',
    'pg.rw.sendAgent': '发回 Agent 修复',
    'pg.rw.cancel': '取消',
    'pg.rw.threadPatched': '已通过 /herdr/act 发回并落地补丁',
    'pg.rw.cpHead': 'Git Checkpoints 时间轴',
    'pg.rw.cpMeta': 'git write-tree · 0 污染 git log',
    'pg.rw.current': '当前状态',
    'pg.rw.rewindBtn': '回溯至此',
    'pg.rw.safetyTag': '自动保护点',
    'pg.rw.cpC1': '初始 Worktree 基线',
    'pg.rw.cpC2': '接入 sliding window 中间件参数',
    'pg.rw.cpC3': '补齐窗口过期重置逻辑',
    'pg.rw.cpC4': '根据行内批注补齐边界校验与容量上限',
    'pg.rw.cpPre': '回溯前自动保存 pre-rewind 保护快照',
    'pg.rw.toastPatched': '已应用 Agent 补丁并生成新 Checkpoint',
    'pg.rw.toastRewound': '已回溯至目标树对象，并自动保存 pre-rewind 保护点',
    'pg.rw.toastReset': '演练沙盒已重置为初始状态',
    'pg.rw.toastFixSent': '已将 Judge 建议发回泳道修复并重跑验证',
    'pg.rw.toastAdopted': '已采纳胜者并清理其余落选 Worktree',

    'arch.title': '一条多路复用 SSE，连通本地热进程池与外部工作树',
    'arch.lead': 'Track 1 负责 DSH 原生会话的 ACP 适配与热池复用，Track 2 监听 Herdr 推送、Worktree 隔离与 Checkpoint 快照，两轨在服务端零跨轨导入且绝不写入 DSH 数据库。',
    'arch.filter.all': '全部通路',
    'arch.filterLabel': '架构通道聚焦',
    'arch.filter.acp': 'Track 1 · ACP 热池',
    'arch.filter.herdr': 'Track 2 · Herdr 零写入',
    'arch.pause': '暂停脉冲',
    'arch.resume': '恢复脉冲',
    'arch.node.client': 'DSH 8 槽位客户端',
    'arch.node.c1': '顶部引擎快切气泡 · 0 DOM 静默',
    'arch.node.c2': '⌘K 编排启动器 · Arena 与体检',
    'arch.node.c3': '语法高亮 Diff · 行内批注与 Rewind',
    'arch.node.h1': '宿主鉴权守卫（未授权 403）',
    'arch.node.h2': '视口租约隔离（关闭即归 0）',
    'arch.node.h3': 'acp:* · herdr:state · herdr:runs',
    'arch.node.acpSub': '10 分钟空闲回收 · 磁盘目录缓存 · 1.51 ms 百条历史索引',
    'arch.node.herdrSub': 'Unix Socket 实时推送 · 确定性端口偏移 · 严禁触碰 DSH 会话库',
    'ch2.title': '语法高亮双栏 Diff，行内批注与一键建 PR',
    'ch2.lead': '在外部 Agent 工作台右侧直接切换 Unified 与 Split 视图检视真实变更，点按行号发送定向修补、调用跨模型 Judge 审查，确认后一键推送并创建 Pull Request。',
    'ch2.s1.t': 'Split / Unified 语法着色与行内批注',
    'ch2.s1.d': '零依赖词法高亮渲染，点按行号直接将 file:line 批注发回原泳道修复，支持单文件安全回退。',
    'ch2.s2.t': '跨模型只读 Judge 与 Best-of-N 裁判',
    'ch2.s2.d': '用不同引擎只读评审 git diff 与测试输出，按 Critical / Warning 分级，一键发回修复或采纳胜者。',
    'ch2.s3.t': '每轮 Git Checkpoint 与零注入护栏',
    'ch2.s3.d': '临时索引 write-tree 快照零污染提交历史，回溯前自动保存 pre-rewind 保护点，全链路 shell: false。',
    'ch3.title': '增量字节追踪外部对话，零冲突 Worktree 隔离',
    'ch3.lead': '外部终端里的 AGY、Claude Code、Codex 与 Pi 会话以原生排版居中呈现，并行泳道自动同步 .worktreeinclude、分配独立端口并在同文件碰撞时即时预警。',
    'ch3.s1.t': '.worktreeinclude 与确定性端口偏移',
    'ch3.s1.d': '安全同步未跟踪配置文件、按泳道分配独立 PORT 与 Compose 前缀，并支持 macOS APFS CoW 秒级复用依赖。',
    'ch3.s2.t': '便携交接包与跨引擎分叉',
    'ch3.s2.d': '导出 12 KiB 精简上下文、Markdown 或 dsh-fleet-chat.v1 JSON，一键派发至另一引擎继续推进。',
    'ch3.s3.t': '细粒度写入策略与本地 IDE 直达',
    'ch3.s3.d': '随时切换 read-only、dsh-only 与 all 三档策略，白名单安全唤醒 Cursor、VS Code 或 Zed 打开指定工作树。',
    'bench.title': '不靠口号，用可复现的毫秒级预算说话',
    'bench.note': '基于 dsh-fleet 自动化回归套件与真实 3082 沙箱环境实测。',
    'bench.m1.l': '引擎热切',
    'bench.m1.d': '缓存模型目录与常驻 ACP 进程池支撑即时切换。',
    'bench.m2.l': '百条历史检索',
    'bench.m2.d': '基于 mtime 增量内存索引，冷启动仅 3.79 ms。',
    'bench.m3.l': '条多路复用 SSE',
    'bench.m3.d': '每标签页单一连接承载快照、碰撞雷达与视口推送。',
    'bench.m4.l': 'DSH 数据库侵入',
    'bench.m4.d': 'Herdr 与 Judge 静态隔离测试锁死，绝不写入宿主存储。',
    'bench.m5.l': '大仓快照熔断上限',
    'bench.m5.d': 'Checkpoint 严格限时超时自动跳过，永不阻塞主交互。',
    'cli.title': '一条命令注册到 DSH，八项只读体检即时排障',
    'cli.note': '支持 --dry-run 预演、自动时间戳备份与离线 Ed25519 授权验证。',
    'cli.copy': '复制命令',
    'cli.copyLabel': '复制当前 CLI 命令',
    'cli.tabsLabel': 'CLI 命令预览',
    'cli.outputLabel': 'CLI 输出',
    'pricing.kicker': '开源核心与商业授权',
    'pricing.title': 'v0.7 全部本地编排能力 MIT 永久免费，按团队需要启用离线授权',
    'pricing.lead': '采用纯本地 Ed25519 签名令牌（DSHF1），无需联网上报。密钥缺失或过期自动平滑回退至 Community，绝不锁死正在进行的研发工作。',
    'pricing.monthly': '按月',
    'pricing.billingLabel': '计费周期',
    'pricing.yearly': '按年 · 省 35%',
    'pricing.forever': '/ 永久',
    'pricing.perMonth': '/ 月',
    'pricing.perYear': '/ 年',
    'pricing.perSeat': '/ 席位 / 月',
    'pricing.popular': '跨机协作推荐',
    'pricing.proAltMonthly': '年付 $149 / 年，离线签名令牌即时激活',
    'pricing.proAltYearly': '折合 $12.4 / 月（月付 $19 / 月），离线即时激活',
    'pricing.c.sub': '个人开发者本地多 Agent 并发、竞速裁判与回溯交付的完整能力。',
    'pricing.c.f1': '4.9 ms 本地 ACP 引擎热切（AGY / Claude / Codex / OpenCode）',
    'pricing.c.f2': '2–6 路 Worktree 隔离、碰撞雷达、Best-of-N Arena 与跨模型 Judge',
    'pricing.c.f3': '语法高亮 Split/Unified Diff、行内批注修复与每轮 Checkpoint Rewind',
    'pricing.c.f4': 'MIT 协议核心代码，零遥测零联网依赖',
    'pricing.c.cta': '复制安装命令',
    'pricing.p.sub': '面向高频跨机协作与重度并行研发工程师。',
    'pricing.p.f1': '包含 Community 全部 v0.7 本地编排、Judge 与 Rewind 能力',
    'pricing.p.f2': '无限制 SSH 远程宿主机 ControlMaster 托管',
    'pricing.p.f3': '团队并行预设模板与优先版本更新通道',
    'pricing.p.f4': '离线 Ed25519 DSHF1 商业授权，支持 CLI 与 ⌘K 一键激活',
    'pricing.p.cta': '获取 Pro 授权',
    'pricing.t.sub': '适合工程团队统一部署、离线多席位治理与专属支持。',
    'pricing.t.f1': '包含 Pro 全部功能与无限制远程主机',
    'pricing.t.f2': '多席位离线组织授权（组织标识与席位元数据）',
    'pricing.t.f3': '结构化审计导出与只读/写入策略基线指引',
    'pricing.t.f4': '专属技术支持与内网私有化部署协助',
    'pricing.t.cta': '联系企业团队',
    'pricing.foot': '软授权策略：授权密钥保存在本地 dataDir（权限 0600），支持环境变量覆盖。',
    'pricing.footLink': '发送采购邮件',
    'footer.desc': 'DeepSeek Shell Host 多 Agent 控制面插件：原生 ACP 热切、零冲突 Worktree 编排、Best-of-N 跨模型裁判与一键建 PR。',
    'footer.docsLabel': '文档',
    'footer.credit': '界面图像均直接截取自 DeepSeek Shell Host 实时运行的 dsh-fleet 实例。',
    'toast.copied': '已复制到剪贴板',
    'toast.copyFail': '复制失败，请手动选中复制',
  },
  en: {
    'meta.description': 'dsh-fleet v0.7 is a multi-agent control plane plugin for DeepSeek Shell Host (DSH), with 4.9 ms ACP engine switching, collision-free Git Worktree lanes, Best-of-N Judge review, inline Diff comments, and per-turn Checkpoint rewind.',
    'lang.label': 'Switch language',
    'menu.open': 'Open navigation menu',
    'menu.close': 'Close navigation menu',
    'nav.primaryLabel': 'Primary navigation',
    'nav.mobileLabel': 'Mobile navigation',
    'theme.toLight': 'Switch to Light theme',
    'theme.toDark': 'Switch to Obsidian Dark theme',
    'theme.label': 'Switch to Light theme',
    'theme.title': 'Switch between Light and Obsidian Dark themes',
    skip: 'Skip to content',
    'nav.playground': 'Playground',
    'nav.capabilities': 'Architecture',
    'nav.benchmarks': 'Benchmarks',
    'nav.cli': 'CLI',
    'nav.pricing': 'Licensing',
    'nav.install': 'Install Plugin',
    'hero.eyebrow': 'Native DSH Plugin v0.7 · 4.9 ms Engine Swap · MIT Core',
    'hero.title': 'Run every local coding agent from one DSH window',
    'hero.sub': 'Built for DeepSeek Shell Host: switch AGY, Claude Code, Codex, and OpenCode in 4.9 ms, run port-isolated Worktree lanes or Best-of-N Arenas with collision radar, cross-model Judge review, and instant checkpoint rewind.',
    'hero.copy': 'Copy',
    'hero.copyLabel': 'Copy install command',
    'hero.surfaceTabs': 'Product interface views',
    'hero.tryDemo': 'Try Live Playground',
    'hero.tab.board': 'Parallel Board & Diff',
    'hero.tab.engine': '4.9 ms Engine Swap',
    'hero.tab.launcher': 'Worktree Launcher',
    'hero.tab.telemetry': 'Live Diagnostics',

    'pg.kicker': 'v0.7 Zero-Install Interactive Sandbox',
    'pg.title': 'Test four v0.7 control-plane workflows in 30 seconds',
    'pg.lead': 'Click through deterministic browser simulations of 4.9 ms engine switching, Worktree collision radar, Best-of-N cross-model judging, and inline Diff checkpoint rewind.',
    'pg.sandboxBadge': 'Client-side simulation',
    'pg.reset': 'Reset Demo',
    'pg.zeroDb': '0 DSH DB writes',
    'pg.tabsLabel': 'Interactive playground tabs',
    'pg.tab.engine': '4.9 ms Engine Switch',
    'pg.tab.radar': 'Collision Radar & Ports',
    'pg.tab.arena': 'Best-of-N + Judge',
    'pg.tab.rewind': 'Diff Comment + Rewind',

    'pg.eng.title': 'Header Engine Popover',
    'pg.eng.meta': 'Custom controls · Keyboard ready',
    'pg.eng.model': 'Model catalog (disk cache)',
    'pg.eng.effort': 'Reasoning effort',
    'pg.eng.mode': 'Execution mode',
    'pg.eng.session': 'Live DSH Session Header',
    'pg.eng.latencyWarm': 'Warm AcpProcessPool hit · zero cold boot',
    'pg.eng.latencyNative': 'DSH native direct · 0 injected DOM nodes',
    'pg.eng.statPool': 'Pool state',
    'pg.eng.statCatalog': 'Catalog lookup',
    'pg.eng.statCatalogVal': 'Disk hit · 0.4 ms',
    'pg.eng.statCount': 'Swaps in thread',
    'pg.eng.dispatch': 'Dispatch Test Turn',
    'pg.eng.dispatchHint': 'Switch engines mid-thread without restarting your session.',
    'pg.eng.promptSample': 'Audit concurrency bounds in server/rate-limit.ts and propose a patch',
    'pg.eng.requestLog': 'Request log',

    'pg.rad.envBadge': '.worktreeinclude synced (.env.local, .npmrc)',
    'pg.rad.cowBadge': 'APFS CoW node_modules (0.18 s)',
    'pg.rad.toggleSim': 'Simulate File Collision',
    'pg.rad.toggleFix': 'Resolve Collision',
    'pg.rad.warnTag': 'File-Lease Collision',
    'pg.rad.warnText': 'edited concurrently by',
    'pg.rad.cleanTag': '0 Collisions',
    'pg.rad.cleanText': 'All 3 active worktrees hold disjoint file sets with isolated ports and Compose namespaces.',
    'pg.rad.jumpDiff': 'Jump to Collision Diff',
    'pg.rad.resolveLane': 'Keep api-lane Only',
    'pg.rad.inspectDiff': 'Inspect Diff',
    'pg.rad.openTab4': 'Open in Diff Review',
    'pg.rad.collisionTitle': 'Shared-File Overlap · shared/rate-limit.ts',
    'pg.rad.lanePeekTitle': 'Lane Diff Preview',
    'pg.rad.sharedTag': 'Overlap',

    'pg.arena.taskLabel': 'Arena Prompt',
    'pg.arena.taskText': 'Make webhook retry handler idempotent under concurrent deliveries',
    'pg.arena.rerun': 'Re-run Verify',
    'pg.arena.verifying': 'Running verify...',
    'pg.arena.tests': 'Verify',
    'pg.arena.time': 'Duration',
    'pg.arena.diff': 'Diff',
    'pg.arena.adopt': 'Adopt Winner',
    'pg.arena.adopted': 'Winner Adopted',
    'pg.arena.cleaned': 'Worktree removed · pane closed',
    'pg.arena.recommended': 'Recommended',
    'pg.arena.verdictApprove': 'Approve',
    'pg.arena.verdictRisk': 'High Risk',
    'pg.arena.verdictChanges': 'Changes Requested',
    'pg.arena.sumClaude': 'Uses DB unique constraint with INSERT ON CONFLICT for atomic idempotency; 12/12 tests pass.',
    'pg.arena.sumCodex': 'Fastest diff, but uses non-atomic check-then-insert vulnerable to concurrent replay.',
    'pg.arena.sumCodexFixed': 'Patched to transactional unique insert; concurrent replay test and read-only Judge pass.',
    'pg.arena.sumAgy': 'Solid retry state machine, but exponential backoff lacks a 30 s cap and fails test #12.',
    'pg.arena.sumAgyFixed': 'Added 30 s backoff cap; bun test re-verified at 12/12 PASS.',
    'pg.arena.judgeHead': 'Cross-Model Read-Only Judge Findings',
    'pg.arena.judgeMeta': 'Read-only review over git diff + test output · 0 write tools',
    'pg.arena.sendFix': 'Send Fix',
    'pg.arena.fixedBadge': 'Fixed & Verified',
    'pg.arena.f1Title': 'Non-atomic check-then-insert allows duplicate charges on concurrent replay',
    'pg.arena.f1Fix': 'Suggested fix: enforce UNIQUE(idempotency_key) with ON CONFLICT DO NOTHING.',
    'pg.arena.f2Title': 'Exponential backoff loop lacks 30 s upper bound; timeout spec #12 fails',
    'pg.arena.f2Fix': 'Suggested fix: clamp delay via Math.min(30_000, base * 2 ** attempt).',
    'pg.arena.receipt': 'Winner branch retained for PR; 2 losing worktrees removed and panes closed cleanly.',
    'pg.arena.resetArena': 'Reset Arena',

    'pg.rw.clickHint': 'Click any line number to comment',
    'pg.rw.commentLine': 'Comment line {n}',
    'pg.rw.diffLayout': 'Diff view layout',
    'pg.rw.unified': 'Unified',
    'pg.rw.split': 'Split',
    'pg.rw.composerTitle': 'Inline Line Comment',
    'pg.rw.placeholder': 'Write review note (dispatched with file:line to agent)',
    'pg.rw.preset1': 'Guard against windowMs <= 0',
    'pg.rw.preset2': 'Cap Map size to bound memory',
    'pg.rw.sendAgent': 'Send to Agent',
    'pg.rw.cancel': 'Cancel',
    'pg.rw.threadPatched': 'Dispatched via /herdr/act · patch applied',
    'pg.rw.cpHead': 'Git Checkpoints Timeline',
    'pg.rw.cpMeta': 'git write-tree · 0 git log pollution',
    'pg.rw.current': 'Current',
    'pg.rw.rewindBtn': 'Rewind',
    'pg.rw.safetyTag': 'Safety snapshot',
    'pg.rw.cpC1': 'Initial worktree baseline',
    'pg.rw.cpC2': 'Wire sliding-window options',
    'pg.rw.cpC3': 'Reset expired bucket window',
    'pg.rw.cpC4': 'Applied inline comment guard and Map cap',
    'pg.rw.cpPre': 'Auto pre-rewind safety snapshot',
    'pg.rw.toastPatched': 'Agent patch applied and recorded as a new checkpoint',
    'pg.rw.toastRewound': 'Restored tree OID · pre-rewind safety snapshot saved',
    'pg.rw.toastReset': 'Interactive playground reset to initial state',
    'pg.rw.toastFixSent': 'Sent Judge finding to lane and re-verified tests',
    'pg.rw.toastAdopted': 'Winner adopted and losing worktrees cleaned up',

    'arch.title': 'One multiplexed SSE stream for warm ACP pools and Herdr worktrees',
    'arch.lead': 'Track 1 handles native DSH ACP sessions with a warm stdio pool; Track 2 tails Herdr worktrees, collision radar, and Git checkpoints with zero cross-track imports and zero DSH DB writes.',
    'arch.filter.all': 'All Paths',
    'arch.filterLabel': 'Architecture track focus',
    'arch.filter.acp': 'Track 1 · ACP Pool',
    'arch.filter.herdr': 'Track 2 · Herdr Zero-Write',
    'arch.pause': 'Pause pulses',
    'arch.resume': 'Resume pulses',
    'arch.node.client': '8-Slot DSH Client',
    'arch.node.c1': 'Header engine popover · 0 DOM on native',
    'arch.node.c2': 'Cmd+K launcher · Arena & Doctor checks',
    'arch.node.c3': 'Syntax Diff · Inline comments & Rewind',
    'arch.node.h1': 'Host auth guard (HTTP 403)',
    'arch.node.h2': 'Viewport watch leases (0 on tab close)',
    'arch.node.h3': 'acp:* · herdr:state · herdr:runs',
    'arch.node.acpSub': '10m idle TTL · disk catalog cache · 1.51 ms hot history search',
    'arch.node.herdrSub': 'Unix socket push · deterministic port offsets · strict zero-write to DSH DB',
    'ch2.title': 'Syntax-highlighted Diff, inline comments, and one-click PR',
    'ch2.lead': 'Toggle Unified or Split views in the right-hand drawer, click any line number to dispatch targeted fixes, run cross-model Judge reviews, and open Pull Requests without leaving DSH.',
    'ch2.s1.t': 'Split / Unified syntax highlighting and inline comments',
    'ch2.s1.d': 'Zero-dependency lexical coloring with clickable line gutters that send file:line review notes directly to the active lane.',
    'ch2.s2.t': 'Read-only cross-model Judge and Best-of-N Arena',
    'ch2.s2.d': 'Review git diffs and test output with a different engine, grouped by Critical and Warning findings with one-click fixes.',
    'ch2.s3.t': 'Per-turn Git Checkpoints and shell: false guards',
    'ch2.s3.d': 'Temp-index write-tree snapshots never touch git log, auto-capture a pre-rewind safeguard, and execute with shell: false.',
    'ch3.title': 'Byte-offset transcript tailing and collision-free Worktree isolation',
    'ch3.lead': 'Read external AGY, Claude Code, Codex, and Pi transcripts in clean native typography while each parallel lane syncs .worktreeinclude, gets an isolated port, and flags shared-file overlaps.',
    'ch3.s1.t': '.worktreeinclude sync and deterministic port offsets',
    'ch3.s1.d': 'Copies untracked env files safely, assigns per-lane PORT and Compose namespaces, and supports APFS copy-on-write on macOS.',
    'ch3.s2.t': 'Portable handoff packs and cross-engine fork',
    'ch3.s2.d': 'Export 12 KiB summaries, Markdown, or dsh-fleet-chat.v1 JSON and dispatch straight into another local engine.',
    'ch3.s3.t': 'Write policies and allowlisted IDE launch',
    'ch3.s3.d': 'Switch between read-only, dsh-only, and all modes; open any worktree directly in Cursor, VS Code, or Zed via shell: false.',
    'bench.title': 'Verified millisecond budgets, not slogans',
    'bench.note': 'Measured across the automated test suite and live 3082 DSH sandbox.',
    'bench.m1.l': 'Engine swap',
    'bench.m1.d': 'Cached model catalogs and warm AcpProcessPool switch in place.',
    'bench.m2.l': '100-thread search',
    'bench.m2.d': 'Incremental mtime memory index (3.79 ms cold start).',
    'bench.m3.l': 'Multiplexed SSE',
    'bench.m3.d': 'One connection per tab carries snapshots, radar alerts, and watched frames.',
    'bench.m4.l': 'DSH DB writes',
    'bench.m4.d': 'Static and runtime tests enforce zero DSH storage writes from Herdr and Judge.',
    'bench.m5.l': 'Checkpoint timeout cap',
    'bench.m5.d': 'Large-repo circuit breaker skips cleanly within 5 s so turns never block.',
    'cli.title': 'Register in one command, diagnose 8 checks offline',
    'cli.note': 'Supports --dry-run diffs, timestamped backups, and offline Ed25519 license verification.',
    'cli.copy': 'Copy command',
    'cli.copyLabel': 'Copy current CLI command',
    'cli.tabsLabel': 'CLI command preview',
    'cli.outputLabel': 'CLI output',
    'pricing.kicker': 'Open Core & Offline Licensing',
    'pricing.title': 'All v0.7 local orchestration is MIT forever; add offline licenses for remote fleets',
    'pricing.lead': 'Verified completely offline with embedded Ed25519 public keys (DSHF1). Missing or expired keys fall back cleanly to Community without blocking local work.',
    'pricing.monthly': 'Monthly',
    'pricing.billingLabel': 'Billing period',
    'pricing.yearly': 'Annual · Save 35%',
    'pricing.forever': '/ forever',
    'pricing.perMonth': '/ mo',
    'pricing.perYear': '/ yr',
    'pricing.perSeat': '/ seat / mo',
    'pricing.popular': 'Remote fleets',
    'pricing.proAltMonthly': 'Or $149 / year · instant offline Ed25519 activation',
    'pricing.proAltYearly': 'Equivalent to $12.4 / mo ($19 monthly) · offline activation',
    'pricing.c.sub': 'Full local multi-agent orchestration, Best-of-N Judge, and Rewind workflow for individuals.',
    'pricing.c.f1': '4.9 ms local ACP switching (AGY, Claude, Codex, OpenCode)',
    'pricing.c.f2': '2–6 lane Worktree isolation, Collision Radar, Best-of-N Arena & Judge',
    'pricing.c.f3': 'Syntax-highlighted Split/Unified Diff, inline comments & Checkpoint Rewind',
    'pricing.c.f4': 'MIT core plugin with zero telemetry or phone-home checks',
    'pricing.c.cta': 'Copy install command',
    'pricing.p.sub': 'Built for engineers coordinating local and remote SSH agent fleets.',
    'pricing.p.f1': 'Everything in Community v0.7 local workflows',
    'pricing.p.f2': 'Unlimited SSH ControlMaster remote hosts',
    'pricing.p.f3': 'Team parallel run presets and priority updates',
    'pricing.p.f4': 'Offline Ed25519 DSHF1 license activated via CLI or Cmd+K',
    'pricing.p.cta': 'Get Pro license',
    'pricing.t.sub': 'For engineering teams needing multi-seat offline org licensing and support.',
    'pricing.t.f1': 'Everything in Pro with unlimited remote hosts',
    'pricing.t.f2': 'Multi-seat offline organization license and attribution',
    'pricing.t.f3': 'Structured audit exports and write-policy rollout guidance',
    'pricing.t.f4': 'Dedicated support channel and private deployment assistance',
    'pricing.t.cta': 'Contact Team sales',
    'pricing.foot': 'Non-blocking commercial policy: license persists locally (mode 0600) with env override.',
    'pricing.footLink': 'Email sales',
    'footer.desc': 'Multi-agent control plane plugin for DeepSeek Shell Host: native ACP, collision-free Worktree runs, Best-of-N Judge, and one-click PR.',
    'footer.docsLabel': 'Documentation',
    'footer.credit': 'All interface visuals captured directly from live dsh-fleet builds on DeepSeek Shell Host.',
    'toast.copied': 'Copied to clipboard',
    'toast.copyFail': 'Copy failed — please copy manually',
  },
}

const state = {
  lang: 'zh',
  theme: 'dark',
  surface: 'board',
  track: 'all',
  cli: 'install',
  billing: 'monthly',
  paused: false,
}

function createInitialPlayground() {
  return {
    tab: 'engine',
    engineId: 'agy',
    modelByEngine: {
      dsh: 'DeepSeek-V3.2',
      agy: 'Gemini 4 Neon',
      claude: 'claude-opus-4-6',
      codex: 'gpt-5.4-codex',
      opencode: 'deepseek-v3.2',
    },
    effortByEngine: {
      dsh: 'Standard',
      agy: 'High',
      claude: 'High',
      codex: 'xHigh',
      opencode: 'Medium',
    },
    execMode: 'Accept edits',
    switchCount: 1,
    lastLatencyMs: 4.6,
    flashEngine: false,
    turnLog: [],

    collisionActive: true,
    selectedLane: 'collision',

    verifying: false,
    adoptedLane: null,
    fixedFindings: {
      'codex-crit': false,
      'agy-warn': false,
    },

    diffLayout: 'unified',
    activeCheckpointId: 'cp-03',
    activeCommentLine: null,
    commentDraft: '',
    inlineComments: [],
    checkpoints: [
      { id: 'cp-03', oid: 'a84f2c1', time: '14:22:18', labelKey: 'pg.rw.cpC3', stats: '+14 -5', snapshot: 'v3', safety: false },
      { id: 'cp-02', oid: '7e19b04', time: '14:19:04', labelKey: 'pg.rw.cpC2', stats: '+8 -2', snapshot: 'v2', safety: false },
      { id: 'cp-01', oid: '3d90e12', time: '14:15:40', labelKey: 'pg.rw.cpC1', stats: '+0 -0', snapshot: 'v1', safety: false },
    ],
    preRewindSeq: 0,
  }
}

let pg = createInitialPlayground()

const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => [...document.querySelectorAll(sel)]

function t(key, vars = {}) {
  const value = I18N[state.lang]?.[key] ?? I18N.zh[key] ?? key
  return Object.entries(vars).reduce((text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)), value)
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function showToast(message) {
  const host = $('#toastHost')
  if (!host) return
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = message
  host.appendChild(el)
  while (host.children.length > 2) host.firstElementChild?.remove()
  setTimeout(() => el.remove(), 2400)
}

function renderHeroShot() {
  const img = $('#heroShot')
  const spec = SURFACES[state.surface] || SURFACES.board
  if (!img) return
  const nextSrc = state.theme === 'light' ? spec.light : spec.dark
  if (img.getAttribute('src') !== nextSrc) img.setAttribute('src', nextSrc)
  img.alt = state.lang === 'en' ? spec.altEn : spec.altZh
}

function renderCli() {
  const item = CLI_SNIPPETS[state.cli] || CLI_SNIPPETS.install
  const out = $('#termOutput')
  const copyBtn = $('#cliCopyBtn')
  if (out) out.innerHTML = state.lang === 'en' ? item.en : item.zh
  if (copyBtn) copyBtn.dataset.copy = item.cmd
}

function renderPricing() {
  const priceEl = $('#proPrice')
  const unitEl = $('#proUnit')
  const altEl = $('#proAlt')
  if (!priceEl || !unitEl || !altEl) return
  if (state.billing === 'yearly') {
    priceEl.textContent = '$149'
    unitEl.textContent = t('pricing.perYear')
    altEl.textContent = t('pricing.proAltYearly')
  } else {
    priceEl.textContent = '$19'
    unitEl.textContent = t('pricing.perMonth')
    altEl.textContent = t('pricing.proAltMonthly')
  }
}

/* ==================== PLAYGROUND RENDERERS ==================== */

function renderEngineTab() {
  const eng = PG_ENGINES.find((item) => item.id === pg.engineId) || PG_ENGINES[1]
  const activeModel = pg.modelByEngine[eng.id] || eng.models[0]
  const activeEffort = pg.effortByEngine[eng.id] || eng.efforts[0]
  const isEn = state.lang === 'en'

  const engineRows = PG_ENGINES.map((item) => {
    const active = item.id === eng.id
    return `
      <button type="button" class="pg-engine-row${active ? ' is-active' : ''}" data-pg-engine="${item.id}" aria-pressed="${active}">
        <span class="pg-engine-left">
          <i class="eng-dot ${item.dot}"></i>
          <span class="pg-engine-name">${isEn ? item.nameEn : item.nameZh}</span>
        </span>
        <span class="pg-engine-right">
          <span class="pg-badge${item.id === 'dsh' ? '' : ' pg-badge-green'}">${isEn ? item.statusEn : item.statusZh}</span>
          <span class="pg-engine-ms">${item.latencyMs.toFixed(1)} ms</span>
        </span>
      </button>
    `
  }).join('')

  const modelPills = eng.models.map((m) => `
    <button type="button" class="pg-pill-btn${m === activeModel ? ' is-active' : ''}" data-pg-model="${escapeHtml(m)}" aria-pressed="${m === activeModel}">
      ${escapeHtml(m)}
    </button>
  `).join('')

  const effortPills = eng.efforts.map((ef) => `
    <button type="button" class="pg-pill-btn${ef === activeEffort ? ' is-active' : ''}" data-pg-effort="${escapeHtml(ef)}" aria-pressed="${ef === activeEffort}">
      ${escapeHtml(ef)}
    </button>
  `).join('')

  const modePills = PG_EXEC_MODES.map((md) => `
    <button type="button" class="pg-pill-btn${md.id === pg.execMode ? ' is-active' : ''}" data-pg-mode="${escapeHtml(md.id)}" aria-pressed="${md.id === pg.execMode}">
      ${isEn ? md.en : md.zh}
    </button>
  `).join('')

  const turnsHtml = pg.turnLog.length
    ? pg.turnLog.map((turn) => {
      const target = PG_ENGINES.find((item) => item.id === turn.engineId) || eng
      return `
        <div class="pg-turn-item">
          <div class="pg-turn-head">
            <span><i class="eng-dot ${target.dot}"></i> ${isEn ? target.nameEn : target.nameZh} · ${escapeHtml(turn.model)} (${escapeHtml(turn.effort)})</span>
            <span class="pg-badge pg-badge-accent">${turn.latencyMs.toFixed(1)} ms</span>
          </div>
          <div>${isEn ? target.replyEn : target.replyZh}</div>
        </div>
      `
    }).join('')
    : `
      <div class="pg-turn-item">
        <div class="pg-turn-head">
          <span><i class="eng-dot ${eng.dot}"></i> ${isEn ? eng.nameEn : eng.nameZh} · ${escapeHtml(activeModel)}</span>
          <span class="pg-badge">${escapeHtml(pg.execMode)}</span>
        </div>
        <div>${isEn ? eng.replyEn : eng.replyZh}</div>
      </div>
    `

  return `
    <div class="pg-split-engine">
      <div class="pg-card">
        <div class="pg-card-head">
          <span class="pg-card-title">${t('pg.eng.title')}</span>
          <span class="pg-card-meta">${t('pg.eng.meta')}</span>
        </div>
        <div class="pg-engine-list" role="group" aria-label="${t('pg.eng.title')}">
          ${engineRows}
        </div>
        <div class="pg-control-group">
          <span class="pg-control-label">${t('pg.eng.model')}</span>
          <div class="pg-pill-row">${modelPills}</div>
        </div>
        <div class="pg-control-group">
          <span class="pg-control-label">${t('pg.eng.effort')}</span>
          <div class="pg-pill-row">${effortPills}</div>
        </div>
        <div class="pg-control-group">
          <span class="pg-control-label">${t('pg.eng.mode')}</span>
          <div class="pg-pill-row">${modePills}</div>
        </div>
      </div>

      <div class="pg-card">
        <div class="pg-card-head">
          <span class="pg-card-title">${t('pg.eng.session')}</span>
          <span class="pg-card-meta">thread/04-rate-limit</span>
        </div>

        <div class="pg-dsh-bar">
          <span class="pg-active-capsule">
            <i class="eng-dot ${eng.dot}"></i>
            <span>${isEn ? eng.nameEn : eng.nameZh}</span>
          </span>
          <div class="pg-pill-row">
            <span class="pg-badge pg-badge-accent">${escapeHtml(activeModel)}</span>
            <span class="pg-badge">${escapeHtml(activeEffort)}</span>
            <span class="pg-badge">${escapeHtml(pg.execMode)}</span>
          </div>
        </div>

        <div class="pg-latency-hero${pg.flashEngine ? ' is-flash' : ''}" id="pgLatencyBox">
          <div class="pg-latency-num">${pg.lastLatencyMs.toFixed(1)}<span class="pg-latency-unit">ms</span></div>
          <div class="pg-latency-note">${eng.id === 'dsh' ? t('pg.eng.latencyNative') : t('pg.eng.latencyWarm')}</div>
        </div>

        <div class="pg-stat-grid">
          <div class="pg-stat-box">
            <span class="pg-stat-k">${t('pg.eng.statPool')}</span>
            <span class="pg-stat-v">${isEn ? eng.poolEn : eng.poolZh}</span>
          </div>
          <div class="pg-stat-box">
            <span class="pg-stat-k">${t('pg.eng.statCatalog')}</span>
            <span class="pg-stat-v">${t('pg.eng.statCatalogVal')}</span>
          </div>
          <div class="pg-stat-box">
            <span class="pg-stat-k">${t('pg.eng.statCount')}</span>
            <span class="pg-stat-v">#${pg.switchCount}</span>
          </div>
        </div>

        <div class="pg-route-log" tabindex="0" role="region" aria-live="polite" aria-atomic="true" aria-label="${t('pg.eng.requestLog')}">
          POST /plugin/fleet/acp/select -&gt; 200 OK (${pg.lastLatencyMs.toFixed(1)}ms) · engine=${eng.id} · model=${escapeHtml(activeModel)} · effort=${escapeHtml(activeEffort)}
        </div>

        <div class="pg-turn-list">
          ${turnsHtml}
        </div>

        <div class="pg-dispatch-row">
          <span class="pg-dispatch-hint">${t('pg.eng.dispatchHint')}</span>
          <button type="button" class="btn btn-primary btn-sm" data-pg-action="dispatch-turn">${t('pg.eng.dispatch')}</button>
        </div>
      </div>
    </div>
  `
}

function renderDiffLines(lines) {
  return lines.map((line) => {
    const cls = line.type === 'add' ? ' is-add' : line.type === 'del' ? ' is-del' : ''
    const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
    return `
      <div class="pg-diff-line${cls}">
        <span class="pg-gutter-old">${line.old === '' ? '' : line.old}</span>
        <span class="pg-gutter-old">${line.nw === '' ? '' : line.nw}</span>
        <span class="pg-diff-sign">${sign}</span>
        <span class="pg-diff-text">${line.html}</span>
      </div>
    `
  }).join('')
}

function renderRadarTab() {
  const collision = pg.collisionActive

  const bannerHtml = collision
    ? `
      <div class="pg-radar-banner" role="status">
        <div class="pg-radar-info">
          <span class="pg-badge pg-badge-amber">${t('pg.rad.warnTag')}</span>
          <span><code>shared/rate-limit.ts</code> ${t('pg.rad.warnText')} <strong>api-lane (:3101)</strong> &amp; <strong>billing-lane (:3102)</strong></span>
        </div>
        <div class="pg-radar-actions">
          <button type="button" class="btn btn-primary btn-sm" data-pg-action="jump-collision-diff">${t('pg.rad.jumpDiff')}</button>
          <button type="button" class="btn btn-subtle btn-sm" data-pg-action="toggle-collision">${t('pg.rad.resolveLane')}</button>
        </div>
      </div>
    `
    : `
      <div class="pg-radar-banner is-clean" role="status">
        <div class="pg-radar-info">
          <span class="pg-badge pg-badge-green">${t('pg.rad.cleanTag')}</span>
          <span>${t('pg.rad.cleanText')}</span>
        </div>
        <div class="pg-radar-actions">
          <button type="button" class="btn btn-subtle btn-sm" data-pg-action="toggle-collision">${t('pg.rad.toggleSim')}</button>
        </div>
      </div>
    `

  const lanesHtml = PG_RADAR_LANES.map((lane) => {
    const files = lane.id === 'billing-lane' && collision
      ? [...lane.baseFiles, lane.collisionFile]
      : lane.baseFiles
    const colliding = collision && (lane.id === 'api-lane' || lane.id === 'billing-lane')
    const selected = pg.selectedLane === lane.id || (pg.selectedLane === 'collision' && colliding)

    const filesMarkup = files.map((f) => {
      const isSharedConflict = collision && f.shared
      return `
        <li class="pg-file-row${isSharedConflict ? ' is-collision-file' : ''}">
          <span class="pg-file-name">${escapeHtml(f.path)}</span>
          <span class="pg-diff-stat">
            ${isSharedConflict ? `<span class="pg-badge pg-badge-amber">${t('pg.rad.sharedTag')}</span>` : ''}
            <span class="stat-add">+${f.add}</span>
            <span class="stat-del">-${f.del}</span>
          </span>
        </li>
      `
    }).join('')

    return `
      <article class="pg-lane-card${colliding ? ' is-colliding' : ''}${selected ? ' is-selected' : ''}">
        <div class="pg-lane-top">
          <span class="pg-lane-title"><i class="eng-dot ${lane.dot}"></i>${lane.id}</span>
          <span class="pg-port-badge">${lane.port}</span>
        </div>
        <div class="pg-lane-sub">${lane.engine} · ${lane.branch}</div>
        <ul class="pg-file-list">${filesMarkup}</ul>
        <div class="pg-lane-foot">
          <span class="pg-card-meta">${lane.env.split('·')[1].trim()}</span>
          <button type="button" class="btn btn-subtle btn-sm" data-pg-lane="${lane.id}">${t('pg.rad.inspectDiff')}</button>
        </div>
      </article>
    `
  }).join('')

  let peekHtml = ''
  if (pg.selectedLane === 'collision' && collision) {
    peekHtml = `
      <div class="pg-diff-peek" id="pgRadarDiffPeek">
        <div class="pg-diff-peek-bar">
          <div class="pg-diff-file">
            <span class="pg-badge pg-badge-amber">${t('pg.rad.warnTag')}</span>
            <span>${t('pg.rad.collisionTitle')}</span>
          </div>
          <button type="button" class="btn btn-subtle btn-sm" data-pg-action="open-rewind-tab">${t('pg.rad.openTab4')}</button>
        </div>
        <div class="pg-collision-split">
          <div class="pg-collision-pane">
            <div class="pg-collision-pane-head">
              <span>api-lane · wt/v07-api-lane</span>
              <span class="pg-port-badge">:3101</span>
            </div>
            <div class="pg-diff-code">${renderDiffLines(PG_COLLISION_DIFF.lane1)}</div>
          </div>
          <div class="pg-collision-pane">
            <div class="pg-collision-pane-head">
              <span>billing-lane · wt/v07-billing-lane</span>
              <span class="pg-port-badge">:3102</span>
            </div>
            <div class="pg-diff-code">${renderDiffLines(PG_COLLISION_DIFF.lane2)}</div>
          </div>
        </div>
      </div>
    `
  } else {
    const lane = PG_RADAR_LANES.find((item) => item.id === pg.selectedLane) || PG_RADAR_LANES[0]
    peekHtml = `
      <div class="pg-diff-peek" id="pgRadarDiffPeek">
        <div class="pg-diff-peek-bar">
          <div class="pg-diff-file">
            <span class="pg-port-badge">${lane.port}</span>
            <span>${t('pg.rad.lanePeekTitle')} · ${escapeHtml(lane.diffFile)}</span>
          </div>
          <span class="pg-card-meta">${escapeHtml(lane.env)}</span>
        </div>
        <div class="pg-diff-code">${renderDiffLines(lane.diffLines)}</div>
      </div>
    `
  }

  return `
    <div class="pg-toolbar">
      <div class="pg-toolbar-meta">
        <span class="pg-badge pg-badge-green">${t('pg.rad.envBadge')}</span>
        <span class="pg-badge">${t('pg.rad.cowBadge')}</span>
      </div>
      <button type="button" class="btn btn-subtle btn-sm" data-pg-action="toggle-collision">
        ${collision ? t('pg.rad.toggleFix') : t('pg.rad.toggleSim')}
      </button>
    </div>
    ${bannerHtml}
    <div class="pg-lane-grid">${lanesHtml}</div>
    ${peekHtml}
  `
}

function renderArenaTab() {
  const codexFixed = pg.fixedFindings['codex-crit']
  const agyFixed = pg.fixedFindings['agy-warn']

  const contestants = [
    {
      id: 'claude',
      name: 'Claude Code',
      model: 'claude-opus-4-6',
      dot: 'eng-claude',
      pass: true,
      tests: '12/12 PASS',
      duration: '1.6 s',
      diff: '+38 -9',
      verdictKey: 'pg.arena.verdictApprove',
      verdictClass: 'pg-badge-green',
      recommended: true,
      summary: t('pg.arena.sumClaude'),
    },
    {
      id: 'codex',
      name: 'Codex',
      model: 'gpt-5.4-codex',
      dot: 'eng-codex',
      pass: true,
      tests: '12/12 PASS',
      duration: codexFixed ? '1.3 s' : '1.2 s',
      diff: codexFixed ? '+34 -8' : '+29 -6',
      verdictKey: codexFixed ? 'pg.arena.verdictApprove' : 'pg.arena.verdictRisk',
      verdictClass: codexFixed ? 'pg-badge-green' : 'pg-badge-red',
      recommended: false,
      summary: codexFixed ? t('pg.arena.sumCodexFixed') : t('pg.arena.sumCodex'),
    },
    {
      id: 'agy',
      name: 'Antigravity (AGY)',
      model: 'Gemini 4 Neon',
      dot: 'eng-agy',
      pass: agyFixed,
      tests: agyFixed ? '12/12 PASS' : '11/12 FAIL',
      duration: agyFixed ? '1.7 s' : '1.9 s',
      diff: agyFixed ? '+54 -14' : '+51 -14',
      verdictKey: agyFixed ? 'pg.arena.verdictApprove' : 'pg.arena.verdictChanges',
      verdictClass: agyFixed ? 'pg-badge-green' : 'pg-badge-amber',
      recommended: false,
      summary: agyFixed ? t('pg.arena.sumAgyFixed') : t('pg.arena.sumAgy'),
    },
  ]

  const cardsHtml = contestants.map((c) => {
    const isWinner = pg.adoptedLane === c.id
    const isEliminated = pg.adoptedLane !== null && !isWinner
    const classes = [
      'pg-arena-card',
      isWinner ? 'is-winner' : '',
      isEliminated ? 'is-eliminated' : '',
      pg.verifying ? 'is-verifying' : '',
    ].filter(Boolean).join(' ')

    return `
      <article class="${classes}">
        <div class="pg-lane-top">
          <span class="pg-lane-title"><i class="eng-dot ${c.dot}"></i>${c.name}</span>
          ${isWinner
            ? `<span class="pg-badge pg-badge-green">${t('pg.arena.adopted')}</span>`
            : c.recommended && !pg.adoptedLane
              ? `<span class="pg-badge pg-badge-accent">${t('pg.arena.recommended')}</span>`
              : `<span class="pg-badge ${c.verdictClass}">${t(c.verdictKey)}</span>`}
        </div>
        <div class="pg-lane-sub">${c.model}</div>
        <div class="pg-score-metrics">
          <div class="pg-score-cell">
            <span class="pg-score-k">${t('pg.arena.tests')}</span>
            <span class="pg-score-v" style="color:${c.pass ? 'var(--green)' : 'var(--red)'}">${pg.verifying ? '...' : c.tests}</span>
          </div>
          <div class="pg-score-cell">
            <span class="pg-score-k">${t('pg.arena.time')}</span>
            <span class="pg-score-v">${c.duration}</span>
          </div>
          <div class="pg-score-cell">
            <span class="pg-score-k">${t('pg.arena.diff')}</span>
            <span class="pg-score-v">${c.diff}</span>
          </div>
        </div>
        <p class="pg-arena-summary">${isEliminated ? t('pg.arena.cleaned') : c.summary}</p>
        <div class="pg-lane-foot">
          <span class="pg-badge ${c.verdictClass}">${t(c.verdictKey)}</span>
          <button
            type="button"
            class="btn ${isWinner ? 'btn-primary' : c.recommended && !pg.adoptedLane ? 'btn-primary' : 'btn-subtle'} btn-sm"
            data-pg-adopt="${c.id}"
            ${isWinner || isEliminated ? 'disabled' : ''}
          >
            ${isWinner ? t('pg.arena.adopted') : t('pg.arena.adopt')}
          </button>
        </div>
      </article>
    `
  }).join('')

  const findings = [
    {
      id: 'codex-crit',
      severity: 'critical',
      lane: 'Codex',
      loc: 'server/webhook.ts:47',
      title: t('pg.arena.f1Title'),
      fix: t('pg.arena.f1Fix'),
      fixed: codexFixed,
    },
    {
      id: 'agy-warn',
      severity: 'warning',
      lane: 'AGY',
      loc: 'server/retry.ts:83',
      title: t('pg.arena.f2Title'),
      fix: t('pg.arena.f2Fix'),
      fixed: agyFixed,
    },
  ]

  const findingsHtml = findings.map((f) => `
    <div class="pg-finding-row${f.fixed ? ' is-fixed' : ''}">
      <div class="pg-finding-body">
        <div class="pg-finding-meta">
          <span class="pg-badge ${f.fixed ? 'pg-badge-green' : f.severity === 'critical' ? 'pg-badge-red' : 'pg-badge-amber'}">
            ${f.fixed ? t('pg.arena.fixedBadge') : f.severity}
          </span>
          <span>${f.lane}</span>
          <span>${f.loc}</span>
        </div>
        <div class="pg-finding-title">${f.title}</div>
        <div class="pg-finding-fix">${f.fix}</div>
      </div>
      <button type="button" class="btn btn-subtle btn-sm" data-pg-fix="${f.id}" ${f.fixed || pg.adoptedLane ? 'disabled' : ''}>
        ${f.fixed ? t('pg.arena.fixedBadge') : t('pg.arena.sendFix')}
      </button>
    </div>
  `).join('')

  const receiptHtml = pg.adoptedLane
    ? `
      <div class="pg-adopt-receipt" role="status">
        <span><strong>${pg.adoptedLane}</strong> · ${t('pg.arena.receipt')}</span>
        <button type="button" class="btn btn-subtle btn-sm" data-pg-action="reset-arena">${t('pg.arena.resetArena')}</button>
      </div>
    `
    : ''

  return `
    <div class="pg-toolbar">
      <div class="pg-toolbar-meta">
        <span class="pg-badge pg-badge-accent">${t('pg.arena.taskLabel')}</span>
        <span class="pg-card-title">${t('pg.arena.taskText')}</span>
      </div>
      <div class="pg-toolbar-meta">
        <span class="pg-repo-chip">bun test test/webhook.test.ts</span>
        <button type="button" class="btn btn-subtle btn-sm" data-pg-action="rerun-verify" ${pg.adoptedLane ? 'disabled' : ''}>
          ${pg.verifying ? t('pg.arena.verifying') : t('pg.arena.rerun')}
        </button>
      </div>
    </div>

    <div class="pg-arena-grid">${cardsHtml}</div>

    <div class="pg-judge-panel">
      <div class="pg-judge-head">
        <span class="pg-card-title">${t('pg.arena.judgeHead')}</span>
        <span class="pg-card-meta">${t('pg.arena.judgeMeta')}</span>
      </div>
      <div class="pg-finding-list">${findingsHtml}</div>
    </div>
    ${receiptHtml}
  `
}

function renderRewindTab() {
  const activeCp = pg.checkpoints.find((c) => c.id === pg.activeCheckpointId) || pg.checkpoints[0]
  const snap = PG_DIFF_SNAPSHOTS[activeCp.snapshot] || PG_DIFF_SNAPSHOTS.v3

  let diffBodyHtml = ''
  if (pg.diffLayout === 'split') {
    const leftRows = []
    const rightRows = []
    for (const line of snap.lines) {
      if (line.type === 'ctx') {
        leftRows.push(`<div class="pg-diff-split-row"><span class="pg-gutter-old">${line.old}</span><span class="pg-diff-text">${line.html}</span></div>`)
        rightRows.push(`<div class="pg-diff-split-row"><button type="button" class="pg-gutter-btn" data-pg-comment-line="${line.nw}" aria-label="${t('pg.rw.commentLine', { n: line.nw })}"><span class="pg-plus-hint">+</span><span>${line.nw}</span></button><span class="pg-diff-text">${line.html}</span></div>`)
      } else if (line.type === 'del') {
        leftRows.push(`<div class="pg-diff-split-row is-del"><span class="pg-gutter-old">${line.old}</span><span class="pg-diff-text">${line.html}</span></div>`)
        rightRows.push(`<div class="pg-diff-split-row is-empty"><span class="pg-gutter-old"></span><span class="pg-diff-text"></span></div>`)
      } else {
        leftRows.push(`<div class="pg-diff-split-row is-empty"><span class="pg-gutter-old"></span><span class="pg-diff-text"></span></div>`)
        rightRows.push(`<div class="pg-diff-split-row is-add"><button type="button" class="pg-gutter-btn" data-pg-comment-line="${line.nw}" aria-label="${t('pg.rw.commentLine', { n: line.nw })}"><span class="pg-plus-hint">+</span><span>${line.nw}</span></button><span class="pg-diff-text">${line.html}</span></div>`)
      }
    }
    diffBodyHtml = `
      <div class="pg-diff-split-table">
        <div class="pg-diff-split-col">${leftRows.join('')}</div>
        <div class="pg-diff-split-col">${rightRows.join('')}</div>
      </div>
    `
  } else {
    diffBodyHtml = snap.lines.map((line) => {
      const cls = line.patch ? ' is-patch-new' : line.type === 'add' ? ' is-add' : line.type === 'del' ? ' is-del' : ''
      const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
      const lineNum = line.nw !== '' ? line.nw : line.old
      const commentsOnLine = pg.inlineComments.filter((c) => c.line === lineNum && activeCp.snapshot === 'v4')

      let extra = ''
      for (const c of commentsOnLine) {
        extra += `
          <div class="pg-inline-thread">
            <span><strong>server/rate-limit.ts:L${c.line}</strong> — ${escapeHtml(c.text)}</span>
            <span class="pg-badge pg-badge-green">${t('pg.rw.threadPatched')}</span>
          </div>
        `
      }

      if (pg.activeCommentLine === lineNum) {
        extra += renderCommentComposer(lineNum)
      }

      return `
        <div class="pg-diff-line${cls}">
          <span class="pg-gutter-old">${line.old === '' ? '' : line.old}</span>
          <button type="button" class="pg-gutter-btn" data-pg-comment-line="${lineNum}" aria-label="${t('pg.rw.commentLine', { n: lineNum })}">
            <span class="pg-plus-hint">+</span>
            <span>${line.nw === '' ? '' : line.nw}</span>
          </button>
          <span class="pg-diff-sign">${sign}</span>
          <span class="pg-diff-text">${line.html}</span>
        </div>
        ${extra}
      `
    }).join('')
  }

  const splitComposer = pg.diffLayout === 'split' && pg.activeCommentLine !== null
    ? renderCommentComposer(pg.activeCommentLine)
    : ''

  const cpItemsHtml = pg.checkpoints.map((cp) => {
    const current = cp.id === pg.activeCheckpointId
    return `
      <div class="pg-cp-item${current ? ' is-current' : ''}${cp.safety ? ' is-safety' : ''}">
        <div class="pg-cp-top">
          <span class="pg-cp-oid">${cp.oid}</span>
          <span class="pg-cp-time">${cp.time}</span>
        </div>
        <div class="pg-cp-desc">${t(cp.labelKey)}</div>
        <div class="pg-cp-foot">
          <span class="pg-badge${cp.safety ? ' pg-badge-accent' : ''}">${cp.safety ? t('pg.rw.safetyTag') : cp.stats}</span>
          ${current
            ? `<span class="pg-badge pg-badge-green">${t('pg.rw.current')}</span>`
            : `<button type="button" class="btn btn-subtle btn-sm" data-pg-rewind="${cp.id}">${t('pg.rw.rewindBtn')}</button>`}
        </div>
      </div>
    `
  }).join('')

  return `
    <div class="pg-split-rewind">
      <div class="pg-diff-box">
        <div class="pg-diff-toolbar">
          <div class="pg-diff-file">
            <span>server/rate-limit.ts</span>
            <span class="pg-badge pg-badge-green">${snap.stats}</span>
            <span class="pg-card-meta">${t('pg.rw.clickHint')}</span>
          </div>
          <div class="seg-group" role="tablist" aria-label="${t('pg.rw.diffLayout')}">
            <button type="button" class="seg-btn${pg.diffLayout === 'unified' ? ' is-active' : ''}" role="tab" aria-selected="${pg.diffLayout === 'unified'}" tabindex="${pg.diffLayout === 'unified' ? 0 : -1}" aria-controls="pgDiffCode" data-pg-diff-layout="unified">${t('pg.rw.unified')}</button>
            <button type="button" class="seg-btn${pg.diffLayout === 'split' ? ' is-active' : ''}" role="tab" aria-selected="${pg.diffLayout === 'split'}" tabindex="${pg.diffLayout === 'split' ? 0 : -1}" aria-controls="pgDiffCode" data-pg-diff-layout="split">${t('pg.rw.split')}</button>
          </div>
        </div>
        <div class="pg-diff-code" id="pgDiffCode" role="tabpanel">
          ${diffBodyHtml}
        </div>
        ${splitComposer}
      </div>

      <aside class="pg-cp-panel">
        <div class="pg-card-head">
          <span class="pg-card-title">${t('pg.rw.cpHead')}</span>
          <span class="pg-card-meta">${t('pg.rw.cpMeta')}</span>
        </div>
        <div class="pg-cp-list">
          ${cpItemsHtml}
        </div>
      </aside>
    </div>
  `
}

function renderCommentComposer(lineNum) {
  return `
    <div class="pg-composer">
      <div class="pg-composer-head">
        <span>${t('pg.rw.composerTitle')} · server/rate-limit.ts:L${lineNum}</span>
        <button type="button" class="btn btn-subtle btn-sm" data-pg-action="close-composer">${t('pg.rw.cancel')}</button>
      </div>
      <div class="pg-composer-presets">
        <button type="button" class="pg-pill-btn" data-pg-preset="${escapeHtml(t('pg.rw.preset1'))}">${escapeHtml(t('pg.rw.preset1'))}</button>
        <button type="button" class="pg-pill-btn" data-pg-preset="${escapeHtml(t('pg.rw.preset2'))}">${escapeHtml(t('pg.rw.preset2'))}</button>
      </div>
      <div class="pg-composer-input-row">
        <input
          type="text"
          class="pg-input"
          id="pgCommentInput"
          value="${escapeHtml(pg.commentDraft)}"
          placeholder="${escapeHtml(t('pg.rw.placeholder'))}"
          aria-label="${escapeHtml(t('pg.rw.composerTitle'))}"
        >
        <button type="button" class="btn btn-primary btn-sm" data-pg-action="submit-comment">${t('pg.rw.sendAgent')}</button>
      </div>
    </div>
  `
}

function renderPlayground() {
  const panel = $('#pgPanel')
  if (!panel) return

  const focusedTab = document.activeElement?.matches?.('[role="tab"]')
    ? {
        id: document.activeElement.id,
        pgTab: document.activeElement.dataset.pgTab,
        diffLayout: document.activeElement.dataset.pgDiffLayout,
      }
    : null

  const tabIdMap = {
    engine: 'pgTabEngine',
    radar: 'pgTabRadar',
    arena: 'pgTabArena',
    rewind: 'pgTabRewind',
  }

  for (const btn of $$('.pg-tab')) {
    const active = btn.dataset.pgTab === pg.tab
    btn.classList.toggle('is-active', active)
    btn.setAttribute('aria-selected', String(active))
    btn.tabIndex = active ? 0 : -1
  }
  panel.setAttribute('aria-labelledby', tabIdMap[pg.tab] || 'pgTabEngine')

  if (pg.tab === 'engine') panel.innerHTML = renderEngineTab()
  else if (pg.tab === 'radar') panel.innerHTML = renderRadarTab()
  else if (pg.tab === 'arena') panel.innerHTML = renderArenaTab()
  else if (pg.tab === 'rewind') panel.innerHTML = renderRewindTab()

  if (focusedTab) {
    const nextTab = [...document.querySelectorAll('[role="tab"]')].find((tab) =>
      (focusedTab.id && tab.id === focusedTab.id) ||
      (focusedTab.pgTab && tab.dataset.pgTab === focusedTab.pgTab) ||
      (focusedTab.diffLayout && tab.dataset.pgDiffLayout === focusedTab.diffLayout))
    nextTab?.focus()
  }

  pg.flashEngine = false
}

function submitInlineComment() {
  const input = $('#pgCommentInput')
  const raw = (input ? input.value : pg.commentDraft).trim()
  const text = raw || t('pg.rw.preset1')
  const line = pg.activeCommentLine ?? 16

  pg.inlineComments.push({ line, text })
  pg.activeCommentLine = null
  pg.commentDraft = ''

  if (!pg.checkpoints.some((c) => c.id === 'cp-04')) {
    pg.checkpoints.unshift({
      id: 'cp-04',
      oid: 'e91c4b2',
      time: '14:24:05',
      labelKey: 'pg.rw.cpC4',
      stats: '+20 -5',
      snapshot: 'v4',
      safety: false,
    })
  }
  pg.activeCheckpointId = 'cp-04'
  renderPlayground()
  showToast(t('pg.rw.toastPatched'))
}

function triggerRewind(targetId) {
  const currentCp = pg.checkpoints.find((c) => c.id === pg.activeCheckpointId)
  const targetCp = pg.checkpoints.find((c) => c.id === targetId)
  if (!targetCp || targetCp.id === pg.activeCheckpointId) return

  if (currentCp && !currentCp.safety && !pg.checkpoints.some((c) => c.safety && c.snapshot === currentCp.snapshot)) {
    pg.preRewindSeq += 1
    pg.checkpoints.unshift({
      id: `pre-rewind-${pg.preRewindSeq}`,
      oid: 'f2c09a8',
      time: '14:25:11',
      labelKey: 'pg.rw.cpPre',
      stats: currentCp.stats,
      snapshot: currentCp.snapshot,
      safety: true,
    })
  }

  pg.activeCheckpointId = targetCp.id
  pg.activeCommentLine = null
  renderPlayground()
  showToast(`${t('pg.rw.toastRewound')} (${targetCp.oid})`)
}

function bindPlaygroundEvents() {
  for (const tabBtn of $$('.pg-tab')) {
    tabBtn.addEventListener('click', () => {
      pg.tab = tabBtn.dataset.pgTab || 'engine'
      renderPlayground()
    })
  }

  $('#pgResetBtn')?.addEventListener('click', () => {
    const keepTab = pg.tab
    pg = createInitialPlayground()
    pg.tab = keepTab
    renderPlayground()
    showToast(t('pg.rw.toastReset'))
  })

  const panel = $('#pgPanel')
  if (!panel) return

  panel.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'pgCommentInput') {
      pg.commentDraft = e.target.value
    }
  })

  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'pgCommentInput') {
      e.preventDefault()
      submitInlineComment()
    }
  })

  panel.addEventListener('click', (e) => {
    const target = e.target.closest('button')
    if (!target || target.disabled) return

    if (target.dataset.pgEngine) {
      const next = PG_ENGINES.find((item) => item.id === target.dataset.pgEngine)
      if (next) {
        pg.engineId = next.id
        pg.lastLatencyMs = next.latencyMs
        pg.switchCount += 1
        pg.flashEngine = true
        renderPlayground()
      }
      return
    }

    if (target.dataset.pgModel) {
      pg.modelByEngine[pg.engineId] = target.dataset.pgModel
      pg.lastLatencyMs = pg.engineId === 'dsh' ? 0.0 : 0.8
      pg.flashEngine = true
      renderPlayground()
      return
    }

    if (target.dataset.pgEffort) {
      pg.effortByEngine[pg.engineId] = target.dataset.pgEffort
      pg.lastLatencyMs = pg.engineId === 'dsh' ? 0.0 : 0.6
      pg.flashEngine = true
      renderPlayground()
      return
    }

    if (target.dataset.pgMode) {
      pg.execMode = target.dataset.pgMode
      renderPlayground()
      return
    }

    if (target.dataset.pgLane) {
      pg.selectedLane = target.dataset.pgLane
      renderPlayground()
      return
    }

    if (target.dataset.pgAdopt) {
      pg.adoptedLane = target.dataset.pgAdopt
      renderPlayground()
      showToast(t('pg.rw.toastAdopted'))
      return
    }

    if (target.dataset.pgFix) {
      pg.fixedFindings[target.dataset.pgFix] = true
      renderPlayground()
      showToast(t('pg.rw.toastFixSent'))
      return
    }

    if (target.dataset.pgDiffLayout) {
      pg.diffLayout = target.dataset.pgDiffLayout
      renderPlayground()
      return
    }

    if (target.dataset.pgCommentLine) {
      const lineNum = Number(target.dataset.pgCommentLine)
      pg.activeCommentLine = pg.activeCommentLine === lineNum ? null : lineNum
      pg.commentDraft = ''
      renderPlayground()
      $('#pgCommentInput')?.focus()
      return
    }

    if (target.dataset.pgPreset) {
      pg.commentDraft = target.dataset.pgPreset
      const input = $('#pgCommentInput')
      if (input) {
        input.value = pg.commentDraft
        input.focus()
      }
      return
    }

    if (target.dataset.pgRewind) {
      triggerRewind(target.dataset.pgRewind)
      return
    }

    const action = target.dataset.pgAction
    if (action === 'dispatch-turn') {
      const eng = PG_ENGINES.find((item) => item.id === pg.engineId) || PG_ENGINES[1]
      pg.turnLog = [
        ...pg.turnLog.slice(-2),
        {
          engineId: eng.id,
          model: pg.modelByEngine[eng.id],
          effort: pg.effortByEngine[eng.id],
          latencyMs: eng.latencyMs,
        },
      ]
      renderPlayground()
    } else if (action === 'toggle-collision') {
      pg.collisionActive = !pg.collisionActive
      pg.selectedLane = pg.collisionActive ? 'collision' : 'api-lane'
      renderPlayground()
    } else if (action === 'jump-collision-diff') {
      pg.selectedLane = 'collision'
      renderPlayground()
      $('#pgRadarDiffPeek')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    } else if (action === 'open-rewind-tab') {
      pg.tab = 'rewind'
      renderPlayground()
    } else if (action === 'rerun-verify') {
      pg.verifying = true
      renderPlayground()
      setTimeout(() => {
        pg.verifying = false
        renderPlayground()
      }, 320)
    } else if (action === 'reset-arena') {
      pg.adoptedLane = null
      pg.fixedFindings = { 'codex-crit': false, 'agy-warn': false }
      renderPlayground()
    } else if (action === 'close-composer') {
      pg.activeCommentLine = null
      pg.commentDraft = ''
      renderPlayground()
    } else if (action === 'submit-comment') {
      submitInlineComment()
    }
  })
}

/* ==================== GLOBAL CONTROLS ==================== */

function renderLanguage() {
  document.documentElement.lang = state.lang === 'en' ? 'en' : 'zh-CN'
  document.title = state.lang === 'en'
    ? 'dsh-fleet v0.7 — Run every local coding agent from one DSH window'
    : 'dsh-fleet v0.7 — 在一个窗口里驾驭所有本地 Coding Agent'

  for (const el of $$('[data-i18n]')) {
    const key = el.dataset.i18n
    if (key) el.textContent = t(key)
  }

  for (const el of $$('[data-i18n-aria-label]')) {
    const key = el.dataset.i18nAriaLabel
    if (key) el.setAttribute('aria-label', t(key))
  }
  for (const el of $$('[data-i18n-title]')) {
    const key = el.dataset.i18nTitle
    if (key) el.setAttribute('title', t(key))
  }

  const metaDescription = $('meta[data-i18n-content="meta.description"]')
  if (metaDescription) metaDescription.setAttribute('content', t('meta.description'))

  const langBtn = $('#langToggle')
  if (langBtn) langBtn.textContent = state.lang === 'en' ? 'EN / 中' : '中 / EN'

  const menuBtn = $('#menuToggle')
  if (menuBtn) menuBtn.setAttribute('aria-label', t(menuBtn.getAttribute('aria-expanded') === 'true' ? 'menu.close' : 'menu.open'))

  const pulseBtn = $('#pulseToggle')
  if (pulseBtn) pulseBtn.textContent = state.paused ? t('arch.resume') : t('arch.pause')

  renderHeroShot()
  renderCli()
  renderPricing()
  renderPlayground()
}

function applyTheme(next) {
  state.theme = next === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.theme = state.theme
  const meta = $('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', state.theme === 'light' ? '#fafafa' : '#0c0d10')
  const btn = $('#themeToggle')
  if (btn) {
    btn.setAttribute('aria-label', t(state.theme === 'light' ? 'theme.toDark' : 'theme.toLight'))
    btn.setAttribute('title', t('theme.title'))
  }
  try { localStorage.setItem('dsh-fleet-site-theme', state.theme) } catch {}
  renderHeroShot()
}

async function copyText(text, triggerBtn) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true })
      ta.style.cssText = 'position:fixed;opacity:0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    showToast(`${t('toast.copied')}: ${text}`)
    if (triggerBtn) {
      triggerBtn.classList.add('is-copied')
      setTimeout(() => triggerBtn.classList.remove('is-copied'), 1500)
    }
  } catch {
    showToast(t('toast.copyFail'))
  }
}

function init() {
  try {
    const savedTheme = localStorage.getItem('dsh-fleet-site-theme')
    if (savedTheme === 'light' || savedTheme === 'dark') state.theme = savedTheme
    const savedLang = localStorage.getItem('dsh-fleet-site-lang')
    if (savedLang === 'zh' || savedLang === 'en') state.lang = savedLang
  } catch {}

  applyTheme(state.theme)
  renderLanguage()
  bindPlaygroundEvents()

  $('#themeToggle')?.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark')
  })

  $('#langToggle')?.addEventListener('click', () => {
    state.lang = state.lang === 'zh' ? 'en' : 'zh'
    try { localStorage.setItem('dsh-fleet-site-lang', state.lang) } catch {}
    renderLanguage()
  })

  const menuBtn = $('#menuToggle')
  const mobileNav = $('#mobileNav')
  const closeMobileNav = ({ restore = false, targetSelector = '' } = {}) => {
    menuBtn?.setAttribute('aria-expanded', 'false')
    menuBtn?.setAttribute('aria-label', t('menu.open'))
    if (mobileNav) mobileNav.hidden = true
    if (restore) {
      menuBtn?.focus()
      return
    }
    const target = targetSelector ? document.querySelector(targetSelector) : null
    if (target) {
      target.tabIndex = -1
      requestAnimationFrame(() => target.focus({ preventScroll: true }))
    }
  }
  menuBtn?.addEventListener('click', () => {
    const expanded = menuBtn.getAttribute('aria-expanded') === 'true'
    if (expanded) {
      closeMobileNav({ restore: true })
      return
    }
    menuBtn.setAttribute('aria-expanded', 'true')
    menuBtn.setAttribute('aria-label', t('menu.close'))
    if (mobileNav) {
      mobileNav.hidden = false
      mobileNav.querySelector('a')?.focus()
    }
  })
  for (const anchor of $$('a[href^="#"]')) anchor.addEventListener('click', () => {
    if (mobileNav?.contains(anchor)) closeMobileNav({ targetSelector: anchor.getAttribute('href') || '' })
    else closeMobileNav()
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menuBtn?.getAttribute('aria-expanded') === 'true') {
      e.preventDefault()
      closeMobileNav({ restore: true })
      return
    }
    const tab = e.target.closest?.('[role="tab"]')
    if (!tab) return
    const tabs = [...(tab.parentElement?.querySelectorAll('[role="tab"]') || [])]
    const index = tabs.indexOf(tab)
    if (index < 0) return
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % tabs.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = tabs.length - 1
    if (next < 0) return
    e.preventDefault()
    tabs[next].focus()
    tabs[next].click()
  })

  for (const tab of $$('.surface-tab')) {
    tab.addEventListener('click', () => {
      state.surface = tab.dataset.surface || 'board'
      for (const b of $$('.surface-tab')) {
        const on = b === tab
        b.classList.toggle('is-active', on)
        b.setAttribute('aria-selected', String(on))
        b.tabIndex = on ? 0 : -1
      }
      renderHeroShot()
    })
  }

  const stage = $('#archStage')
  for (const seg of $$('.seg-btn')) {
    seg.addEventListener('click', () => {
      state.track = seg.dataset.track || 'all'
      if (stage) stage.dataset.trackFocus = state.track
      for (const b of $$('.seg-btn')) {
        const on = b === seg
        b.classList.toggle('is-active', on)
        b.setAttribute('aria-selected', String(on))
        b.tabIndex = on ? 0 : -1
      }
    })
  }

  $('#pulseToggle')?.addEventListener('click', (e) => {
    state.paused = !state.paused
    const btn = e.currentTarget
    btn.setAttribute('aria-pressed', String(state.paused))
    btn.textContent = state.paused ? t('arch.resume') : t('arch.pause')
    if (stage) stage.dataset.paused = String(state.paused)
    for (const svg of $$('.arch-wires svg')) {
      try {
        if (state.paused) svg.pauseAnimations?.()
        else svg.unpauseAnimations?.()
      } catch {}
    }
  })

  for (const tab of $$('.term-tab')) {
    tab.addEventListener('click', () => {
      state.cli = tab.dataset.cli || 'install'
      for (const b of $$('.term-tab')) {
        const on = b === tab
        b.classList.toggle('is-active', on)
        b.setAttribute('aria-selected', String(on))
        b.tabIndex = on ? 0 : -1
      }
      renderCli()
    })
  }

  for (const btn of $$('.bill-btn')) {
    btn.addEventListener('click', () => {
      state.billing = btn.dataset.bill || 'monthly'
      for (const b of $$('.bill-btn')) {
        const active = b === btn
        b.classList.toggle('is-active', active)
        b.setAttribute('aria-pressed', String(active))
      }
      renderPricing()
    })
  }

  for (const btn of $$('[data-copy]')) {
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.copy
      if (cmd) void copyText(cmd, btn)
    })
  }
}

init()
