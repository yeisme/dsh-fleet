import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconBot,
  IconCheck,
  IconClock,
  IconClose,
  IconCommand,
  IconCopy,
  IconKey,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShield,
  IconSlidersHorizontal,
  IconTile,
  IconZap,
} from '../../ui/primitives/icons.jsx'
import { AppleSelect } from '../../ui/primitives/apple-select.jsx'
import { ImMentionComposer, ImMessageFeed } from '../../ui/im/index.js'
import { createFleetApiClient, HttpAdapter } from '../../sdk/fleet-api-client.js'

const NOTIFY_EVENTS = Object.freeze(['blocked', 'stalled', 'done', 'conflict', 'offline', 'budget', 'handoff'])
const NOTIFY_CHANNELS = Object.freeze(['macos', 'herdr', 'feishu', 'webhook'])
const PRIVACY_FIELDS = Object.freeze(['event', 'project', 'agent', 'kind', 'status', 'title'])

function privacyPreviewJson(input = {}) {
  const preview = {}
  for (const key of PRIVACY_FIELDS) {
    if (input[key] !== undefined && input[key] !== null) preview[key] = String(input[key])
  }
  return JSON.stringify(preview, null, 2)
}

function connectionClient({ transport = null, baseUrl = '' } = {}) {
  if (transport && typeof transport === 'object') return createFleetApiClient({ adapter: transport })
  return createFleetApiClient({ adapter: new HttpAdapter({ baseUrl }) })
}

export const DEFAULT_BOT_COMMANDS = Object.freeze([
  Object.freeze({ name: '/ping', description: '检查 Bot 连通性与延迟' }),
  Object.freeze({ name: '/status', description: '查看 Bot 当前运行状态' }),
  Object.freeze({ name: '/help', description: '列出可用快捷指令' }),
])

export const BOT_PRESET_OPTIONS = Object.freeze([
  Object.freeze({
    templateId: 'feishu-webhook',
    id: 'feishu-bot',
    name: '飞书群机器人',
    kind: 'im',
    avatarTone: 'blue',
    description: '接收编队告警、审批卡片并支持群内 @bot 双向协同',
    commands: Object.freeze([
      Object.freeze({ name: '/status', description: '查询当前编队与主机状态' }),
      Object.freeze({ name: '/report', description: '推送今日交付与费用摘要' }),
      Object.freeze({ name: '/approve', description: '远程确认待审批项' }),
    ]),
  }),
  Object.freeze({
    templateId: 'github-ci',
    id: 'ci-observer',
    name: 'GitHub CI 观察员',
    kind: 'webhook',
    avatarTone: 'emerald',
    description: '同步构建/单测结果并在失败时投递风险干预卡片',
    commands: Object.freeze([
      Object.freeze({ name: '/ci-status', description: '查询最新流水线状态' }),
      Object.freeze({ name: '/rerun', description: '重跑失败任务' }),
      Object.freeze({ name: '/logs', description: '拉取失败日志摘要' }),
    ]),
  }),
  Object.freeze({
    templateId: 'local-daemon',
    id: 'local-worker',
    name: '本地 Agent Daemon',
    kind: 'daemon',
    avatarTone: 'purple',
    description: '通过本地 HTTP 心跳与事件流接入自定义自动化脚本',
    commands: Object.freeze([
      Object.freeze({ name: '/ping', description: '检测本地进程延迟' }),
      Object.freeze({ name: '/status', description: '查看本地任务队列' }),
      Object.freeze({ name: '/help', description: '显示支持的指令' }),
    ]),
  }),
])

export function buildBotConnectCurlSnippet({ id = 'ci-observer', kind = 'webhook' } = {}) {
  const safeId = (String(id || 'ci-observer').trim().replace(/^bot:/, '').replace(/[^A-Za-z0-9._-]/g, '-')) || 'ci-observer'
  const safeKind = kind === 'im' || kind === 'daemon' || kind === 'webhook' ? kind : 'webhook'
  const heartbeatBody = JSON.stringify({ status: 'idle', summary: `${safeId} (${safeKind}) ready` })
  const eventBody = safeKind === 'im'
    ? JSON.stringify({ kind: 'card', tone: 'info', title: '飞书协同审批通知', summary: '请确认当前发布步骤', actions: [{ id: 'approve', label: '确认通过', style: 'primary' }] })
    : safeKind === 'daemon'
      ? JSON.stringify({ kind: 'text', role: 'assistant', text: `${safeId} daemon heartbeat ok` })
      : JSON.stringify({ kind: 'card', tone: 'warning', title: 'GitHub CI 构建告警', summary: '检测到失败用例', actions: [{ id: 'rerun', label: '重跑失败任务', style: 'primary' }] })

  return [
    '# 先导出令牌与接入端点（勿将真实令牌写入仓库）',
    'export FLEET_BOT_TOKEN="<your-bot-token>"',
    `curl -sS -X POST "$FLEET_API_BASE/bots/${encodeURIComponent(safeId)}/heartbeat" \\`,
    '  -H "Authorization: Bearer $FLEET_BOT_TOKEN" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '${heartbeatBody}'`,
    '',
    `curl -sS -X POST "$FLEET_API_BASE/bots/${encodeURIComponent(safeId)}/events" \\`,
    '  -H "Authorization: Bearer $FLEET_BOT_TOKEN" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '${eventBody}'`,
  ].join('\n')
}

const AVATAR_TONES = ['emerald', 'blue', 'amber', 'teal', 'purple', 'rose']

