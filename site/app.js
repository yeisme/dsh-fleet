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
    altZh: 'dsh-fleet 顶部 0ms 本地 ACP 引擎快速切换气泡',
    altEn: 'dsh-fleet header quick popover for 0ms local ACP engine switching',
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
<span class="t-dim">[backup]</span>  ~/.dsh/profiles/web/package.json.bak-20261208-000512
<span class="t-ok">[write]</span>   registered <span class="t-accent">"dsh-fleet"</span> in ~/.dsh/profiles/web/package.json
<span class="t-ok">[verify]</span>  GET /plugin/fleet/health <span class="t-ok">200 OK</span> <span class="t-dim">{"version":"0.6.0","activeViewports":0}</span>

<span class="t-dim"># 仅查看变更计划不写文件：</span>
<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install --dry-run</span>`,
    en: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install</span>
<span class="t-dim">[backup]</span>  ~/.dsh/profiles/web/package.json.bak-20261208-000512
<span class="t-ok">[write]</span>   registered <span class="t-accent">"dsh-fleet"</span> in ~/.dsh/profiles/web/package.json
<span class="t-ok">[verify]</span>  GET /plugin/fleet/health <span class="t-ok">200 OK</span> <span class="t-dim">{"version":"0.6.0","activeViewports":0}</span>

<span class="t-dim"># Preview registration plan without writing files:</span>
<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet install --dry-run</span>`,
  },
  doctor: {
    cmd: 'npx dsh-fleet doctor',
    zh: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet doctor</span>
<span class="t-accent">dsh-fleet doctor v0.6.0</span> <span class="t-dim">(只读检测 · shell:false)</span>

  <span class="t-ok">PASS</span>  node          Node v24.x runtime verified
  <span class="t-ok">PASS</span>  dsh-home      ~/.dsh profile registered
  <span class="t-ok">PASS</span>  bundle        client.js fresh (123 KiB / 256 KiB cap)
  <span class="t-ok">PASS</span>  herdr-daemon  ~/.config/herdr/herdr.sock reachable
  <span class="t-ok">PASS</span>  herdr-hooks   6/6 integrations current
  <span class="t-ok">PASS</span>  acp-engines   4/4 engines installed (AGY, Claude, Codex, OpenCode)
  <span class="t-ok">PASS</span>  git-gh        git 2.49 + gh authenticated
  <span class="t-warn">WARN</span>  license       Community tier <span class="t-dim">(fix: npx dsh-fleet license activate DSHF1...)</span>

<span class="t-dim">Summary: 7 pass · 1 warn · 0 fail   (--json 输出完整结构化契约)</span>`,
    en: `<span class="t-dim">$</span> <span class="t-cmd">npx dsh-fleet doctor</span>
<span class="t-accent">dsh-fleet doctor v0.6.0</span> <span class="t-dim">(read-only checks · shell:false)</span>

  <span class="t-ok">PASS</span>  node          Node v24.x runtime verified
  <span class="t-ok">PASS</span>  dsh-home      ~/.dsh profile registered
  <span class="t-ok">PASS</span>  bundle        client.js fresh (123 KiB / 256 KiB cap)
  <span class="t-ok">PASS</span>  herdr-daemon  ~/.config/herdr/herdr.sock reachable
  <span class="t-ok">PASS</span>  herdr-hooks   6/6 integrations current
  <span class="t-ok">PASS</span>  acp-engines   4/4 engines installed (AGY, Claude, Codex, OpenCode)
  <span class="t-ok">PASS</span>  git-gh        git 2.49 + gh authenticated
  <span class="t-warn">WARN</span>  license       Community tier <span class="t-dim">(fix: npx dsh-fleet license activate DSHF1...)</span>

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

const I18N = {
  zh: {
    skip: '跳至正文',
    'nav.capabilities': '能力',
    'nav.benchmarks': '性能基准',
    'nav.cli': 'CLI 安装',
    'nav.pricing': '定价',
    'nav.install': '立即安装',
    'hero.eyebrow': 'DSH 原生插件 · 4.9 ms 热切引擎 · MIT 核心',
    'hero.title': '在一个窗口里，同时驾驭所有本地 Coding Agent',
    'hero.sub': '为 DeepSeek Shell Host 打造：在 AGY、Claude Code、Codex 与 OpenCode 间毫秒切换，用 2–6 路隔离 Git Worktree 并行推进并通过双栏 Diff 一键建 PR。',
    'hero.copy': '复制',
    'hero.docs': '查看文档',
    'hero.tab.board': '并行编排 & Diff',
    'hero.tab.engine': '0ms 引擎热切',
    'hero.tab.launcher': '多路 Worktree 启动',
    'hero.tab.telemetry': '实时诊断与自检',
    'arch.kicker': '双轨隔离架构',
    'arch.title': '一条多路复用 SSE，连通本地热进程池与外部工作树',
    'arch.lead': 'Track 1 负责 DSH 原生会话的 ACP 适配与热池复用，Track 2 监听 Herdr 推送与增量转录，两轨在服务端严格解耦且绝不污染 DSH 数据库。',
    'arch.filter.all': '全部通路',
    'arch.filter.acp': 'Track 1 · ACP 热池',
    'arch.filter.herdr': 'Track 2 · Herdr 零写入',
    'arch.pause': '暂停脉冲',
    'arch.resume': '恢复脉冲',
    'arch.node.client': 'DSH 8 槽位客户端',
    'arch.node.c1': '顶部引擎快切气泡 · 0 DOM 静默',
    'arch.node.c2': '⌘K 统一面板 · 体检与商业授权',
    'arch.node.c3': '双栏 Diff 抽屉 · 4s 确认防误推',
    'arch.node.h1': '宿主鉴权守卫（未授权 403）',
    'arch.node.h2': '视口租约隔离（关闭即归 0）',
    'arch.node.h3': 'acp:* · herdr:state · herdr:runs',
    'arch.node.acpSub': '10 分钟空闲回收 · 磁盘目录缓存 · 1.51 ms 百条历史索引',
    'arch.node.herdrSub': 'Unix Socket 实时事件流 · 30 ms 抖动合并 · 严禁触碰 DSH 会话库',
    'ch2.kicker': '工作台与代码审查',
    'ch2.title': '双栏行号 Diff，直接完成提交与建 PR',
    'ch2.lead': '无需在终端、浏览器和 IDE 之间来回切换。在外部 Agent 工作台右侧直接检视每路 Worktree 的真实变更，确认后一键推送分支并生成 Pull Request。',
    'ch2.s1.t': '双栏 Diff 与单文件回退',
    'ch2.s1.d': '旧/新行号对齐渲染，二次点击安全还原任意改动文件，严格限制在仓库根目录内。',
    'ch2.s2.t': 'PR 实时状态胶囊',
    'ch2.s2.d': '自动识别 OPEN / DRAFT / MERGED 状态并附带直达链接，30 秒缓存避免重复调用 gh。',
    'ch2.s3.t': '零 Shell 注入护栏',
    'ch2.s3.d': '全部 Git、SSH 与 Herdr 子进程使用参数数组与 shell: false 执行，推送与清理均需二次确认。',
    'ch3.kicker': '居中会话流与便携交接',
    'ch3.title': '增量字节追踪外部对话，12 KiB 跨引擎分叉',
    'ch3.lead': '外部终端里的 AGY、Claude Code、Codex 与 Pi 会话以原生排版居中呈现，工具调用与思考过程清晰折叠，随时导出摘要或分叉到另一引擎继续推进。',
    'ch3.s1.t': '增量字节偏移读取',
    'ch3.s1.d': '基于 fs.watch 仅读取追加字节，realpathSync 锁定本地转录路径，绝不猜测 cwd。',
    'ch3.s2.t': '便携交接包与分叉',
    'ch3.s2.d': '导出 12 KiB 精简上下文、Markdown 或 dsh-fleet-chat.v1 JSON，一键派发本机 AGY。',
    'ch3.s3.t': '细粒度写入策略',
    'ch3.s3.d': '随时切换 read-only、dsh-only 与 all 三档策略，只读模式下自动拦截全部写接口。',
    'bench.kicker': '实测数据',
    'bench.title': '不靠口号，用可复现的毫秒级开销说话',
    'bench.note': '基于 dsh-fleet 自动化回归套件与真实 3082 沙箱环境实测。',
    'bench.m1.l': '引擎热切',
    'bench.m1.d': '缓存模型目录与常驻 ACP 进程池支撑即时切换。',
    'bench.m2.l': '百条历史检索',
    'bench.m2.d': '基于 mtime 增量内存索引，冷启动仅 3.79 ms。',
    'bench.m3.l': '条多路复用 SSE',
    'bench.m3.d': '每标签页单一连接承载快照、编排与视口推送。',
    'bench.m4.l': 'DSH 数据库侵入',
    'bench.m4.d': 'Herdr 轨道静态隔离测试锁死，绝不写入宿主存储。',
    'bench.m5.l': '前端零重依赖',
    'bench.m5.d': '复用宿主 React 种子，零 backdrop-filter 与原生 select。',
    'cli.kicker': '命令行与环境自检',
    'cli.title': '一条命令注册到 DSH，八项只读体检即时排障',
    'cli.note': '支持 --dry-run 预演、自动时间戳备份与离线 Ed25519 授权验证。',
    'cli.copy': '复制命令',
    'pricing.kicker': '商业授权',
    'pricing.title': 'MIT 本地核心永久免费，按团队需要启用离线商业授权',
    'pricing.lead': '采用纯本地 Ed25519 签名令牌（DSHF1），无需联网上报。密钥缺失或过期自动平滑回退至 Community，绝不锁死正在进行的研发工作。',
    'pricing.monthly': '按月',
    'pricing.yearly': '按年 · 省 35%',
    'pricing.forever': '/ 永久',
    'pricing.perMonth': '/ 月',
    'pricing.perYear': '/ 年',
    'pricing.perSeat': '/ 席位 / 月',
    'pricing.popular': '最受欢迎',
    'pricing.proAltMonthly': '年付 $149 / 年，离线签名令牌即时激活',
    'pricing.proAltYearly': '折合 $12.4 / 月（月付 $19 / 月），离线即时激活',
    'pricing.c.sub': '个人开发者本地多 Agent 编排与日常交付的完整能力。',
    'pricing.c.f1': '本地 ACP 4.9 ms 引擎热切（AGY / Claude / Codex / OpenCode）',
    'pricing.c.f2': '2–6 路 Git Worktree 并行任务板与双栏 Diff 建 PR',
    'pricing.c.f3': 'Herdr 实时推送工作台、12 KiB 交接导出与 8 项体检',
    'pricing.c.f4': 'MIT 协议核心代码，零遥测零联网依赖',
    'pricing.c.cta': '复制安装命令',
    'pricing.p.sub': '面向高频跨机协作与重度并行研发工程师。',
    'pricing.p.f1': '包含 Community 全部本地编排与工作台能力',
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
    'pricing.foot': '软授权策略：授权密钥保存在本地 dataDir（权限 0600），支持环境变量覆盖。采购与批量席位请联系',
    'footer.desc': 'DeepSeek Shell Host 多 Agent 控制面插件：原生 ACP 对话、并行 Worktree 编排与一键建 PR。',
    'footer.credit': '界面图像均直接截取自 DeepSeek Shell Host 实时运行的 dsh-fleet 实例。',
    'toast.copied': '已复制到剪贴板',
    'toast.copyFail': '复制失败，请手动选中复制',
  },
  en: {
    skip: 'Skip to content',
    'nav.capabilities': 'Capabilities',
    'nav.benchmarks': 'Benchmarks',
    'nav.cli': 'CLI',
    'nav.pricing': 'Pricing',
    'nav.install': 'Install Plugin',
    'hero.eyebrow': 'Native DSH Plugin · 4.9 ms Engine Swap · MIT Core',
    'hero.title': 'Run every local coding agent from one DSH window',
    'hero.sub': 'Built for DeepSeek Shell Host: switch across AGY, Claude Code, Codex, and OpenCode in milliseconds, run 2–6 isolated Git Worktree lanes, and ship from dual-gutter Diff to PR.',
    'hero.copy': 'Copy',
    'hero.docs': 'Read Docs',
    'hero.tab.board': 'Parallel Board & Diff',
    'hero.tab.engine': '0ms Engine Swap',
    'hero.tab.launcher': 'Worktree Launcher',
    'hero.tab.telemetry': 'Live Diagnostics',
    'arch.kicker': 'Dual-Track Architecture',
    'arch.title': 'One multiplexed SSE stream for warm ACP pools and Herdr worktrees',
    'arch.lead': 'Track 1 handles native DSH ACP sessions with a warm stdio pool; Track 2 tails external Herdr agents via Unix socket push without ever writing to DSH storage.',
    'arch.filter.all': 'All Paths',
    'arch.filter.acp': 'Track 1 · ACP Pool',
    'arch.filter.herdr': 'Track 2 · Herdr Zero-Write',
    'arch.pause': 'Pause pulses',
    'arch.resume': 'Resume pulses',
    'arch.node.client': '8-Slot DSH Client',
    'arch.node.c1': 'Header engine popover · 0 DOM on native',
    'arch.node.c2': 'Cmd+K palette · Doctor & offline License',
    'arch.node.c3': 'Dual-gutter Diff · 4s armed Push & PR',
    'arch.node.h1': 'Host auth guard (HTTP 403)',
    'arch.node.h2': 'Viewport watch leases (0 on tab close)',
    'arch.node.h3': 'acp:* · herdr:state · herdr:runs',
    'arch.node.acpSub': '10m idle TTL · disk catalog cache · 1.51 ms hot history search',
    'arch.node.herdrSub': 'Unix socket push · 30 ms burst coalescing · strict zero-write to DSH DB',
    'ch2.kicker': 'Workbench & Review',
    'ch2.title': 'Dual-gutter Diff straight to Commit and PR',
    'ch2.lead': 'Stay in one workspace from code generation to merge. Inspect each worktree diff with aligned old/new line numbers, revert single files safely, and open Pull Requests in one flow.',
    'ch2.s1.t': 'Dual-gutter Diff and two-click revert',
    'ch2.s1.d': 'Aligned old/new gutters with path-confined file revert verified inside the repository root.',
    'ch2.s2.t': 'Live PR status badges',
    'ch2.s2.d': 'Tracks OPEN, DRAFT, and MERGED states with direct links and a 30s cache over gh.',
    'ch2.s3.t': 'Zero shell interpolation',
    'ch2.s3.d': 'Every Git, SSH, and Herdr process runs with shell: false argument arrays and two-click guards.',
    'ch3.kicker': 'Thread Stream & Handoff',
    'ch3.title': 'Byte-offset transcript tailing and 12 KiB cross-engine fork',
    'ch3.lead': 'Read external AGY, Claude Code, Codex, and Pi transcripts in clean native typography with folded tool calls, then export a 12 KiB handoff pack or fork to another engine.',
    'ch3.s1.t': 'Incremental fs.watch tailing',
    'ch3.s1.d': 'Reads only appended bytes using realpathSync-confined transcript paths with zero polling.',
    'ch3.s2.t': 'Portable handoff and fork',
    'ch3.s2.d': 'Export 12 KiB summaries, Markdown, or dsh-fleet-chat.v1 JSON and dispatch to local AGY.',
    'ch3.s3.t': 'Configurable write policies',
    'ch3.s3.d': 'Switch between read-only, dsh-only, and all policies; read-only blocks all mutations with HTTP 403.',
    'bench.kicker': 'Measured Benchmarks',
    'bench.title': 'Verified millisecond budgets, not marketing claims',
    'bench.note': 'Measured across the automated test suite and live 3082 DSH sandbox.',
    'bench.m1.l': 'Engine swap',
    'bench.m1.d': 'Cached model catalogs and warm AcpProcessPool switch in place.',
    'bench.m2.l': '100-thread search',
    'bench.m2.d': 'Incremental mtime memory index (3.79 ms cold start).',
    'bench.m3.l': 'Multiplexed SSE',
    'bench.m3.d': 'One connection per tab carries snapshots, runs, and watched frames.',
    'bench.m4.l': 'DSH DB writes',
    'bench.m4.d': 'Static and runtime tests enforce zero DSH storage writes from Herdr.',
    'bench.m5.l': 'Client footprint',
    'bench.m5.d': 'Uses host React seeds with zero backdrop-filter and zero native select.',
    'cli.kicker': 'CLI & Diagnostics',
    'cli.title': 'Register in one command, diagnose 8 checks offline',
    'cli.note': 'Supports --dry-run diffs, timestamped backups, and offline Ed25519 license verification.',
    'cli.copy': 'Copy command',
    'pricing.kicker': 'Commercial Licensing',
    'pricing.title': 'MIT local core is free forever; add offline licenses when your team scales',
    'pricing.lead': 'Verified completely offline with embedded Ed25519 public keys (DSHF1). Missing or expired keys fall back cleanly to Community without blocking local work.',
    'pricing.monthly': 'Monthly',
    'pricing.yearly': 'Annual · Save 35%',
    'pricing.forever': '/ forever',
    'pricing.perMonth': '/ mo',
    'pricing.perYear': '/ yr',
    'pricing.perSeat': '/ seat / mo',
    'pricing.popular': 'Popular',
    'pricing.proAltMonthly': 'Or $149 / year · instant offline Ed25519 activation',
    'pricing.proAltYearly': 'Equivalent to $12.4 / mo ($19 monthly) · offline activation',
    'pricing.c.sub': 'Full local multi-agent orchestration and Diff-to-PR workflow for individuals.',
    'pricing.c.f1': '4.9 ms local ACP switching (AGY, Claude, Codex, OpenCode)',
    'pricing.c.f2': '2–6 lane Git Worktree Mission Board and dual-gutter Diff to PR',
    'pricing.c.f3': 'Herdr push workbench, 12 KiB handoff, and 8-check Doctor',
    'pricing.c.f4': 'MIT core plugin with zero telemetry or phone-home checks',
    'pricing.c.cta': 'Copy install command',
    'pricing.p.sub': 'Built for engineers coordinating local and remote SSH agent fleets.',
    'pricing.p.f1': 'Everything in Community local workflows',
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
    'pricing.foot': 'Non-blocking commercial policy: license persists locally (mode 0600) with env override. Procurement contact:',
    'footer.desc': 'Multi-agent control plane plugin for DeepSeek Shell Host: native ACP, parallel Git Worktree runs, and one-click PR.',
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

const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => [...document.querySelectorAll(sel)]

function t(key) {
  return I18N[state.lang]?.[key] ?? I18N.zh[key] ?? key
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

function renderLanguage() {
  document.documentElement.lang = state.lang === 'en' ? 'en' : 'zh-CN'
  document.title = state.lang === 'en'
    ? 'dsh-fleet — Run every local coding agent from one DSH window'
    : 'dsh-fleet — 在一个窗口里驾驭所有本地 Coding Agent'

  for (const el of $$('[data-i18n]')) {
    const key = el.dataset.i18n
    if (key) el.textContent = t(key)
  }

  const langBtn = $('#langToggle')
  if (langBtn) langBtn.textContent = state.lang === 'en' ? 'EN / 中' : '中 / EN'

  const pulseBtn = $('#pulseToggle')
  if (pulseBtn) pulseBtn.textContent = state.paused ? t('arch.resume') : t('arch.pause')

  renderHeroShot()
  renderCli()
  renderPricing()
}

function applyTheme(next) {
  state.theme = next === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.theme = state.theme
  const meta = $('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', state.theme === 'light' ? '#fafafa' : '#0c0d10')
  const btn = $('#themeToggle')
  if (btn) {
    btn.setAttribute('aria-label', state.theme === 'light' ? 'Switch to Obsidian Dark theme' : 'Switch to Light theme')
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
  menuBtn?.addEventListener('click', () => {
    const expanded = menuBtn.getAttribute('aria-expanded') === 'true'
    menuBtn.setAttribute('aria-expanded', String(!expanded))
    if (mobileNav) mobileNav.hidden = expanded
  })
  mobileNav?.addEventListener('click', (e) => {
    if (e.target.closest('a')) {
      menuBtn?.setAttribute('aria-expanded', 'false')
      mobileNav.hidden = true
    }
  })

  for (const tab of $$('.surface-tab')) {
    tab.addEventListener('click', () => {
      state.surface = tab.dataset.surface || 'board'
      for (const b of $$('.surface-tab')) {
        const on = b === tab
        b.classList.toggle('is-active', on)
        b.setAttribute('aria-selected', String(on))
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
      }
      renderCli()
    })
  }

  for (const btn of $$('.bill-btn')) {
    btn.addEventListener('click', () => {
      state.billing = btn.dataset.bill || 'monthly'
      for (const b of $$('.bill-btn')) b.classList.toggle('is-active', b === btn)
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
