/** Compact EN/ZH bilingual dictionary + locale detection for dsh-fleet v0.7.1. */
export const LOCALE_KEY = 'dsh_fleet_locale'
export const normalizeLocale = (v) => (String(v || '').trim().toLowerCase().startsWith('zh') ? 'zh' : 'en')

export function detectLocale() {
  try {
    const r = String(globalThis.localStorage?.getItem?.(LOCALE_KEY) || '').trim().toLowerCase()
    if (r === 'zh' || r.startsWith('zh-')) return 'zh'
    if (r === 'en' || r.startsWith('en-')) return 'en'
  } catch {}
  return normalizeLocale(globalThis.document?.documentElement?.lang || globalThis.navigator?.language || '')
}

export function saveLocale(lang) {
  const next = normalizeLocale(lang)
  try { globalThis.localStorage?.setItem?.(LOCALE_KEY, next) } catch {}
  return next
}

const RAW = `vw|查看|View;op|打开|Open;no|取消|Cancel;ok|确认|Confirm;okX|确认{x}？|Confirm {x}?;okD|完成：{x}|Done: {x}
cl|关闭|Close;rf|刷新|Refresh;st|设置|Settings;cp|复制|Copy;cpd|已复制|Copied;cpX|已复制 {x}|Copied {x};cpE|剪贴板失败|Clipboard failed
dl|删除|Delete;cr|清空|Clear;ad|添加|Add;sn|发送|Send;snX|已发送 {x}|Sent {x};bs|处理中…|Working…;ld|加载中…|Loading…
rE|渲染异常|Render error;cd|代码|Code;wp|换行|Wrap;uw|不换行|Unwrap;fn|脚注|Footnotes;ro|只读|Read-only;fl|{n} 文件|{n} files
jg|审查|Judge;rw|回溯|Rewind;tm|终端|Term;fc|聚焦 Herdr|Focus Herdr;at|复制 attach|Copy attach;wm|热池|Warm;rd|就绪|Ready
ni|未安装|Not installed;ar|归档|Archived;rn|运行中|Running;dn|已完成|Done;er|异常|Error;ps|通过|Pass;fa|失败|Fail;wn|警告|Warn
al|全部|All;lc|本机|Local;nr|新建编排|New Run;pl|命令面板|Palette;rm|改名|Rename;im|导入|Import;hn|交接|Handoff
swX|已切至 {x}|Switched to {x};nt|DSH 原生|DSH Native;of|离线|Offline;nd|待确认|Needs you;nm|无匹配项|No matches
sr|搜索…|Search…;nm2|名称|Name;ti|标题|Title;pr|任务指令（可选）|Prompt (optional);act|操作|Actions;usr|用户|User;clflt|清除筛选|Clear filters
emd|模式：{x}|Mode: {x};erb|只读 · 按 {k} 分叉|Read-only · {k} to Fork;een|运行引擎|Engine
emh|执行模式|Mode;esw|切换引擎|Switch Engine;ers|重置线程|Reset thread;euk|交接状态未知，暂停重发|Handoff unknown, paused
ece|{x} 异常|{x} error;edv|确认送达|Delivered;ern|下次重发|Retry next;ert|重试|Retry
wrc|重连|Reconnect;wdw|默认工作区|Workspace;wsl|状态已变，请重试|Changed, retry;wlo|已连接|Connected;wln|未找到 Herdr|Herdr offline
wtt|会话|Threads;wtr|编排|Runs;wna|暂无 Agent|No agents;wah|点 + 创建|Click +;woh|查看引导或 SSH|Guide or SSH
wcp|关闭窗格|Close pane;wrn|{n} 编排|{n} runs;wmr|更多|More;wcc|中断 (Ctrl+C)|Ctrl+C
wrs|思考|Reasoning;wtl|{n} 工具|{n} tools;wtu|仅可见屏 · 聚焦 Herdr|Visible · Focus Herdr;wap|待确认|Approval
r1c|前后端|Full-Stack;r1d|API + 前端|API + UI
r2c|开发+验证|Impl + QA;r2d|开发 + 审计|Build + QA
r3c|三路并发|3-Way;r3d|核心 / UI / QA|Core / UI / QA
ren|含空字节|NUL byte;req|引号未闭|Bad quote;rem|参数超 24|Args > 24
rvt|超时|Timeout;rja|通过|Approved;rjc|待改|Changes;rjr|高危|High risk
rld|淘汰|Discarded;rla|待批|Approval;rls|启动中|Starting;rle|结束|Ended;rli|空闲|Idle
rnr|暂无编排|No runs;reh|选模板或点 +|Pick template or +;rut|未命名|Untitled
rcn|冲突 {n}|{n} collisions;rpn|待批 {n}|{n} pending;rrn|运行 {n}|{n} running;rot|并行编排与 Arena|Runs & Arena
ros|Worktree 隔离 · 冲突雷达 · Arena|Worktrees · Collision Radar · Arena
rop|编排 2–6 路 Agent，冲突雷达预警，Arena 记分卡与独立审查。|Run 2–6 agents with collision radar, Arena & Judge.
rcp|自定义编排|Custom Run;rna|新建 Arena|New Arena;rbo|已广播 {n} 路|Sent to {n} lanes;rbn|无在线泳道|No online lanes
rvq|请输入验证命令|Enter verify cmd;rvd|验证 {p}/{n} 通过|Verify {p}/{n} pass;rwo|胜者：{x}|Winner: {x};rcf|清理失败：{x}|Clean failed: {x}
rvb|验证|Verify;rib|中断|Stop all;rcb|清理|Clean;rvp|验证命令 (bun test)|Verify cmd (bun test)
rct|清理全部窗格|Close all panes;rwt|删除关联 Worktree|Remove Worktrees;rsd|完成 {d}/{n}|Done {d}/{n};rst|任务：|Task:
rbp|向全部泳道广播…|Broadcast to lanes…;rbb|广播|Broadcast;rhk|未信任钩子 ({h}) 已跳过|Untrusted hook ({h}) skipped
rcl|冲突雷达 · {n} 文件|Collision Radar · {n} files;rcc|收起|Less;rhi|高危|High;rsc|Arena 记分卡|Arena Scorecard
rve|改验证|Edit verify;rvc|配验证|Setup verify;rtl|泳道|Lane;rtd|改动|Diff;rwn|胜者|Winner;rur|未审查|Unreviewed;rab|采纳|Adopt;rwp|等待窗格|Awaiting pane
iwt|等待终端输出…|Waiting…;isc|严重问题|Critical;icc|严重|Crit;icn|建议|Nit
icm|手动|Manual;icp|发消息前|Pre-prompt;icr|回溯备份|Pre-rewind;ich|按以下 Diff 批注修复：|Fix Diff comments:
ijh|修复审查({x})问题：|Fix Judge ({x}) findings:;ico|已提交 {n} 文件{s}|Committed {n} files{s};ipr|打开 PR|Open PR;ipk|PR #{n}|PR #{n}
ijd|审查：{x}|Judge: {x};ick|检查点 #{x}|Checkpoint #{x};iro|已回溯 #{x}|Rewound #{x};iph|批注 {f}:{l}…|Note {f}:{l}…;isg|暂存|Stage
ide|Diff 失败|Diff error;isd| · 暂存| · Staged;ict|工作区干净|Clean tree;icl|暂无变更|No changes;inn|{n} 批注|{n} notes
irt|还原|Revert;inp|无差异|No diff;iac|添加批注|Add note;ims|暂存 {n} 批注|{n} staged;icp2|提交信息…|Commit msg…;icb|提交|Commit
ipa|提交并建 PR|Commit & PR;ipb|建 PR|Create PR;igr|只读禁用 Git 写入|Git writes disabled;ijt|跨模型只读审查|Read-Only Judge
ijr|发起审查|Run Judge;ija|自动|Auto;ije|暂无审查|No reviews;ijs|点击发起独立审查|Click Run Judge;itr|截断|Truncated;iun|非结构化|Unstructured
ifa|全修|Fix all;inc|无风险|No issues;ins|审查通过|Review passed;ifx|修复|Fix
ist|SSH 不支持|No SSH;iss|仅支持本机仓库|Local repos only;ikp|备注（可选）…|Label (opt)…;ikv|保存快照|Snapshot
ike|暂无检查点|No checkpoints;iks|发消息前自动捕获|Auto-captured before prompts
ptj|跳转|Jump;ptn|新建|New;ppr|禁止写入|Writes disabled;ppd|仅 DSH|DSH only;pp2|仅 DSH 交互|DSH UI only
ppa|全部放行|Allow all;pp3|界面与扩展|UI & extensions;pga|外部 Agent|Agents;plc|{d}/{n} 泳道|{d}/{n} lanes
pst|切到 {x}|Switch to {x};pvn|新建 Agent / Worktree|New Agent / Worktree;pvs|设置与体检|Settings & Doctor
pjf|↑↓ 选 · ↵ 行 · Esc 关|↑↓ Move · ↵ Run · Esc Close;pjc|{n} 项|{n} items;pfb|文件超 2 MB|File > 2 MB
pcw|当前工作区|Workspace;piu|上传|Upload;prs|可续聊|Resumable;ppp|选择预览|Select to preview;ptn2|{n} 轮|{n} turns
pnd|无目录|No dir;pnp|无预览|No preview;pdp|{n} 条 · 拖入文件|{n} · Drop file;pb2|导入续聊|Continue
pns|未选中对话|No chat;pn2|请先打开对话|Open a chat;pex|便携导出|Export;pdm|保存 .md|Save .md;pdj|保存 JSON|Save JSON
pfk|分叉到引擎|Fork to Engine;pag|发往 AGY|Send to AGY;pan|发送并运行|Send & run;pao|仅建会话|Create only
pm1|单 Agent|Single;pm2|多路 / Arena|Parallel / Arena;ppe|预设|Presets;phc|主机与引擎|Host & Engine
pwc|工作区 / Worktree|Workspace / Worktree;pw0|普通|Plain;pw1|Worktree|Worktree;prp|Git 仓库路径|Git repo path
pdr|目录（可选）|Dir (opt);pbp|新分支名|Branch;pbs|基准 (HEAD)|Base (HEAD);pnc|名称与任务|Name & Prompt
psf|Herdr · 零写入 DSH|Herdr · Zero DSH writes;psg|创建|Create;pmc|模式与隔离|Mode & Isolation;prm|Parallel 并行|Parallel
pwa|Arena 强制 Worktree|Worktrees required;pwi|Worktree 隔离|Worktrees;pak|共同任务…|Shared prompt…;ppi|独立端口|Ports
pvo|验证命令（可选）|Verify cmd (opt);pla|Arena ({n}/6)|Arena ({n}/6);plp|泳道 ({n}/6)|Lanes ({n}/6);pal|加泳道|Add lane
plh|泳道 {n}|Lane {n};paf|Arena · 记分卡 + 胜者|Arena · Scorecard + Winner;ppf|并行 · Worktree|Parallel · Worktrees
plg|启动 ({n})|Launch ({n});pam|Arena 需 >= 2 路|Need >= 2 lanes;plgC|界面语言|Language;plgH|实时切换中英文|Live EN/ZH switch
pfl|已释放 {n}|Flushed {n};ptc|运行态|Telemetry;php|Herdr 推送|Herdr Push;phS|{e} 事件 · {w} 监听 · {l} 视口|{e} ev · {w} watch · {l} views
ppc|ACP 热池|ACP Pool;pfs|释放|Flush;pbn|{n} 绑定|{n} binds;phc2|历史索引|History;pha|索引于 {x}|At {x};phi|增量|Incremental
pdc|环境体检|Doctor;pdr2|重检|Re-run;plic|商业授权|License;ple|过期|Expired;pli|无效|Invalid;plv|环境|Env
po|组织 |Org ;pls|席位 |Seats ;pt|到期 |Exp ;pm|邮箱 |Email ;pk|密钥 |Key ;pfr|免费版 · 输入密钥升级 Pro/Team|Free · Enter key for Pro/Team
plh2|密钥 DSHF1...|Key DSHF1...;pac|激活|Activate;ppb|ACP 探测|ACP Probe;pch2|缓存|Cached;pp|探测|Probe;ppl|写入策略|Write Policy
pic2|Herdr 集成 ({n})|Integrations ({n});pis|已装|Installed;pup|更新|Update;pib|安装|Install;psc|SSH 宿主机|SSH Hosts
pon|启用|On;pob|停用|Off;pfh|主机|Host;pca|自定义 ACP|Custom ACP;pfc|命令|Cmd;pfa|参数|Args
rcbt|战报|Receipt;rctp|脱敏战报卡片|Redacted receipt;rctt|运行战报|Run Receipt;rcd|并行编排|Fleet Run
rcc0|0 冲突|0 collisions;rckl|泳道|LANES;rckt|耗时|ELAPSED;rcls|{n} 泳道|{n} lanes;rcvs|{p} 通过 · {f} 失败|{p} pass · {f} fail
rcvn|未运行|Not run;rceg|引擎与泳道|ENGINES & LANES;rcrd|已脱敏 · 无路径/提示词/代码|Redacted · No paths, prompts, or code
rcpn|下载 PNG|Download PNG;rccs|复制 SVG|Copy SVG;rcds|下载 SVG|Download SVG;rcpe|PNG 失败|PNG failed
rtr|运行时|Runtime;rtbg|转为 Herdr 后台执行|Hand off to Herdr Background;rtbgd|已派发至后台：{x}|Dispatched to Herdr: {x};rthn|交接与导出…|Handoff & export…;rtfk|分叉到引擎…|Fork to engine…;htg|切换 Herdr|Toggle Herdr;hnp|{n} 待确认|{n} pending
hcur|当前|Current;hcon|控制台|Console;hspw|新建任务|New Task;htsk|任务指令…|Task prompt…;hrun|启动|Launch;halw|允许|Allow;hdny|拒绝|Deny
hnav|工作区视图|Workspace views
hflt|状态筛选|Status filter
hdig|发送摘要至对话|Send Digest to Chat;hdigc|已复制摘要|Digest copied;htko|在 DSH 中接管|Take Over in DSH Chat;hint|中断|Interrupt;hndg|微调 (Enter)…|Nudge (Enter)…
hlive|实时|Live;htrn|对话|Turns;hlst|复制末条|Copy last;caid|{n} 空闲|{n} idle;ctot|{n} Agent|{n} agents;cpk|查看|Peek;csho|快捷键|Shortcuts
cscj|上下导航|Navigate;cscd|打开 Diff|Open Diff;csca|下个待确认|Next approval;csct|切换标签|Switch tab
paud|提示音|Audio Cues;paudh|待确认或完成时播报轻量音效（默认静音）|WebAudio cue on approval/done (muted by default)
syIn|输入就绪|Input ready;syLock|输入已锁定|Input locked;syBusy|发送中…|Sending…
sySync|同步中…|Syncing…;syLive|已同步|Synced;syWait|等待同步|Awaiting sync;syErr|同步失败|Sync failed
syLockT|只读策略：Herdr 窗格动作已锁定|Read-only policy: Herdr pane actions locked
syHint|Enter 发送 · Shift+Enter 换行|Enter to send · Shift+Enter for newline
syRev|版本 {n}|rev {n};syInTip|输入状态|Input status;syLockTip|锁定状态|Lock state;sySyncTip|同步状态|Sync state;plu|授权状态未知|License status unavailable
syPanes|窗格动作|Pane actions;syAcp|ACP 会话|ACP session
sunknown|会话状态未知，先同步|Session state is unknown, sync before retrying
sfailed|消息未送达|Message was not delivered
squeued|会话忙，消息等待重试|Session is busy, message is waiting to retry
slocked|会话暂时被占用|Session is temporarily locked
sreconcile|同步|Sync
sretry|重试|Retry`

const zh = {}, en = {}
for (const row of RAW.split(/\n|;/)) {
  if (!row) continue
  const [k, z, e] = row.split('|')
  zh[k] = z; en[k] = e || z
}
export const MESSAGES = Object.freeze({ zh: Object.freeze(zh), en: Object.freeze(en) })

export function t(locale, key, vars) {
  const lang = normalizeLocale(locale), raw = MESSAGES[lang][key] ?? MESSAGES.en[key] ?? key
  return vars ? raw.replace(/\{(\w+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k]))) : raw
}
export const createT = (locale) => (key, vars) => t(locale, key, vars)