export function isBotOnline(bot) {
  if (!bot || bot.enabled === false) return false
  const status = String(bot.status || '').toLowerCase()
  return (
    status === 'ready'
    || status === 'online'
    || status === 'idle'
    || status === 'working'
    || status === 'running'
    || status === 'connected'
  )
}

export function pickBotAvatarTone(bot) {
  if (bot?.avatarTone && AVATAR_TONES.includes(bot.avatarTone)) return bot.avatarTone
  if (!isBotOnline(bot)) return 'slate'
  const seed = String(bot?.id || bot?.name || 'bot')
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  return AVATAR_TONES[hash % AVATAR_TONES.length]
}

export function mapCardTone(tone) {
  const clean = String(tone || '').toLowerCase()
  if (clean === 'success' || clean === 'emerald') return 'emerald'
  if (clean === 'warning' || clean === 'amber') return 'amber'
  if (clean === 'danger' || clean === 'error' || clean === 'rose') return 'rose'
  return 'blue'
}

export function mapCardActionStyle(style) {
  if (style === 'primary' || style === 'danger') return style
  return 'default'
}

export function formatRelativeClock(ts, nowMs = Date.now()) {
  const n = typeof ts === 'number' && Number.isFinite(ts) ? ts : Date.parse(String(ts || ''))
  if (!Number.isFinite(n) || n <= 0) return ''
  const diff = Math.max(0, nowMs - n)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const d = new Date(n)
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  return `${mo}-${da}`
}

export function summarizeBotFrame(frame, fallback = '') {
  if (!frame || typeof frame !== 'object') return fallback
  if (frame.kind === 'card') return `[卡片] ${frame.title || '协作卡片'}`
  if (frame.kind === 'work') return frame.summary || '执行工作步骤'
  if (frame.kind === 'text' || frame.kind === 'final' || frame.kind === 'reasoning') {
    const text = String(frame.text || '').trim()
    if (text) return text.length > 48 ? `${text.slice(0, 48)}...` : text
    if (Array.isArray(frame.attachments) && frame.attachments.length > 0) {
      return `[附件] ${frame.attachments[0].title || frame.attachments[0].path || '文件'}`
    }
  }
  return fallback
}

export function getBotCommands(bot) {
  const list = Array.isArray(bot?.commands) && bot.commands.length > 0 ? bot.commands : DEFAULT_BOT_COMMANDS
  return list
    .filter((item) => item && typeof item.name === 'string' && item.name.trim())
    .map((item) => {
      const clean = item.name.trim()
      return {
        name: clean.startsWith('/') ? clean : `/${clean}`,
        description: typeof item.description === 'string' ? item.description.trim() : '',
      }
    })
}

export function frameToImMessage(frame, bot, idx = 0, localAcks = null) {
  if (!frame || typeof frame !== 'object' || frame.kind === 'session') return null
  const botId = bot?.id || 'bot'
  const botName = bot?.name || botId
  const id = frame.id || `bot-frame-${idx}`
  const at = frame.at ?? frame.createdAt ?? frame.timestamp ?? 0
  const acks = Array.isArray(localAcks) ? localAcks : (Array.isArray(frame.acks) ? frame.acks : [])

  if (frame.kind === 'text') {
    const isSelf = frame.role === 'user'
    return {
      id,
      _frameId: frame.id || id,
      role: frame.role || 'assistant',
      isSelf,
      isBot: !isSelf,
      botId: isSelf ? undefined : botId,
      sender: isSelf ? '你' : botName,
      senderId: isSelf ? 'user' : botId,
      roleLabel: isSelf ? '' : (bot?.kind || 'Bot'),
      text: String(frame.text || ''),
      at,
      attachments: Array.isArray(frame.attachments) ? frame.attachments : [],
      replyTo: frame.replyTo || null,
      mentions: Array.isArray(frame.mentions) ? frame.mentions : [],
      acks,
    }
  }

  if (frame.kind === 'final') {
    return {
      id,
      _frameId: frame.id || id,
      role: 'assistant',
      isSelf: false,
      isBot: true,
      botId,
      sender: botName,
      senderId: botId,
      roleLabel: frame.reason ? `完成 · ${frame.reason}` : '完成',
      text: String(frame.text || ''),
      at,
      attachments: Array.isArray(frame.attachments) ? frame.attachments : [],
      replyTo: frame.replyTo || null,
      mentions: Array.isArray(frame.mentions) ? frame.mentions : [],
      acks,
    }
  }

  if (frame.kind === 'card') {
    const cardAttachment = {
      kind: 'card',
      id: frame.id || id,
      frameId: frame.id || id,
      tone: mapCardTone(frame.tone),
      title: frame.title || '协作卡片',
      summary: frame.summary || '',
      status: frame.status || '',
      fields: Array.isArray(frame.fields) ? frame.fields : [],
      actions: Array.isArray(frame.actions)
        ? frame.actions.map((act) => ({
            ...act,
            style: mapCardActionStyle(act.style),
          }))
        : [],
      resolvedAction: frame.resolvedAction || null,
    }
    return {
      id,
      _frameId: frame.id || id,
      role: 'assistant',
      isSelf: false,
      isBot: true,
      botId,
      sender: botName,
      senderId: botId,
      roleLabel: '交互卡片',
      text: '',
      at,
      attachments: [cardAttachment],
      acks,
    }
  }

  if (frame.kind === 'work') {
    const rows = Array.isArray(frame.rows) ? frame.rows : []
    const detailLines = rows
      .slice(0, 6)
      .map((r) => `- ${r.verb || 'step'} ${r.object || ''}${r.outcome ? ` (${r.outcome})` : ''}`.trim())
    const text = [frame.summary || '执行步骤', ...detailLines].filter(Boolean).join('\n')
    return {
      id,
      _frameId: frame.id || id,
      role: 'assistant',
      isSelf: false,
      isBot: true,
      botId,
      sender: botName,
      senderId: botId,
      roleLabel: '执行日志',
      text,
      at,
      acks,
    }
  }

  if (frame.kind === 'reasoning') {
    return {
      id,
      _frameId: frame.id || id,
      role: 'assistant',
      isSelf: false,
      isBot: true,
      botId,
      sender: botName,
      senderId: botId,
      roleLabel: '推理',
      text: String(frame.text || ''),
      at,
      acks,
    }
  }

  return null
}

export function framesToImMessages(frames = [], bot = null, acksByMsgId = {}) {
  const list = Array.isArray(frames) ? frames : []
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    const f = list[i]
    const id = f?.id || `bot-frame-${i}`
    const msg = frameToImMessage(f, bot, i, acksByMsgId[id])
    if (msg) out.push(msg)
  }
  return out
}

export function BotConnectSheet({ onRegister }) {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState('webhook')
  const [description, setDescription] = useState('')
  const [avatarTone, setAvatarTone] = useState('')
  const [commands, setCommands] = useState([])
  const [activePresetId, setActivePresetId] = useState('')
  const [showCurl, setShowCurl] = useState(false)
  const [copiedCurl, setCopiedCurl] = useState(false)
  const [token, setToken] = useState(null)
  const [copied, setCopied] = useState(false)

  const curlSnippet = useMemo(
    () => buildBotConnectCurlSnippet({ id: id.trim() || 'ci-observer', kind }),
    [id, kind],
  )

  function applyPreset(preset) {
    if (!preset) return
    setActivePresetId(preset.templateId)
    setId(preset.id)
    setName(preset.name)
    setKind(preset.kind)
    setDescription(preset.description)
    setAvatarTone(preset.avatarTone || '')
    setCommands(Array.isArray(preset.commands) ? preset.commands.map((c) => ({ ...c })) : [])
    setCopiedCurl(false)
  }

  function submit(event) {
    event.preventDefault()
    if (!id.trim()) return
    const payload = {
      id: id.trim(),
      name: name.trim() || id.trim(),
      kind,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(avatarTone ? { avatarTone } : {}),
      ...(commands.length > 0 ? { commands } : {}),
      confirm: true,
    }
    const maybePromise = onRegister?.(payload)
    maybePromise?.then?.((result) => {
      if (result?.token) {
        setToken(result.token)
        setCopied(false)
      }
    })
  }

  function copyToken() {
    if (!token) return
    try {
      globalThis?.navigator?.clipboard?.writeText?.(token)
      setCopied(true)
    } catch {
      /* ignore clipboard unavailability */
    }
  }

  function copyCurlSnippet() {
    try {
      globalThis?.navigator?.clipboard?.writeText?.(curlSnippet)
      setCopiedCurl(true)
    } catch {
      /* ignore clipboard unavailability */
    }
  }

  return (
    <div className="connections-card" data-bot-connect-sheet="true">
      <div className="connections-card-title"><IconPlus size={13} /><span>接入新 Bot</span></div>
      <div
        data-bot-preset-bar="true"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}
      >
        {BOT_PRESET_OPTIONS.map((preset) => {
          const active = activePresetId === preset.templateId
          return (
            <button
              key={preset.templateId}
              type="button"
              className={`connections-link${active ? ' is-active' : ''}`}
              data-bot-preset={preset.templateId}
              aria-pressed={active}
              onClick={() => applyPreset(preset)}
              style={{
                padding: '4px 9px',
                fontSize: 11.5,
                borderRadius: 999,
                borderColor: active ? 'var(--fl-accent)' : undefined,
                color: active ? 'var(--fl-accent)' : undefined,
              }}
            >
              <span>{preset.name}</span>
            </button>
          )
        })}
      </div>
      <form className="connections-form" onSubmit={submit}>
        <label>Bot ID<input value={id} onChange={(event) => setId(event.target.value)} placeholder="ci-observer" /></label>
        <label>名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="构建观察员" /></label>
        <label>类型<AppleSelect value={kind} onChange={setKind} ariaLabel="Bot 类型" options={[{ value: 'webhook', label: 'webhook' }, { value: 'daemon', label: 'daemon' }, { value: 'im', label: 'im' }]} /></label>
        <label>说明（可选）<input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="CI 审批与状态播报" /></label>
        {commands.length > 0 && (
          <div
            data-bot-preset-commands="true"
            style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, fontSize: 11, color: 'var(--fl-text-3)' }}
          >
            <span>预设指令：</span>
            {commands.map((cmd) => (
              <span key={cmd.name} className="connections-chip" style={{ fontSize: 10.5, padding: '1px 6px' }}>{cmd.name}</span>
            ))}
          </div>
        )}
        <button className="connections-primary" type="submit" disabled={!id.trim()}><IconPlus size={12} /><span>注册 Bot</span></button>
      </form>
      <div style={{ marginTop: 10, borderTop: '1px solid var(--fl-edge)', paddingTop: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="connections-link"
            data-bot-curl-toggle="true"
            aria-expanded={showCurl}
            onClick={() => setShowCurl((open) => !open)}
            style={{ fontSize: 11.5 }}
          >
            <IconCommand size={11} />
            <span>一键复制 Webhook / 心跳接入示例 (curl)</span>
          </button>
          {showCurl && (
            <button
              type="button"
              className="connections-link"
              data-bot-curl-copy="true"
              onClick={copyCurlSnippet}
              style={{ fontSize: 11 }}
            >
              {copiedCurl ? <IconCheck size={11} /> : <IconCopy size={11} />}
              <span>{copiedCurl ? '已复制示例' : '复制 curl'}</span>
            </button>
          )}
        </div>
        {showCurl && (
          <pre
            data-bot-curl-snippet="true"
            style={{
              marginTop: 8,
              padding: 8,
              borderRadius: 'var(--fl-r-md)',
              border: '1px solid var(--fl-edge)',
              background: 'var(--fl-bg-panel)',
              color: 'var(--fl-text-2)',
              fontSize: 11,
              lineHeight: 1.45,
              overflowX: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {curlSnippet}
          </pre>
        )}
      </div>
      {token && (
        <div className="connections-secret" data-bot-connect-secret="true">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong>令牌仅显示这一次</strong>
            <button type="button" className="connections-link" onClick={copyToken}>
              {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
              <span>{copied ? '已复制' : '复制令牌'}</span>
            </button>
          </div>
          <code>{token}</code>
        </div>
      )}
    </div>
  )
}

export function NotifyRuleEditor({ onSave, onTest }) {
  const [event, setEvent] = useState('blocked')
  const [channel, setChannel] = useState('macos')
  const [onlyWhenAway, setOnlyWhenAway] = useState(true)
  const preview = useMemo(
    () => privacyPreviewJson({ event, project: 'demo-project', agent: 'demo-agent', kind: 'codex', status: 'blocked', title: '需要关注' }),
    [event],
  )
  return (
    <div className="connections-card" data-notify-rule-editor="true">
      <div className="connections-card-title"><IconShield size={13} /><span>离屏通知规则</span></div>
      <div className="connections-form">
        <label>事件<AppleSelect value={event} onChange={setEvent} ariaLabel="通知事件" options={NOTIFY_EVENTS.map((value) => ({ value, label: value }))} /></label>
        <label>渠道<AppleSelect value={channel} onChange={setChannel} ariaLabel="通知渠道" options={NOTIFY_CHANNELS.map((value) => ({ value, label: value }))} /></label>
        <label className="connections-checkbox"><input type="checkbox" checked={onlyWhenAway} onChange={(event) => setOnlyWhenAway(event.target.checked)} /> 仅在离屏时通知</label>
        <div className="connections-preview"><span>隐私白名单预览</span><pre>{preview}</pre></div>
        <div className="connections-actions">
          <button type="button" className="connections-primary" onClick={() => onSave?.({ id: `rule-${event}`, events: [event], channel, onlyWhenAway, confirm: true })}><IconCheck size={12} /><span>保存规则</span></button>
          <button type="button" className="connections-link" onClick={() => onTest?.({ channel, message: 'Fleet 测试通知', confirm: true })}><IconZap size={12} /><span>发送测试通知</span></button>
        </div>
      </div>
    </div>
  )
}

export function BotsSection({
  bots = [],
  onRegister,
  onSaveRule,
  onTestNotification,
  api = null,
  transport = null,
  baseUrl = '',
  teams = [],
  files = [],
  tasks = [],
  onOpenTeam = null,
}) {
  const safeBots = Array.isArray(bots) ? bots.filter(Boolean) : []
  const safeTeams = Array.isArray(teams) ? teams.filter(Boolean) : []

  const botsApi = useMemo(() => {
    if (api?.bots && typeof api.bots === 'object') return api.bots
    if (api && (typeof api.getBotFrames === 'function' || typeof api.sendBotMessage === 'function')) return api
    if (transport || baseUrl) {
      try {
        return connectionClient({ transport, baseUrl }).bots
      } catch {
        return null
      }
    }
    return null
  }, [api, transport, baseUrl])

  const [selectedBotId, setSelectedBotId] = useState(() => safeBots[0]?.id || null)
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState('config')
  const [framesByBot, setFramesByBot] = useState(() => {
    const initial = {}
    for (const b of safeBots) {
      if (Array.isArray(b.frames) && b.frames.length > 0) initial[b.id] = b.frames
    }
    return initial
  })
  const [loadingFramesFor, setLoadingFramesFor] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  const [sending, setSending] = useState(false)
  const [acksByMsgId, setAcksByMsgId] = useState({})
  const [rotatedTokenByBot, setRotatedTokenByBot] = useState({})
  const [copiedToken, setCopiedToken] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')

  useEffect(() => {
    if (safeBots.length === 0) {
      if (selectedBotId !== null) setSelectedBotId(null)
      return
    }
    if (!selectedBotId || !safeBots.some((b) => b.id === selectedBotId)) {
      setSelectedBotId(safeBots[0].id)
    }
  }, [safeBots, selectedBotId])

  const selectedBot = useMemo(
    () => safeBots.find((b) => b.id === selectedBotId) || safeBots[0] || null,
    [safeBots, selectedBotId],
  )

  const filteredBots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return safeBots.filter((bot) => {
      const online = isBotOnline(bot)
      if (statusFilter === 'online' && !online) return false
      if (statusFilter === 'offline' && online) return false
      if (!q) return true
      return (
        String(bot.name || '').toLowerCase().includes(q)
        || String(bot.id || '').toLowerCase().includes(q)
        || String(bot.description || '').toLowerCase().includes(q)
        || String(bot.kind || '').toLowerCase().includes(q)
      )
    })
  }, [safeBots, searchQuery, statusFilter])

  const loadFrames = useCallback(async (botId) => {
    if (!botId || typeof botsApi?.getBotFrames !== 'function') return
    setLoadingFramesFor(botId)
    try {
      const res = await botsApi.getBotFrames(botId, { limit: 80 })
      if (res?.ok !== false && Array.isArray(res?.frames)) {
        setFramesByBot((prev) => ({ ...prev, [botId]: res.frames }))
      }
    } catch {
      /* graceful fallback to local state */
    } finally {
      setLoadingFramesFor((cur) => (cur === botId ? null : cur))
    }
  }, [botsApi])

  useEffect(() => {
    setReplyTo(null)
    setStatusNotice('')
  }, [selectedBot?.id])

  useEffect(() => {
    if (!selectedBot?.id) return
    void loadFrames(selectedBot.id)
  }, [selectedBot?.id, botsApi])

  const activeFrames = useMemo(() => {
    if (!selectedBot?.id) return []
    if (Array.isArray(framesByBot[selectedBot.id])) return framesByBot[selectedBot.id]
    if (Array.isArray(selectedBot.frames)) return selectedBot.frames
    return []
  }, [selectedBot, framesByBot])

  const feedMessages = useMemo(
    () => framesToImMessages(activeFrames, selectedBot, acksByMsgId),
    [activeFrames, selectedBot, acksByMsgId],
  )

  const botCommands = useMemo(() => getBotCommands(selectedBot), [selectedBot])

  const getBoundTeamCount = useCallback((bot) => {
    if (!bot) return 0
    if (Array.isArray(bot.boundTeamIds)) return bot.boundTeamIds.length
    if (safeTeams.length === 0) return 0
    return safeTeams.filter((t) => Array.isArray(t.botIds) && t.botIds.includes(bot.id)).length
  }, [safeTeams])

  const selectedBoundTeams = useMemo(() => {
    if (!selectedBot) return []
    const ids = Array.isArray(selectedBot.boundTeamIds) ? selectedBot.boundTeamIds : []
    if (ids.length === 0) return []
    return ids.map((tid) => {
      const found = safeTeams.find((t) => t.id === tid)
      return { id: tid, name: found?.name || tid }
    })
  }, [selectedBot, safeTeams])

  const handleSendMessage = useCallback(async (payload) => {
    if (!selectedBot?.id) return
    const botId = selectedBot.id
    const text = String(payload?.text || '').trim()
    const attachments = Array.isArray(payload?.attachments) ? payload.attachments : []
    if (!text && attachments.length === 0) return

    const nowMs = Date.now()
    const optimisticId = `local-msg-${nowMs}-${Math.random().toString(36).slice(2, 7)}`
    const optimisticFrame = {
      kind: 'text',
      id: optimisticId,
      role: 'user',
      text,
      at: nowMs,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(payload?.replyTo ? { replyTo: payload.replyTo } : {}),
      ...(Array.isArray(payload?.mentions) && payload.mentions.length > 0 ? { mentions: payload.mentions } : {}),
    }

    setFramesByBot((prev) => ({
      ...prev,
      [botId]: [...(prev[botId] || selectedBot.frames || []), optimisticFrame],
    }))
    setReplyTo(null)
    setStatusNotice('')

    if (typeof botsApi?.sendBotMessage !== 'function') return
    setSending(true)
    try {
      const apiPayload = {
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(payload?.replyTo ? { replyTo: payload.replyTo } : {}),
        ...(Array.isArray(payload?.mentions) && payload.mentions.length > 0 ? { mentions: payload.mentions } : {}),
        ...(payload?.command?.name ? { command: `/${payload.command.name}` } : {}),
      }
      const res = await botsApi.sendBotMessage(botId, apiPayload)
      if (res?.ok === false) {
        setStatusNotice(res.message || '消息发送失败')
        return
      }
      if (res?.frame) {
        setFramesByBot((prev) => {
          const current = prev[botId] || []
          const replaced = current.map((f) => (f.id === optimisticId ? res.frame : f))
          const extras = Array.isArray(res.replyFrames)
            ? res.replyFrames
            : (res.replyFrame ? [res.replyFrame] : [])
          return { ...prev, [botId]: [...replaced, ...extras] }
        })
      }
    } catch {
      setStatusNotice('消息发送异常，已保留本地记录')
    } finally {
      setSending(false)
    }
  }, [selectedBot, botsApi])

  const handleCardAction = useCallback(async (act, card, msg) => {
    if (!selectedBot?.id || !act) return
    const botId = selectedBot.id
    const frameId = card?.frameId || card?.id || msg?._frameId || msg?.id
    const actionId = act.id || act.label
    const label = act.label || actionId
    if (!frameId || !actionId) return

    const resolvedOptimistic = { actionId, label, actor: 'user', at: Date.now() }
    setFramesByBot((prev) => {
      const list = prev[botId] || selectedBot.frames || []
      return {
        ...prev,
        [botId]: list.map((f) => (f.kind === 'card' && f.id === frameId ? { ...f, resolvedAction: resolvedOptimistic } : f)),
      }
    })

    if (typeof botsApi?.triggerBotCardAction !== 'function') return
    try {
      const res = await botsApi.triggerBotCardAction(botId, { frameId, actionId, label })
      if (res?.ok === false) {
        setStatusNotice(res.message || '卡片操作失败')
        return
      }
      if (res?.frame) {
        setFramesByBot((prev) => {
          const list = prev[botId] || []
          return {
            ...prev,
            [botId]: list.map((f) => (f.id === frameId ? res.frame : f)),
          }
        })
      }
    } catch {
      setStatusNotice('卡片动作回传失败')
    }
  }, [selectedBot, botsApi])

  const handleToggleAck = useCallback((msg, kind) => {
    if (!msg?.id || !kind) return
    setAcksByMsgId((prev) => {
      const existing = Array.isArray(prev[msg.id]) ? prev[msg.id] : (Array.isArray(msg.acks) ? msg.acks : [])
      const hasMine = existing.some((a) => a.kind === kind && a.by === 'user')
      const next = hasMine
        ? existing.filter((a) => !(a.kind === kind && a.by === 'user'))
        : [...existing, { kind, by: 'user', at: Date.now() }]
      return { ...prev, [msg.id]: next }
    })
  }, [])

  const handleQuote = useCallback((msg) => {
    if (!msg) return
    const firstAtt = Array.isArray(msg.attachments) ? msg.attachments[0] : null
    setReplyTo({
      messageId: msg.id,
      sender: msg.sender || 'Bot',
      excerpt: String(msg.text || firstAtt?.title || '').slice(0, 120),
      ...(firstAtt ? { attachmentLabel: firstAtt.title || firstAtt.path || firstAtt.kind } : {}),
    })
  }, [])

  const handleRotateToken = useCallback(async () => {
    if (!selectedBot?.id || typeof botsApi?.rotateBotToken !== 'function') return
    try {
      const res = await botsApi.rotateBotToken(selectedBot.id)
      if (res?.token) {
        setRotatedTokenByBot((prev) => ({ ...prev, [selectedBot.id]: res.token }))
        setCopiedToken(false)
        setStatusNotice('Bot 令牌已轮换，请立即复制保存')
      } else if (res?.ok === false) {
        setStatusNotice(res.message || '令牌轮换失败')
      }
    } catch {
      setStatusNotice('令牌轮换请求失败')
    }
  }, [selectedBot, botsApi])

  const handleCopyRotatedToken = useCallback(() => {
    if (!selectedBot?.id) return
    const tok = rotatedTokenByBot[selectedBot.id]
    if (!tok) return
    try {
      globalThis?.navigator?.clipboard?.writeText?.(tok)
      setCopiedToken(true)
    } catch {
      /* ignore */
    }
  }, [selectedBot, rotatedTokenByBot])

  const openAddBotDrawer = useCallback(() => {
    setDrawerTab('register')
    setDrawerOpen(true)
  }, [])

  const toggleConfigDrawer = useCallback(() => {
    setDrawerOpen((open) => {
      if (!open) setDrawerTab('config')
      return !open
    })
  }, [])

  const selectedOnline = isBotOnline(selectedBot)
  const rotatedToken = selectedBot?.id ? rotatedTokenByBot[selectedBot.id] : null

  return (
    <section className="connections-section" aria-labelledby="connections-bots-title" data-bots-console="v22b">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconBot} tone="emerald" size={32} />
          <div>
            <h2 id="connections-bots-title">外部 Bot 与通知</h2>
            <p className="connections-muted">凭据只写不读。双工对话、交互卡片审批与隐私白名单离屏通知。</p>
          </div>
        </div>
        <div className="connections-actions">
          <span className="connections-count" data-bots-count={safeBots.length}><IconBot size={12} /><span>{safeBots.length} 个 Bot</span></span>
          <button type="button" className="connections-primary" data-bots-add-btn="true" onClick={openAddBotDrawer}>
            <IconPlus size={12} />
            <span>接入 Bot</span>
          </button>
        </div>
      </header>

      {safeBots.length === 0 ? (
        <div className="connections-list" data-bots-empty-state="true">
          <p className="connections-empty">暂无外部 Bot，立即接入第一个 Bot 开始双工协同</p>
          <BotConnectSheet onRegister={onRegister} />
          <NotifyRuleEditor onSave={onSaveRule} onTest={onTestNotification} />
        </div>
      ) : (
        <div
          className="fl-im-bots-split fl-im-bot-split"
          data-bots-split="true"
          style={{
            display: 'grid',
            gridTemplateColumns: drawerOpen ? '268px minmax(0, 1fr) 332px' : '268px minmax(0, 1fr)',
            minHeight: 520,
            border: '1px solid var(--fl-edge)',
            borderRadius: 'var(--fl-r-lg)',
            background: 'var(--fl-bg-panel-solid)',
            overflow: 'hidden',
          }}
        >
          {/* Left Column: Bot Roster (268px) */}
          <aside
            className="fl-im-bots-roster"
            data-bots-roster="true"
            aria-label="Bot 会话列表"
            style={{
              display: 'flex',
              flexDirection: 'column',
              borderRight: '1px solid var(--fl-edge)',
              background: 'var(--fl-bg-panel)',
              minWidth: 0,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 10px 8px', borderBottom: '1px solid var(--fl-edge)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', border: '1px solid var(--fl-edge)', borderRadius: 'var(--fl-r-md)', background: 'var(--fl-bg-panel-solid)' }}>
                <IconSearch size={12} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索 Bot..."
                  aria-label="搜索 Bot"
                  data-bots-search="true"
                  style={{ border: 0, outline: 0, background: 'transparent', color: 'var(--fl-text-1)', fontSize: 12, width: '100%', minWidth: 0 }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }} role="tablist" aria-label="Bot 状态筛选">
                {[
                  { id: 'all', label: '全部' },
                  { id: 'online', label: '在线' },
                  { id: 'offline', label: '离线' },
                ].map((tab) => {
                  const active = statusFilter === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-bots-filter={tab.id}
                      className={`connections-link${active ? ' is-active' : ''}`}
                      onClick={() => setStatusFilter(tab.id)}
                      style={{
                        flex: 1,
                        justifyContent: 'center',
                        padding: '3px 6px',
                        fontSize: 11,
                        borderColor: active ? 'var(--fl-accent)' : undefined,
                        color: active ? 'var(--fl-accent)' : undefined,
                      }}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="connections-group" style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: 6, overflowY: 'auto', flex: 1, border: 0, borderRadius: 0 }}>
              {filteredBots.length === 0 ? (
                <p className="connections-empty" data-bots-roster-empty="true">无匹配的 Bot</p>
              ) : (
                filteredBots.map((bot) => {
                  const isSelected = selectedBot?.id === bot.id
                  const online = isBotOnline(bot)
                  const botFrames = framesByBot[bot.id] || bot.frames || []
                  const lastFrame = botFrames.length > 0 ? botFrames[botFrames.length - 1] : null
                  const lastSummary = summarizeBotFrame(lastFrame, bot.description || bot.summary || '点击开始对话')
                  const lastAt = lastFrame?.at || bot.lastHeartbeatAt || 0
                  const relClock = formatRelativeClock(lastAt)
                  const teamCount = getBoundTeamCount(bot)

                  return (
                    <button
                      key={bot.id}
                      type="button"
                      data-bot-item={bot.id}
                      data-bot-online={online ? 'true' : 'false'}
                      aria-selected={isSelected}
                      onClick={() => setSelectedBotId(bot.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        width: '100%',
                        padding: '8px 9px',
                        border: isSelected ? '1px solid var(--fl-edge-strong)' : '1px solid transparent',
                        borderRadius: 'var(--fl-r-md)',
                        background: isSelected ? 'var(--fl-bg-sheet-solid)' : 'transparent',
                        color: 'var(--fl-text-1)',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ position: 'relative', flexShrink: 0 }}>
                        <IconTile icon={IconBot} tone={pickBotAvatarTone(bot)} size={34} />
                        <span
                          className={`connections-status-dot connections-status-dot--${online ? 'ok' : 'warn'}`}
                          style={{ position: 'absolute', right: -1, bottom: -1, width: 8, height: 8, border: '1.5px solid var(--fl-bg-panel-solid)' }}
                        />
                      </div>
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                          <strong style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {bot.name || bot.id}
                          </strong>
                          {relClock && (
                            <span style={{ fontSize: 10.5, color: 'var(--fl-text-3)', flexShrink: 0 }}>{relClock}</span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--fl-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {lastSummary}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 1 }}>
                          <span className="connections-chip" style={{ fontSize: 10, padding: '1px 6px' }}>{bot.kind || 'webhook'}</span>
                          {teamCount > 0 && (
                            <span className="connections-chip" data-bot-team-badge={teamCount} style={{ fontSize: 10, padding: '1px 6px' }}>
                              {teamCount} 编队
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </aside>

          {/* Right Column: Duplex IM Stream + Quick Commands + Composer */}
          <div
            className="fl-im-bots-main"
            data-bots-main="true"
            style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, background: 'var(--fl-bg-panel-solid)' }}
          >
            {selectedBot ? (
              <>
                <header
                  className="fl-im-bots-topbar"
                  data-bots-topbar="true"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 14px',
                    borderBottom: '1px solid var(--fl-edge)',
                    background: 'var(--fl-bg-panel)',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    <IconTile icon={IconBot} tone={pickBotAvatarTone(selectedBot)} size={30} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13.5, fontWeight: 620 }}>{selectedBot.name || selectedBot.id}</strong>
                        <span className={`connections-status-pill connections-status-pill--${selectedOnline ? 'ok' : 'warn'}`}>
                          {selectedOnline ? '在线' : '离线'} · {selectedBot.status || 'unknown'}
                        </span>
                        <span className="connections-chip">{selectedBot.kind || 'webhook'}</span>
                        {selectedBoundTeams.map((team) => (
                          <button
                            key={team.id}
                            type="button"
                            className="connections-chip"
                            onClick={() => onOpenTeam?.(team.id)}
                            style={{ border: 0, cursor: onOpenTeam ? 'pointer' : 'default' }}
                          >
                            {team.name}
                          </button>
                        ))}
                      </div>
                      {selectedBot.description && (
                        <div style={{ fontSize: 11.5, color: 'var(--fl-text-3)', marginTop: 2 }}>{selectedBot.description}</div>
                      )}
                    </div>
                  </div>

                  <div className="connections-actions">
                    <button
                      type="button"
                      className="connections-link"
                      data-bots-ping-btn="true"
                      disabled={sending}
                      onClick={() => handleSendMessage({ text: '/ping', command: { name: 'ping', args: '' }, attachments: [], mentions: [], replyTo: null })}
                    >
                      <IconZap size={12} />
                      <span>发送测试 Ping</span>
                    </button>
                    <button
                      type="button"
                      className="connections-link"
                      data-bots-drawer-toggle="true"
                      aria-expanded={drawerOpen}
                      onClick={toggleConfigDrawer}
                    >
                      <IconSlidersHorizontal size={12} />
                      <span>配置与通知</span>
                    </button>
                  </div>
                </header>

                {statusNotice && (
                  <div className="connections-feedback" role="status" data-bots-status-notice="true" style={{ margin: '8px 12px 0' }}>
                    <span>{statusNotice}</span>
                  </div>
                )}

                <div style={{ flex: 1, minHeight: 260, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                  {loadingFramesFor === selectedBot.id && feedMessages.length === 0 ? (
                    <div className="connections-empty">正在加载 Bot 对话帧...</div>
                  ) : (
                    <ImMessageFeed
                      messages={feedMessages}
                      currentUser="user"
                      bots={safeBots}
                      emptyText={`暂无与 ${selectedBot.name || selectedBot.id} 的对话记录，点击下方快捷指令或输入消息开始互动`}
                      onQuote={handleQuote}
                      onToggleAck={handleToggleAck}
                      onCardAction={handleCardAction}
                    />
                  )}
                </div>

                {/* Quick Command Chips Bar */}
                <div
                  className="fl-im-bots-cmds"
                  data-bots-quick-commands="true"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 12px',
                    borderTop: '1px solid var(--fl-edge)',
                    background: 'var(--fl-bg-sheet-solid)',
                    overflowX: 'auto',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--fl-text-3)' }}>
                    <IconCommand size={11} />
                    <span>快捷指令</span>
                  </span>
                  {botCommands.map((cmd) => (
                    <button
                      key={cmd.name}
                      type="button"
                      className="connections-link"
                      data-bot-cmd={cmd.name}
                      title={cmd.description || cmd.name}
                      disabled={sending}
                      onClick={() => handleSendMessage({
                        text: cmd.name,
                        command: { name: cmd.name.replace(/^\//, ''), args: '' },
                        attachments: [],
                        mentions: [],
                        replyTo: null,
                      })}
                      style={{ padding: '2px 8px', fontSize: 11, borderRadius: 999 }}
                    >
                      {cmd.name}
                    </button>
                  ))}
                </div>

                <ImMentionComposer
                  placeholder={`发消息给 ${selectedBot.name || selectedBot.id}，输入 / 快捷指令，@ 引用文件，# 关联任务`}
                  commands={botCommands}
                  bots={safeBots}
                  files={files}
                  tasks={tasks}
                  includeAll={false}
                  replyTo={replyTo}
                  onClearReply={() => setReplyTo(null)}
                  sending={sending}
                  onSend={handleSendMessage}
                />
              </>
            ) : (
              <div className="connections-empty">请从左侧选择一个 Bot 开始对话</div>
            )}
          </div>

          {/* Collapsible Configuration & Notification Drawer */}
          {drawerOpen && (
            <aside
              className="fl-im-bots-drawer"
              data-bots-drawer="true"
              aria-label="Bot 配置与通知抽屉"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: 12,
                borderLeft: '1px solid var(--fl-edge)',
                background: 'var(--fl-bg-panel)',
                overflowY: 'auto',
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className="connections-link"
                    data-bots-drawer-tab="config"
                    onClick={() => setDrawerTab('config')}
                    style={{
                      padding: '4px 8px',
                      fontSize: 11.5,
                      borderColor: drawerTab === 'config' ? 'var(--fl-accent)' : undefined,
                      color: drawerTab === 'config' ? 'var(--fl-accent)' : undefined,
                    }}
                  >
                    配置与通知
                  </button>
                  <button
                    type="button"
                    className="connections-link"
                    data-bots-drawer-tab="register"
                    onClick={() => setDrawerTab('register')}
                    style={{
                      padding: '4px 8px',
                      fontSize: 11.5,
                      borderColor: drawerTab === 'register' ? 'var(--fl-accent)' : undefined,
                      color: drawerTab === 'register' ? 'var(--fl-accent)' : undefined,
                    }}
                  >
                    接入新 Bot
                  </button>
                </div>
                <button
                  type="button"
                  className="connections-link"
                  aria-label="关闭配置抽屉"
                  data-bots-drawer-close="true"
                  onClick={() => setDrawerOpen(false)}
                  style={{ padding: '4px 6px' }}
                >
                  <IconClose size={12} />
                </button>
              </div>

              {drawerTab === 'register' ? (
                <BotConnectSheet onRegister={onRegister} />
              ) : (
                <>
                  {selectedBot && (
                    <>
                      <div className="connections-card" data-bots-token-card="true">
                        <div className="connections-card-title">
                          <IconKey size={13} />
                          <span>凭据与令牌轮换</span>
                        </div>
                        <p className="connections-muted" style={{ marginBottom: 8 }}>
                          凭据只写不读。当前状态：{selectedBot.hasToken ? 'hasSecret: true' : 'hasSecret: false'}
                        </p>
                        <button
                          type="button"
                          className="connections-link"
                          data-bots-rotate-token="true"
                          disabled={typeof botsApi?.rotateBotToken !== 'function'}
                          onClick={handleRotateToken}
                        >
                          <IconRefresh size={12} />
                          <span>轮换令牌</span>
                        </button>
                        {rotatedToken && (
                          <div className="connections-secret" data-bots-rotated-secret="true">
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                              <strong>令牌仅显示这一次</strong>
                              <button type="button" className="connections-link" onClick={handleCopyRotatedToken}>
                                {copiedToken ? <IconCheck size={11} /> : <IconCopy size={11} />}
                                <span>{copiedToken ? '已复制' : '复制'}</span>
                              </button>
                            </div>
                            <code>{rotatedToken}</code>
                          </div>
                        )}
                      </div>

                      <div className="connections-card" data-bots-heartbeat-card="true">
                        <div className="connections-card-title">
                          <IconClock size={13} />
                          <span>心跳与指令摘要</span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--fl-text-2)' }}>
                          <div>类型：{selectedBot.kind || 'webhook'} · 状态：{selectedBot.status || 'unknown'}</div>
                          <div>最近心跳：{formatRelativeClock(selectedBot.lastHeartbeatAt) || '暂无记录'}</div>
                          <div>已注册指令：{botCommands.map((c) => c.name).join('、')}</div>
                        </div>
                      </div>
                    </>
                  )}
                  <NotifyRuleEditor onSave={onSaveRule} onTest={onTestNotification} />
                </>
              )}
            </aside>
          )}
        </div>
      )}
    </section>
  )
}
