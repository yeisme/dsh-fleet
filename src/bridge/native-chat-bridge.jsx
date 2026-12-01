import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GitDiffView } from '../fleet/diff-view.jsx'
import { RichMarkdown } from '../fleet/rich-render.jsx'
import { SessionSurface, extractPendingApproval } from '../fleet/session-surface.jsx'
import {
  detectMentionTrigger,
  detectSlashTrigger,
  fuzzyMatchFields,
  rankMentionFiles,
  splitMentionMatch,
} from '../fleet/composer-helpers.js'
import { parseFileRefString } from '../fleet/file-link-helpers.js'
import {
  AgentGlyph,
  FileTypeIcon,
  IconAlert,
  IconArrowUp,
  IconAt,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconDiff,
  IconFile,
  IconHistory,
  IconMcp,
  IconMessage,
  IconRefresh,
  IconShield,
  IconSlash,
  IconSparkles,
  IconSpinner,
  IconStop,
  IconTarget,
  IconTerminal,
  IconTrash,
  IconWifiOff,
  IconXCircle,
} from '../fleet/icons.jsx'
import { useAdaptiveInterval } from '../state/selectors.js'
import { ensureFleetStyles } from '../ui/styles/index.js'
import {
  getBridgeFrames,
  getBridgePane,
  getBridgeScreen,
  getBridgeTransport,
  hideBridgedSession,
  interruptBridgedSession,
  listBridgeFiles,
  refreshBridgeBindings,
  registerBridgeSessionHandlers,
  requestBridgeOpenInFleet,
  requestBridgeOpenSession,
  requestBridgeStartNativeDsh,
  respondBridgedApproval,
  resumeBridgedSession,
  sendBridgedPrompt,
  useBridgeActivePanes,
  useBridgeActiveTab,
  useBridgeSessionDescriptor,
  useBridgeSessionRefreshSeq,
} from './fleet-bridge-store.js'
import { setBridgeActiveTab, setBridgedAcpConfig } from './fleet-bridge-store.js'
import { FleetModelEngineOptions } from './model-engine-options.jsx'

const PANEL_BG = 'var(--fleet-bg)'
const ELEV_BG = 'var(--fleet-bg-elev)'
const SUBTLE_BG = 'var(--fleet-bg-subtle)'
const HOVER_BG = 'var(--fleet-bg-hover)'
const CARD_BG = 'var(--fleet-card)'
const INPUT_BG = 'var(--fleet-input-bg)'
const POPOVER_BG = 'var(--fl-bg-popover-solid, var(--fleet-bg))'
const BORDER = 'var(--fleet-border)'
const BORDER_STRONG = 'var(--fleet-border-strong)'
const TEXT = 'var(--fleet-text)'
const TEXT_2 = 'var(--fleet-text-2)'
const TEXT_3 = 'var(--fleet-text-3)'
const ACCENT = 'var(--fleet-accent)'
const SUCCESS = 'var(--fleet-c-success)'
const ERROR = 'var(--fleet-c-error)'
const WORKING = 'var(--fleet-c-working)'
const BLOCKED = 'var(--fleet-c-blocked)'
const MONO = 'var(--fleet-mono)'

/* ------------------------------------------------------------------- Pure Composer Helpers */

export const NATIVE_SLASH_COMMANDS = Object.freeze([
  Object.freeze({ id: 'native:diff', cmd: 'diff', label: '/diff', description: '切换到 Diff 变更视图', shortcut: 'Tab', icon: 'diff' }),
  Object.freeze({ id: 'native:terminal', cmd: 'terminal', label: '/terminal', description: '切换到真终端视图', shortcut: 'Tab', icon: 'terminal' }),
  Object.freeze({ id: 'native:chat', cmd: 'chat', label: '/chat', description: '切换回结构化对话视图', shortcut: 'Tab', icon: 'chat' }),
  Object.freeze({ id: 'native:interrupt', cmd: 'interrupt', label: '/interrupt', description: '发送中断信号终止当前执行', shortcut: 'Ctrl+C', icon: 'interrupt' }),
  Object.freeze({ id: 'native:approve', cmd: 'approve', label: '/approve', description: '批准当前待审批请求', shortcut: 'y', icon: 'approve' }),
  Object.freeze({ id: 'native:clear', cmd: 'clear', label: '/clear', description: '清空当前输入框内容', shortcut: 'Esc', icon: 'clear' }),
  Object.freeze({ id: 'native:fleet', cmd: 'fleet', label: '/fleet', description: '在 Agent 舰队中定位当前会话', shortcut: '⌘⌥A', icon: 'fleet' }),
])

export function filterNativeSlashCommands(query = '') {
  const q = String(query ?? '').trim().replace(/^\/+/, '').toLowerCase()
  if (!q) return NATIVE_SLASH_COMMANDS.map((item) => ({ ...item }))
  return NATIVE_SLASH_COMMANDS
    .filter((item) => fuzzyMatchFields(q, item.cmd, item.label, item.description))
    .map((item) => ({ ...item }))
}

export function dispatchNativeSlashCommand(cmdOrItem, actions = {}) {
  const raw = typeof cmdOrItem === 'object' && cmdOrItem !== null
    ? (cmdOrItem.cmd ?? cmdOrItem.name ?? cmdOrItem.label ?? '')
    : (cmdOrItem ?? '')
  const cmd = String(raw).trim().replace(/^\/+/, '').toLowerCase()
  if (!cmd) return { handled: false, cmd: '' }

  if (cmd === 'diff' || cmd === 'changes') {
    actions.setTab?.('diff')
    return { handled: true, cmd: 'diff' }
  }
  if (cmd === 'terminal' || cmd === 'tui' || cmd === 'screen') {
    actions.setTab?.('terminal')
    return { handled: true, cmd: 'terminal' }
  }
  if (cmd === 'chat' || cmd === 'transcript') {
    actions.setTab?.('transcript')
    return { handled: true, cmd: 'chat' }
  }
  if (cmd === 'interrupt' || cmd === 'stop' || cmd === 'cancel') {
    actions.interrupt?.()
    return { handled: true, cmd: 'interrupt' }
  }
  if (cmd === 'approve' || cmd === 'allow') {
    actions.approve?.()
    return { handled: true, cmd: 'approve' }
  }
  if (cmd === 'clear') {
    actions.clear?.()
    return { handled: true, cmd: 'clear' }
  }
  if (cmd === 'fleet' || cmd === 'locate') {
    actions.locateInFleet?.()
    return { handled: true, cmd: 'fleet' }
  }
  return { handled: false, cmd }
}

function sanitizeAgentMentionHandle(pane) {
  const raw = String(
    pane?.agent?.name
    ?? pane?.agent?.display
    ?? pane?.sessionTitle
    ?? pane?.title
    ?? pane?.id
    ?? '',
  ).trim()
  const compact = raw.replace(/\s+/g, '-').replace(/^@+/, '')
  return compact || String(pane?.id || 'agent')
}

export function buildNativeMentionItems({ files = [], panes = [], currentPaneId = '', query = '' } = {}) {
  const q = String(query ?? '').trim()
  const rankedFiles = rankMentionFiles(files, q).slice(0, 14).map((file) => ({
    id: `file:${file.path}`,
    kind: 'file',
    section: '工作区文件',
    path: file.path,
    label: file.name || file.path,
    detail: file.dir ? `${file.dir}/` : '工作区根目录',
    token: `@${file.path}`,
    modified: Boolean(file.modified),
  }))

  const safePanes = Array.isArray(panes) ? panes : []
  const agentItems = []
  const seenAgentIds = new Set()
  for (const pane of safePanes) {
    if (!pane || !pane.id) continue
    const id = String(pane.id)
    if (seenAgentIds.has(id) || (currentPaneId && id === String(currentPaneId))) continue
    if (pane.agent === null || pane.kind === 'shell' || pane.isShell) continue
    seenAgentIds.add(id)
    const display = String(pane.sessionTitle || pane.agent?.display || pane.agent?.name || pane.title || id)
    const handle = sanitizeAgentMentionHandle(pane)
    const agentKind = String(pane.agent?.kind || pane.agentKind || pane.engine || 'default')
    const status = String(pane.status || 'idle')
    const detail = String(pane.taskBrief || pane.summary || status)
    if (q && !fuzzyMatchFields(q, display, handle, agentKind, id, detail)) continue
    agentItems.push({
      id: `agent:${id}`,
      kind: 'agent',
      section: 'Fleet Agents',
      paneId: id,
      label: display,
      alias: `@${handle}`,
      detail,
      token: `@${handle}`,
      agentKind,
      status,
      isBot: Boolean(pane.isBot || id.startsWith('bot:')),
      isRemote: Boolean(pane.isRemote || id.startsWith('m:')),
    })
  }

  return {
    files: rankedFiles,
    agents: agentItems.slice(0, 10),
    items: [...rankedFiles, ...agentItems.slice(0, 10)],
  }
}

export function insertMentionToken(value, trigger, token) {
  const source = String(value ?? '')
  const cleanToken = String(token ?? '').trim()
  if (!cleanToken) return { text: source, cursor: source.length }
  const normalizedToken = cleanToken.startsWith('@') ? cleanToken : `@${cleanToken}`

  if (!trigger || typeof trigger.start !== 'number' || typeof trigger.end !== 'number') {
    const needsSpace = source.length > 0 && !/\s$/.test(source)
    const nextText = `${source}${needsSpace ? ' ' : ''}${normalizedToken} `
    return { text: nextText, cursor: nextText.length }
  }

  const start = Math.max(0, Math.min(trigger.start, source.length))
  const end = Math.max(start, Math.min(trigger.end, source.length))
  const before = source.slice(0, start)
  const after = source.slice(end)
  const spacer = after.length > 0 && /^\s/.test(after) ? '' : ' '
  const nextText = `${before}${normalizedToken}${spacer}${after}`
  const nextCursor = before.length + normalizedToken.length + (spacer ? 1 : 0)
  return { text: nextText, cursor: nextCursor }
}

/* ------------------------------------------------------------------- Pure Structured Transcript Helpers */

export function resolveBridgeFileTarget(file, cwd = '') {
  if (!file) return file
  const rawTarget = typeof file === 'string' ? file : (file.target || file.path || '')
  const cleanTarget = String(rawTarget ?? '').trim()
  if (!cleanTarget) return file
  const cleanCwd = String(cwd ?? '').trim().replace(/\/+$/, '')
  if (cleanTarget.startsWith('/') || !cleanCwd.startsWith('/')) return file
  const rel = cleanTarget.replace(/^\.\//, '')
  const resolved = `${cleanCwd}/${rel}`
  if (typeof file === 'string') return resolved
  return { ...file, target: resolved, path: resolved }
}

export function classifyToolCategory(toolName = '') {
  const raw = String(toolName ?? '').trim().toLowerCase()
  if (!raw) return 'file'
  if (/(?:^|[_.:-])(mcp|http|fetch|web|api|rpc|search_web|slack|lark|github|browser|server|plugin)(?:$|[_.:-])|mcp|web_search|read_resource|list_resources/.test(raw)) {
    return 'mcp'
  }
  if (/(?:^|[_.:-])(bash|sh|zsh|shell|exec|run|command|cmd|terminal|pty|process|test)(?:$|[_.:-])|run_command|terminal/.test(raw)) {
    return 'terminal'
  }
  return 'file'
}

function normalizeToolStatus(rawStatus, frame = null) {
  if (frame?.isError === true || frame?.ok === false) return 'error'
  const s = String(rawStatus ?? '').trim().toLowerCase()
  if (s === 'error' || s === 'failed' || s === 'fail' || s === 'cancelled' || s === 'rejected') return 'error'
  if (s === 'running' || s === 'pending' || s === 'in_progress' || s === 'started') return 'running'
  if (s === 'ok' || s === 'completed' || s === 'done' || s === 'success' || frame?.ok === true) return 'ok'
  const kind = String(frame?.kind || frame?.type || '').toLowerCase()
  if (kind === 'tool_result') return 'ok'
  if (Number.isFinite(frame?.ms) || Number.isFinite(frame?.durationMs)) return 'ok'
  return kind === 'tool_call' || kind === 'tool_use' ? 'running' : 'ok'
}

function extractDurationMs(obj) {
  if (!obj || typeof obj !== 'object') return null
  const val = obj.ms ?? obj.durationMs ?? obj.duration_ms ?? obj.elapsedMs ?? obj.elapsed_ms
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function normalizePlanStatus(raw) {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'completed' || s === 'done' || s === 'x' || s === 'checked' || raw === true) return 'completed'
  if (s === 'in_progress' || s === 'in-progress' || s === 'running' || s === 'working' || s === '-') return 'in_progress'
  if (s === 'failed' || s === 'error' || s === 'cancelled') return 'failed'
  return 'pending'
}

function normalizePlanEntries(rawEntries) {
  const list = Array.isArray(rawEntries)
    ? rawEntries
    : Array.isArray(rawEntries?.entries)
      ? rawEntries.entries
      : Array.isArray(rawEntries?.items)
        ? rawEntries.items
        : []
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i]
    if (typeof entry === 'string' && entry.trim()) {
      out.push({ id: `step-${i}`, text: entry.trim(), status: 'pending' })
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const text = String(entry.content ?? entry.text ?? entry.title ?? entry.label ?? '').trim()
    if (!text) continue
    out.push({
      id: String(entry.id ?? `step-${i}`),
      text,
      status: normalizePlanStatus(entry.status ?? entry.completed ?? entry.done),
    })
  }
  return out
}

function parsePlanMarkdown(text) {
  const raw = String(text ?? '').trim()
  if (!/^#{1,4}\s*plan\b/i.test(raw)) return null
  const lines = raw.split(/\r?\n/).slice(1)
  const entries = []
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*[-*]\s*\[([xX\-\s~])\]\s+(.+)$/)
    if (!match) continue
    const mark = match[1].toLowerCase()
    const status = mark === 'x' ? 'completed' : (mark === '-' || mark === '~') ? 'in_progress' : 'pending'
    entries.push({ id: `md-plan-${i}`, text: match[2].trim(), status })
  }
  return entries.length > 0 ? entries : null
}

function isToolFrame(frame) {
  if (!frame || typeof frame !== 'object') return false
  const kind = String(frame.kind || frame.type || '').toLowerCase()
  if (kind === 'work' || kind === 'tool' || kind === 'tool_call' || kind === 'tool_use' || kind === 'tool_result' || kind === 'tool_call_update') {
    return true
  }
  return Boolean(frame.toolName || frame.tool || frame.toolCall)
}

function extractToolCallsFromFrame(frame, fallbackId) {
  const kind = String(frame.kind || frame.type || '').toLowerCase()
  if (kind === 'work' && Array.isArray(frame.rows) && frame.rows.length > 0) {
    return frame.rows.map((row, idx) => {
      const name = String(row?.verb || row?.tool || row?.name || 'tool')
      return {
        id: String(row?.id || `${fallbackId}:row:${idx}`),
        toolCallId: row?.toolCallId ? String(row.toolCallId) : null,
        name,
        category: classifyToolCategory(name),
        target: String(row?.object ?? row?.target ?? row?.summary ?? '').trim(),
        status: normalizeToolStatus(row?.outcome ?? row?.status, row),
        durationMs: extractDurationMs(row),
        output: String(row?.output ?? '').trim(),
        isResultUpdate: false,
      }
    })
  }
  const tc = frame.toolCall && typeof frame.toolCall === 'object' ? frame.toolCall : frame
  const name = String(tc.name ?? tc.toolName ?? tc.tool ?? tc.verb ?? tc.kind ?? 'tool')
  const target = String(
    tc.target
    ?? tc.path
    ?? tc.file
    ?? tc.command
    ?? tc.object
    ?? tc.title
    ?? tc.summary
    ?? (typeof tc.args === 'string' ? tc.args : '')
    ?? '',
  ).trim()
  const output = String(tc.output ?? tc.result ?? (kind === 'tool_result' ? (frame.text ?? frame.content ?? '') : '')).trim()
  return [{
    id: String(frame.id ?? fallbackId),
    toolCallId: tc.toolCallId ?? frame.toolCallId ?? frame.callId ? String(tc.toolCallId ?? frame.toolCallId ?? frame.callId) : null,
    name,
    category: classifyToolCategory(name),
    target,
    status: normalizeToolStatus(tc.outcome ?? tc.toolStatus ?? tc.status ?? frame.toolStatus ?? frame.status, frame),
    durationMs: extractDurationMs(tc) ?? extractDurationMs(frame),
    output,
    isResultUpdate: kind === 'tool_result' || kind === 'tool_call_update',
  }]
}

function recomputeToolGroupMeta(group) {
  let sum = 0
  let anyMs = false
  let hasError = false
  let hasRunning = false
  for (const call of group.calls) {
    if (Number.isFinite(call.durationMs)) {
      sum += call.durationMs
      anyMs = true
    }
    if (call.status === 'error') hasError = true
    if (call.status === 'running') hasRunning = true
  }
  group.totalDurationMs = anyMs ? sum : null
  group.hasError = hasError
  group.hasRunning = hasRunning
}

export function buildStructuredTranscript(frames, fallbackSummary = '') {
  const list = Array.isArray(frames) ? frames : []
  const items = []

  const pushThinking = (rawText, id) => {
    const clean = String(rawText ?? '').trim()
    if (!clean) return
    const prev = items[items.length - 1]
    if (prev && prev.type === 'thinking') {
      prev.parts.push(clean)
      prev.text = prev.parts.join('\n\n')
    } else {
      items.push({ type: 'thinking', id, parts: [clean], text: clean })
    }
  }

  for (let i = 0; i < list.length; i += 1) {
    const frame = list[i]
    if (!frame || typeof frame !== 'object') continue
    const frameId = String(frame.id ?? `frame-${i}`)
    const kind = String(frame.kind || frame.type || '').toLowerCase()

    // 1. Session header frame
    if (kind === 'session') {
      if (frame.sessionId || frame.cwd) {
        items.push({
          type: 'session',
          id: frameId,
          sessionId: String(frame.sessionId || ''),
          cwd: String(frame.cwd || ''),
        })
      }
      continue
    }

    // 2. Approval / Permission frames
    if (kind === 'approval' || kind === 'permissionrequest' || kind === 'permission_request' || frame.permissionRequest || frame.approval) {
      const req = frame.permissionRequest || frame.approval || frame.request || frame
      items.push({
        type: 'approval',
        id: String(req.requestId ?? req.approvalId ?? req.id ?? frameId),
        frameId,
        title: String(req.title ?? req.name ?? '权限审批请求'),
        summary: String(req.summary ?? req.reason ?? req.message ?? frame.text ?? '').trim(),
        command: String(req.command ?? req.cmd ?? '').trim(),
        source: 'acp',
        status: String(req.status ?? frame.status ?? 'pending'),
      })
      continue
    }

    // 3. Dedicated thinking / reasoning frame
    if (kind === 'reasoning' || kind === 'thinking' || kind === 'thought') {
      pushThinking(frame.text ?? frame.reasoning ?? frame.thinking ?? frame.content ?? '', frameId)
      continue
    }

    // 4. Structured Plan / Todos frame
    if (kind === 'plan' || kind === 'todo' || kind === 'todos' || frame.plan || frame.todos) {
      const entries = normalizePlanEntries(frame.plan ?? frame.todos ?? frame.entries ?? frame.items)
      if (entries.length > 0) {
        items.push({
          type: 'plan',
          id: frameId,
          title: String(frame.title || '执行计划'),
          entries,
          completedCount: entries.filter((e) => e.status === 'completed').length,
          totalCount: entries.length,
        })
        if (!frame.text && !frame.content && !frame.message) continue
      }
    }

    // 5. Tool calls / execution groups
    if (isToolFrame(frame)) {
      const incoming = extractToolCallsFromFrame(frame, frameId)
      const prev = items[items.length - 1]
      const group = prev && prev.type === 'tool-group'
        ? prev
        : (() => {
          const next = {
            type: 'tool-group',
            id: `tools-${frameId}`,
            calls: [],
            totalDurationMs: null,
            hasError: false,
            hasRunning: false,
          }
          items.push(next)
          return next
        })()

      for (const call of incoming) {
        const existing = call.toolCallId
          ? group.calls.find((c) => c.toolCallId === call.toolCallId)
          : (call.isResultUpdate && group.calls.length > 0 ? group.calls[group.calls.length - 1] : null)
        if (existing && call.isResultUpdate) {
          if (call.name && call.name !== 'tool') {
            existing.name = call.name
            existing.category = classifyToolCategory(call.name)
          }
          if (call.target) existing.target = call.target
          existing.status = call.status
          if (call.durationMs !== null) existing.durationMs = call.durationMs
          if (call.output) existing.output = call.output
        } else {
          const { isResultUpdate: _omit, ...cleanCall } = call
          group.calls.push(cleanCall)
        }
      }
      recomputeToolGroupMeta(group)
      continue
    }

    // 6. Optional embedded thinking on a normal text frame
    if (typeof frame.reasoning === 'string' && frame.reasoning.trim()) {
      pushThinking(frame.reasoning, `${frameId}:reasoning`)
    } else if (typeof frame.thinking === 'string' && frame.thinking.trim()) {
      pushThinking(frame.thinking, `${frameId}:thinking`)
    }

    // 7. Text / Final messages (also detect ACP `### Plan` markdown blocks)
    const text = String(frame.text ?? frame.content ?? frame.message ?? '').trim()
    if (!text) continue

    const parsedPlan = parsePlanMarkdown(text)
    if (parsedPlan) {
      items.push({
        type: 'plan',
        id: frameId,
        title: '执行计划',
        entries: parsedPlan,
        completedCount: parsedPlan.filter((e) => e.status === 'completed').length,
        totalCount: parsedPlan.length,
      })
      continue
    }

    const rawRole = String(frame.role || frame.speaker || (kind === 'final' ? 'assistant' : 'assistant')).toLowerCase()
    const role = rawRole === 'user' || rawRole === 'human'
      ? 'user'
      : rawRole === 'system'
        ? 'system'
        : 'assistant'
    const isFinal = kind === 'final'
    const prev = items[items.length - 1]
    if (prev && prev.type === 'message' && prev.role === role && !isFinal && !prev.final) {
      prev.parts.push(text)
      prev.text = prev.parts.join('\n\n')
    } else {
      items.push({
        type: 'message',
        id: frameId,
        role,
        parts: [text],
        text,
        final: isFinal,
        ms: extractDurationMs(frame),
        at: typeof frame.at === 'number' ? frame.at : null,
      })
    }
  }

  if (items.length === 0 && fallbackSummary) {
    items.push({
      type: 'message',
      id: 'summary-0',
      role: 'assistant',
      parts: [fallbackSummary],
      text: fallbackSummary,
      final: false,
      ms: null,
      at: null,
    })
  }
  return items
}

/* ------------------------------------------------------------------- Pure Runtime Option Extraction */

function normalizeFlatOptions(rawList, defaultGroup = '') {
  const out = []
  const seen = new Set()
  const walk = (items, currentGroup) => {
    if (!Array.isArray(items)) return
    for (const entry of items) {
      if (!entry || typeof entry !== 'object') continue
      if (Array.isArray(entry.options)) {
        const nextGroup = String(entry.name ?? entry.label ?? entry.group ?? '').trim() || currentGroup
        walk(entry.options, nextGroup)
        continue
      }
      const value = String(entry.value ?? entry.modelId ?? entry.modeId ?? entry.id ?? '').trim()
      if (!value || seen.has(value)) continue
      seen.add(value)
      const label = String(entry.label ?? entry.name ?? value).trim() || value
      const description = typeof entry.description === 'string' ? entry.description.trim() : ''
      const group = String(entry.group ?? currentGroup ?? '').trim()
      out.push({
        value,
        label,
        ...(description ? { description } : {}),
        ...(group ? { group } : {}),
      })
    }
  }
  walk(rawList, defaultGroup)
  return out
}

export function extractRuntimeOptions(runtime) {
  if (!runtime || typeof runtime !== 'object') {
    return {
      currentModelId: '',
      currentModelLabel: '',
      currentModeId: '',
      currentModeLabel: '',
      modelConfigId: null,
      modeConfigId: null,
      modelOptions: [],
      modeOptions: [],
    }
  }

  const configOptions = Array.isArray(runtime.configOptions) ? runtime.configOptions : []
  const rawModelCfg = configOptions.find((o) => o && typeof o === 'object' && (o.category === 'model' || o.id === 'model')) || null
  const rawModeCfg = configOptions.find((o) => o && typeof o === 'object' && (o.category === 'mode' || o.id === 'mode')) || null

  const modelConfigId = runtime.modelConfigId
    ? String(runtime.modelConfigId)
    : (rawModelCfg?.id ? String(rawModelCfg.id) : null)
  const modeConfigId = runtime.modeConfigId
    ? String(runtime.modeConfigId)
    : (rawModeCfg?.id ? String(rawModeCfg.id) : null)

  let modelOptions = []
  if (Array.isArray(runtime.modelOptions) && runtime.modelOptions.length > 0) {
    modelOptions = normalizeFlatOptions(runtime.modelOptions)
  } else if (rawModelCfg && Array.isArray(rawModelCfg.options) && rawModelCfg.options.length > 0) {
    modelOptions = normalizeFlatOptions(rawModelCfg.options)
  } else if (runtime.models) {
    const rawModels = Array.isArray(runtime.models)
      ? runtime.models
      : (Array.isArray(runtime.models.availableModels) ? runtime.models.availableModels : [])
    modelOptions = normalizeFlatOptions(rawModels)
  }

  let modeOptions = []
  if (Array.isArray(runtime.modeOptions) && runtime.modeOptions.length > 0) {
    modeOptions = normalizeFlatOptions(runtime.modeOptions)
  } else if (rawModeCfg && Array.isArray(rawModeCfg.options) && rawModeCfg.options.length > 0) {
    modeOptions = normalizeFlatOptions(rawModeCfg.options)
  } else if (runtime.modes) {
    const rawModes = Array.isArray(runtime.modes)
      ? runtime.modes
      : (Array.isArray(runtime.modes.availableModes) ? runtime.modes.availableModes : [])
    modeOptions = normalizeFlatOptions(rawModes)
  }

  const currentModelId = String(
    runtime.currentModelId
    ?? rawModelCfg?.currentValue
    ?? runtime.models?.currentModelId
    ?? runtime.models?.current
    ?? runtime.models?.modelId
    ?? '',
  ).trim()

  const currentModeId = String(
    runtime.currentModeId
    ?? rawModeCfg?.currentValue
    ?? runtime.modes?.currentModeId
    ?? runtime.modes?.current
    ?? runtime.modes?.modeId
    ?? '',
  ).trim()

  const matchedModel = currentModelId ? modelOptions.find((opt) => opt.value === currentModelId) : null
  const matchedMode = currentModeId ? modeOptions.find((opt) => opt.value === currentModeId) : null

  const currentModelLabel = String(matchedModel?.label ?? runtime.model ?? currentModelId ?? '').trim()
  const currentModeLabel = String(matchedMode?.label ?? runtime.mode ?? currentModeId ?? '').trim()

  return {
    currentModelId,
    currentModelLabel,
    currentModeId,
    currentModeLabel,
    modelConfigId,
    modeConfigId,
    modelOptions,
    modeOptions,
  }
}

/* ------------------------------------------------------------------- Live Bridge Data Hook */

export const BRIDGE_HYDRATION_TIMEOUT_MS = 2500

function useEffectiveBridgeState(sessionId, bridgeState) {
  const [timedOut, setTimedOut] = useState(false)

  useEffect(() => {
    setTimedOut(false)
    if (!sessionId || bridgeState !== 'hydrating') return undefined
    void refreshBridgeBindings({ reconcile: false })
    const timer = setTimeout(() => setTimedOut(true), BRIDGE_HYDRATION_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [sessionId, bridgeState])

  if (bridgeState === 'hydrating' && timedOut) return 'offline'
  return bridgeState
}

function useBridgeData(sessionId, binding, { pollEnabled = true, skipFetch = false } = {}) {
  const [frames, setFrames] = useState([])
  const [screenData, setScreenData] = useState(null)
  const refreshSeq = useBridgeSessionRefreshSeq(sessionId)
  const inFlightRef = useRef(false)
  const queuedForceRef = useRef(false)
  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const fetchBridgeData = useCallback(async ({ force = false } = {}) => {
    if (!binding || !sessionId || skipFetch) {
      if (mountedRef.current && (!binding || !sessionId)) {
        setFrames([])
        setScreenData(null)
      }
      return
    }
    if (inFlightRef.current) {
      if (force) queuedForceRef.current = true
      return
    }
    inFlightRef.current = true
    queuedForceRef.current = false
    const mySeq = ++reqSeqRef.current
    try {
      const opts = force ? { force: true } : undefined
      const shouldFetchScreen = pollEnabled && binding?.engine !== 'acp'
      const [frameResult, screenResult] = await Promise.all([
        getBridgeFrames(sessionId, opts),
        shouldFetchScreen ? getBridgeScreen(sessionId, opts) : Promise.resolve(null),
      ])
      if (!mountedRef.current || mySeq !== reqSeqRef.current) return
      const nextFrames = Array.isArray(frameResult?.frames)
        ? frameResult.frames
        : Array.isArray(frameResult?.items)
          ? frameResult.items
          : []
      setFrames(nextFrames)
      if (screenResult !== null) {
        setScreenData(screenResult?.screen ?? screenResult?.value ?? screenResult ?? null)
      }
    } catch {
      /* keep last good frames on transient offline */
    } finally {
      inFlightRef.current = false
      if (mountedRef.current && queuedForceRef.current) {
        queuedForceRef.current = false
        void fetchBridgeData({ force: true })
      }
    }
  }, [sessionId, binding, pollEnabled, skipFetch])

  useEffect(() => {
    if (!binding || !sessionId) {
      setFrames([])
      setScreenData(null)
      return
    }
    if (skipFetch) return
    const shouldForce = refreshSeq > 0 || (binding?.pane?.revision ?? 0) > 0
    void fetchBridgeData({ force: shouldForce })
  }, [sessionId, binding?.paneId, binding?.pane?.revision, binding?.status, binding?.bridgeState, refreshSeq, skipFetch, fetchBridgeData])

  const pollMs = binding?.status === 'working' || binding?.status === 'blocked' ? 2500 : 6000
  useAdaptiveInterval(
    () => { void fetchBridgeData({ force: true }) },
    pollMs,
    {
      enabled: Boolean(binding && sessionId && pollEnabled && !skipFetch),
      pauseWhenHidden: true,
      immediateOnVisible: true,
      immediate: false,
    },
  )

  return { frames, screenData, refresh: fetchBridgeData }
}

/* ------------------------------------------------------------------- Structured Transcript Renderers */

function ToolCategoryIcon({ category, size = 13 }) {
  if (category === 'terminal') return <IconTerminal size={size} style={{ color: WORKING }} />
  if (category === 'mcp') return <IconMcp size={size} style={{ color: ACCENT }} />
  return <IconFile size={size} style={{ color: TEXT_2 }} />
}

function ToolStatusIcon({ status, size = 13 }) {
  if (status === 'error') return <IconXCircle size={size} style={{ color: ERROR }} />
  if (status === 'running') return <IconSpinner size={size} className="dsh-fleet-spin" style={{ color: WORKING }} />
  return <IconCheckCircle size={size} style={{ color: SUCCESS }} />
}

function ThinkingBlock({ item, onOpenFile }) {
  return (
    <details
      className="dsh-fleet-frame-reasoning"
      data-transcript-block="thinking"
      style={{
        background: ELEV_BG,
        border: '1px solid ' + BORDER,
        borderRadius: 10,
        padding: '8px 12px',
      }}
    >
      <summary
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 500,
          color: TEXT_2,
          listStyle: 'none',
        }}
      >
        <IconChevronRight size={12} className="dsh-fleet-reasoning-chev" />
        <IconSparkles size={13} style={{ color: ACCENT }} />
        <span>思考过程</span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: TEXT_3 }}>{item.parts.length > 1 ? `${item.parts.length} 段` : '点击展开'}</span>
      </summary>
      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid ' + BORDER, color: TEXT_2, fontSize: 12.5 }}>
        <RichMarkdown text={item.text} onOpenFile={onOpenFile} />
      </div>
    </details>
  )
}

function ToolCallGroupBlock({ group, onOpenFile }) {
  const defaultOpen = group.hasError || group.hasRunning
  const firstCall = group.calls[0]
  const summaryLabel = group.calls.length === 1 && firstCall
    ? `${firstCall.name}${firstCall.target ? ` · ${firstCall.target}` : ''}`
    : `工具调用 (${group.calls.length} 步)${firstCall?.target ? ` · ${firstCall.target}` : ''}`
  const durationLabel = formatDurationMs(group.totalDurationMs)

  return (
    <details
      open={defaultOpen}
      data-transcript-block="tool-group"
      style={{
        background: CARD_BG,
        border: '1px solid ' + (group.hasError ? ERROR : BORDER),
        borderRadius: 10,
        overflow: 'hidden',
      }}
    >
      <summary
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          padding: '8px 12px',
          cursor: 'pointer',
          fontSize: 12,
          color: TEXT,
          listStyle: 'none',
          background: ELEV_BG,
        }}
      >
        <IconChevronRight size={12} />
        <ToolStatusIcon status={group.hasError ? 'error' : group.hasRunning ? 'running' : 'ok'} size={13} />
        <ToolCategoryIcon category={firstCall?.category || 'file'} size={13} />
        <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' }}>
          {summaryLabel}
        </span>
        {durationLabel && (
          <span
            className="dsh-fleet-num"
            style={{
              fontSize: 11,
              padding: '1px 7px',
              borderRadius: 999,
              background: SUBTLE_BG,
              color: TEXT_2,
              flexShrink: 0,
            }}
          >
            {durationLabel}
          </span>
        )}
      </summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 12px', background: CARD_BG, borderTop: '1px solid ' + BORDER }}>
        {group.calls.map((call) => {
          const parsedFile = call.target && call.category !== 'terminal' ? parseFileRefString(call.target) : null
          const callDuration = formatDurationMs(call.durationMs)
          return (
            <div
              key={call.id}
              data-tool-call={call.name}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 6px',
                borderRadius: 7,
                background: ELEV_BG,
                fontSize: 12,
                minWidth: 0,
              }}
            >
              <ToolCategoryIcon category={call.category} size={13} />
              <span style={{ fontFamily: MONO, fontWeight: 600, color: TEXT, flexShrink: 0 }}>{call.name}</span>
              {parsedFile && typeof onOpenFile === 'function' ? (
                <button
                  type="button"
                  onClick={() => onOpenFile({ target: parsedFile.path, line: parsedFile.line, endLine: parsedFile.endLine, source: 'tool-call' })}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    border: '1px solid ' + BORDER,
                    borderRadius: 6,
                    padding: '1px 6px',
                    background: CARD_BG,
                    color: ACCENT,
                    fontFamily: MONO,
                    fontSize: 11.5,
                    cursor: 'pointer',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                  }}
                  title={`打开文件 ${call.target}`}
                >
                  <FileTypeIcon path={parsedFile.path} size={12} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{call.target}</span>
                </button>
              ) : (
                <span style={{ fontFamily: MONO, fontSize: 11.5, color: TEXT_2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' }} title={call.target}>
                  {call.target || '—'}
                </span>
              )}
              <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {callDuration && (
                  <span className="dsh-fleet-num" style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 999, background: SUBTLE_BG, color: TEXT_3 }}>
                    {callDuration}
                  </span>
                )}
                <ToolStatusIcon status={call.status} size={13} />
              </span>
            </div>
          )
        })}
      </div>
    </details>
  )
}

function PlanChecklistCard({ plan }) {
  const pct = plan.totalCount > 0 ? Math.round((plan.completedCount / plan.totalCount) * 100) : 0
  return (
    <section
      data-transcript-block="plan"
      aria-label="执行计划清单"
      style={{
        background: CARD_BG,
        border: '1px solid ' + BORDER,
        borderRadius: 12,
        padding: '10px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: TEXT }}>
          <IconTarget size={13} style={{ color: ACCENT }} />
          <span>{plan.title || '执行计划'}</span>
        </span>
        <span className="dsh-fleet-num" style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: SUBTLE_BG, color: TEXT_2 }}>
          {plan.completedCount} / {plan.totalCount} 已完成
        </span>
      </div>
      <div style={{ height: 4, borderRadius: 999, background: SUBTLE_BG, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: pct === 100 ? SUCCESS : ACCENT, borderRadius: 999 }} />
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {plan.entries.map((entry) => {
          const isDone = entry.status === 'completed'
          const isRunning = entry.status === 'in_progress'
          const isFailed = entry.status === 'failed'
          return (
            <li key={entry.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12.5, color: isDone ? TEXT_2 : TEXT }}>
              <span style={{ marginTop: 2, display: 'inline-flex', flexShrink: 0 }}>
                {isDone ? (
                  <IconCheckCircle size={13} style={{ color: SUCCESS }} />
                ) : isFailed ? (
                  <IconXCircle size={13} style={{ color: ERROR }} />
                ) : isRunning ? (
                  <IconSpinner size={13} className="dsh-fleet-spin" style={{ color: WORKING }} />
                ) : (
                  <span style={{ width: 12, height: 12, borderRadius: '50%', border: '1.5px solid ' + BORDER_STRONG, display: 'inline-block' }} />
                )}
              </span>
              <span style={{ textDecoration: isDone ? 'line-through' : 'none', opacity: isDone ? 0.8 : 1 }}>{entry.text}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function InlineApprovalRecord({ item }) {
  return (
    <div
      data-transcript-block="approval"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        borderRadius: 10,
        border: '1px solid ' + BLOCKED,
        background: ELEV_BG,
        fontSize: 12,
        color: TEXT_2,
      }}
    >
      <IconShield size={14} style={{ color: BLOCKED }} />
      <strong style={{ color: TEXT }}>{item.title}</strong>
      {item.summary && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.summary}</span>}
    </div>
  )
}

/* ------------------------------------------------------------------- FleetNativeSessionView */

function OfflineActionBar({
  sessionId,
  agentKind,
  agentTitle,
  engineLabel,
  recovering,
  hiding,
  error,
  onClearError,
  onRecover,
  onHide,
  onOpenInFleet,
}) {
  return (
    <div
      data-fleet-offline-bar={sessionId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 16px',
        background: CARD_BG,
        borderBottom: '1px solid ' + BORDER,
        color: TEXT,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 240px' }}>
          <IconWifiOff size={14} style={{ color: BLOCKED }} />
          <AgentGlyph kind={agentKind} size={15} />
          <strong style={{ fontSize: 13, fontWeight: 600, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {agentTitle}
          </strong>
          <span style={{ padding: '1px 7px', borderRadius: 999, background: SUBTLE_BG, color: BLOCKED, fontSize: 11, fontWeight: 500, flexShrink: 0 }}>
            已离线
          </span>
          <span style={{ fontSize: 12, color: TEXT_2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            底层 {engineLabel} 进程已停止，可查看历史记录或一键恢复
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            data-fleet-offline-action="recover"
            disabled={recovering || hiding}
            onClick={onRecover}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              border: 0,
              borderRadius: 8,
              padding: '6px 12px',
              background: ACCENT,
              color: '#fff',
              fontSize: 12,
              fontWeight: 500,
              cursor: recovering || hiding ? 'default' : 'pointer',
              opacity: recovering || hiding ? 0.55 : 1,
            }}
          >
            {recovering ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconHistory size={12} />}
            <span>{recovering ? '恢复中…' : '重新拉起 / 恢复会话'}</span>
          </button>
          <button
            type="button"
            data-fleet-offline-action="hide"
            disabled={recovering || hiding}
            onClick={onHide}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              border: '1px solid ' + BORDER,
              borderRadius: 8,
              padding: '6px 10px',
              background: PANEL_BG,
              color: TEXT,
              fontSize: 12,
              fontWeight: 500,
              cursor: recovering || hiding ? 'default' : 'pointer',
              opacity: recovering || hiding ? 0.55 : 1,
            }}
          >
            <IconTrash size={12} />
            <span>{hiding ? '移出中…' : '从侧栏移出'}</span>
          </button>
        </div>
      </div>
      {error && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '7px 10px',
            borderRadius: 8,
            border: '1px solid ' + BLOCKED,
            background: ELEV_BG,
            fontSize: 12,
            color: TEXT,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <IconAlert size={13} style={{ color: BLOCKED }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{error}</span>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {typeof onOpenInFleet === 'function' && (
              <button
                type="button"
                onClick={onOpenInFleet}
                style={{
                  border: '1px solid ' + BORDER,
                  borderRadius: 6,
                  padding: '2px 8px',
                  background: PANEL_BG,
                  color: TEXT,
                  fontSize: 11.5,
                  cursor: 'pointer',
                }}
              >
                在舰队中打开
              </button>
            )}
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={onClearError}
              style={{ border: 0, background: 'transparent', color: TEXT_2, cursor: 'pointer', display: 'inline-flex', padding: 2 }}
            >
              <IconClose size={12} />
            </button>
          </span>
        </div>
      )}
    </div>
  )
}

export function FleetNativeSessionView({
  sessionId: propSessionId,
  useSession,
  onOpenInFleet,
  onOpenFile,
  onOpenOfficialTerminal,
  onOpenSession,
}) {
  useEffect(() => { ensureFleetStyles() }, [])
  const hookSessionId = typeof useSession === 'function' ? useSession((s) => s?.id ?? s?.sessionId) : null
  const sessionId = propSessionId || hookSessionId || ''
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const effectiveState = useEffectiveBridgeState(sessionId, descriptor?.bridgeState ?? null)
  const binding = descriptor
  const pane = binding?.pane ?? getBridgePane(sessionId)
  const isHydrating = effectiveState === 'hydrating'
  const isOffline = effectiveState === 'offline'
  const { frames, screenData, refresh } = useBridgeData(sessionId, binding, {
    pollEnabled: effectiveState === 'live',
    skipFetch: isHydrating,
  })
  const activeTab = useBridgeActiveTab(sessionId)
  const transport = getBridgeTransport()
  const [recovering, setRecovering] = useState(false)
  const [hiding, setHiding] = useState(false)
  const [recoverError, setRecoverError] = useState('')

  useEffect(() => {
    setRecoverError('')
  }, [sessionId, effectiveState])

  useEffect(() => {
    if (!sessionId || typeof onOpenInFleet !== 'function') return undefined
    return registerBridgeSessionHandlers(sessionId, { onOpenInFleet })
  }, [sessionId, onOpenInFleet])

  const handleTabChange = useCallback((nextTab) => {
    setBridgeActiveTab(sessionId, nextTab)
  }, [sessionId])

  const handleOpenFile = useCallback((file) => {
    if (typeof onOpenFile !== 'function') return
    const resolved = resolveBridgeFileTarget(file, pane?.cwd || binding?.worktree || '')
    onOpenFile(resolved)
  }, [onOpenFile, pane?.cwd, binding?.worktree])

  const handleApprove = useCallback((approval) => respondBridgedApproval(sessionId, 'approve', approval), [sessionId])
  const handleDeny = useCallback((approval) => respondBridgedApproval(sessionId, 'deny', approval), [sessionId])
  const handleAlwaysAllow = useCallback((approval) => respondBridgedApproval(sessionId, 'always_allow', approval), [sessionId])
  const handleAnswer = useCallback((approval, decision) => respondBridgedApproval(sessionId, decision || 'approve', approval), [sessionId])
  const send = useCallback((text) => sendBridgedPrompt(sessionId, text), [sessionId])

  const handleRecover = useCallback(async () => {
    if (!sessionId || recovering) return
    setRecovering(true)
    setRecoverError('')
    try {
      const res = await resumeBridgedSession(sessionId, { descriptor: binding })
      if (!res || res.ok === false) {
        setRecoverError(String(res?.message || res?.reason || '恢复会话失败'))
        return
      }
      if (res.sessionId && res.sessionId !== sessionId) {
        if (typeof onOpenSession === 'function') onOpenSession(res.sessionId, res)
        else requestBridgeOpenSession(res.sessionId)
      } else {
        void refresh({ force: true })
      }
    } catch (error) {
      setRecoverError(String(error?.message || error || '恢复会话失败'))
    } finally {
      setRecovering(false)
    }
  }, [sessionId, recovering, binding, onOpenSession, refresh])

  const handleHide = useCallback(async () => {
    if (!sessionId || hiding) return
    setHiding(true)
    try {
      await hideBridgedSession(sessionId)
    } finally {
      setHiding(false)
    }
  }, [sessionId, hiding])

  const emptyFallbackText = isOffline
    ? (binding?.summary || '暂无持久化历史记录。可点击上方「重新拉起 / 恢复会话」重新启动此会话。')
    : (binding?.summary || '等待桥接会话输出…')
  const transcriptItems = useMemo(
    () => buildStructuredTranscript(frames, emptyFallbackText),
    [frames, emptyFallbackText],
  )
  const activePendingApproval = useMemo(() => extractPendingApproval(pane, frames), [pane, frames])

  if (!binding) {
    return <div className="dsh-fleet-root" style={{ padding: 20, color: TEXT_2, background: PANEL_BG }}>这是普通 DSH 对话。请返回原生 Chat Tab。</div>
  }

  const agentKind = binding.agentKind || pane?.agent?.kind || binding.engine || 'default'
  const agentTitle = binding.title || pane?.agent?.display || pane?.title || binding.paneId
  const engineLabel = binding.engine === 'acp' ? 'ACP' : 'Herdr'

  if (isHydrating) {
    return (
      <div
        className="dsh-fleet-root"
        data-fleet-native-view={binding.sessionId}
        data-fleet-bridge-state="hydrating"
        style={{
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          height: '100%',
          background: PANEL_BG,
          color: TEXT,
          padding: 20,
        }}
      >
        <div
          role="status"
          aria-live="polite"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            maxWidth: 640,
            width: '100%',
            margin: '16px auto 0',
            padding: '12px 16px',
            borderRadius: 12,
            border: '1px solid ' + BORDER,
            background: CARD_BG,
            fontSize: 13,
            color: TEXT_2,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconSpinner size={14} className="dsh-fleet-spin" style={{ color: ACCENT }} />
            <AgentGlyph kind={agentKind} size={15} />
            <span>正在同步会话状态…</span>
          </span>
          <button
            type="button"
            onClick={() => void refreshBridgeBindings({ reconcile: false })}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: '1px solid ' + BORDER,
              borderRadius: 7,
              padding: '4px 9px',
              background: PANEL_BG,
              color: TEXT,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            <IconRefresh size={12} />
            <span>刷新</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-root"
      data-fleet-native-view={binding.sessionId}
      data-fleet-bridge-state={effectiveState || 'live'}
      style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', background: PANEL_BG, color: TEXT }}
    >
      {isOffline && (
        <OfflineActionBar
          sessionId={binding.sessionId}
          agentKind={agentKind}
          agentTitle={agentTitle}
          engineLabel={engineLabel}
          recovering={recovering}
          hiding={hiding}
          error={recoverError}
          onClearError={() => setRecoverError('')}
          onRecover={() => void handleRecover()}
          onHide={() => void handleHide()}
          onOpenInFleet={typeof onOpenInFleet === 'function' ? () => onOpenInFleet(binding) : null}
        />
      )}
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <SessionSurface
          pane={pane}
          frames={frames}
          screenData={screenData}
          transport={transport}
          activeTab={activeTab}
          onTabChange={handleTabChange}
          hostMode="native-chat"
          onSend={send}
          onInterrupt={() => interruptBridgedSession(sessionId)}
          onAnswer={handleAnswer}
          onApprove={handleApprove}
          onDeny={handleDeny}
          onAlwaysAllow={handleAlwaysAllow}
          onOpenFile={handleOpenFile}
          onOpenOfficialTerminal={onOpenOfficialTerminal}
          onJumpToFleet={() => onOpenInFleet?.(binding)}
          onRefresh={() => void refresh({ force: true })}
          renderTranscript={() => (
            <div
              data-native-transcript-stream="true"
              style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 880, margin: '0 auto', padding: '16px 20px 24px', background: PANEL_BG }}
            >
              {transcriptItems.map((item) => {
                if (item.type === 'session') {
                  return (
                    <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontFamily: MONO, color: TEXT_3 }}>
                      <span>session {item.sessionId}</span>
                      {item.cwd && <><span>·</span><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.cwd}</span></>}
                    </div>
                  )
                }
                if (item.type === 'thinking') {
                  return <ThinkingBlock key={item.id} item={item} onOpenFile={handleOpenFile} />
                }
                if (item.type === 'tool-group') {
                  return <ToolCallGroupBlock key={item.id} group={item} onOpenFile={handleOpenFile} />
                }
                if (item.type === 'plan') {
                  return <PlanChecklistCard key={item.id} plan={item} />
                }
                if (item.type === 'approval') {
                  if (activePendingApproval && (activePendingApproval.id === item.id || activePendingApproval.id === item.frameId)) return null
                  return <InlineApprovalRecord key={item.id} item={item} />
                }
                if (item.role === 'user') {
                  return (
                    <div key={item.id} style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <div
                        data-transcript-role="user"
                        style={{
                          maxWidth: '80%',
                          padding: '9px 14px',
                          borderRadius: 14,
                          border: '1px solid ' + ACCENT,
                          background: ELEV_BG,
                          color: TEXT,
                        }}
                      >
                        <RichMarkdown text={item.text} onOpenFile={handleOpenFile} />
                      </div>
                    </div>
                  )
                }
                return (
                  <article
                    key={item.id}
                    data-transcript-role={item.role}
                    style={{
                      width: '100%',
                      padding: '12px 16px',
                      borderRadius: 12,
                      border: '1px solid ' + BORDER,
                      background: CARD_BG,
                      color: TEXT,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: TEXT_2 }}>
                      <AgentGlyph kind={agentKind} size={14} />
                      <strong style={{ color: TEXT, fontWeight: 600 }}>{item.role === 'system' ? '系统消息' : agentTitle}</strong>
                      <span style={{ padding: '1px 6px', borderRadius: 999, background: SUBTLE_BG, color: TEXT_3, fontSize: 10.5 }}>{engineLabel}</span>
                      {item.final && (
                        <span className="dsh-fleet-num" style={{ marginLeft: 'auto', padding: '1px 7px', borderRadius: 999, background: SUBTLE_BG, color: SUCCESS, fontSize: 10.5 }}>
                          已完成{item.ms ? ` · ${formatDurationMs(item.ms)}` : ''}
                        </span>
                      )}
                    </div>
                    <RichMarkdown text={item.text} onOpenFile={handleOpenFile} />
                  </article>
                )
              })}
              {!isOffline && binding.status === 'working' && (
                <div role="status" aria-live="polite" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, color: TEXT_2, padding: '4px 2px' }}>
                  <IconSpinner size={13} className="dsh-fleet-spin" style={{ color: WORKING }} />
                  <span>{engineLabel} 正在执行并实时同步输出…</span>
                </div>
              )}
            </div>
          )}
          renderDiff={() => <GitDiffView pane={pane} transport={transport} />}
          renderComposer={() => null}
        />
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- FleetNativeComposer */

export const DEFAULT_AUTO_ACTIVATE_DELAYS = Object.freeze([0, 60, 180, 360])

const FLEET_TAB_PATTERN = /herdr\s*\/\s*acp|fleet-session/i

export function isFleetTabActiveInDom(doc = globalThis.document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false
  try {
    const selectedTabs = doc.querySelectorAll('[role="tab"][aria-selected="true"]')
    for (const tab of selectedTabs) {
      const label = `${tab.textContent || ''} ${tab.getAttribute?.('data-tab-id') || ''} ${tab.id || ''}`
      if (FLEET_TAB_PATTERN.test(label)) return true
    }
    const activeView = doc.querySelector?.('[data-fleet-native-view]')
    if (activeView) {
      const rects = typeof activeView.getClientRects === 'function' ? activeView.getClientRects() : null
      if (rects && rects.length > 0) return true
    }
  } catch { /* ignore DOM errors in non-browser envs */ }
  return false
}

export function isNonFleetTabTarget(target) {
  if (!target || typeof target.closest !== 'function') return false
  const tab = target.closest('[role="tab"], [role="tablist"] button')
  if (!tab) return false
  const label = `${tab.textContent || ''} ${tab.getAttribute?.('data-tab-id') || ''} ${tab.id || ''}`
  return !FLEET_TAB_PATTERN.test(label)
}

export function createAutoActivateGuard({
  sessionId,
  activate,
  delays = DEFAULT_AUTO_ACTIVATE_DELAYS,
  isFleetTabActive = null,
  schedule = setTimeout,
  cancelSchedule = clearTimeout,
} = {}) {
  let cancelled = false
  let userCancelled = false
  let satisfied = false
  const timers = new Set()

  const clearTimers = () => {
    for (const handle of timers) {
      try { cancelSchedule(handle) } catch { /* ignore */ }
    }
    timers.clear()
  }

  const cancelByUser = () => {
    userCancelled = true
    cancelled = true
    clearTimers()
  }

  const stop = () => {
    cancelled = true
    clearTimers()
  }

  const attempt = () => {
    if (cancelled || userCancelled || satisfied || !sessionId) {
      clearTimers()
      return false
    }
    if (typeof isFleetTabActive === 'function' && isFleetTabActive(sessionId)) {
      satisfied = true
      clearTimers()
      return false
    }
    activate?.(sessionId)
    if (typeof isFleetTabActive === 'function' && isFleetTabActive(sessionId)) {
      satisfied = true
      clearTimers()
    }
    return true
  }

  const start = () => {
    if (cancelled || userCancelled || satisfied || !sessionId) return api
    const list = Array.isArray(delays) ? delays : DEFAULT_AUTO_ACTIVATE_DELAYS
    for (const rawDelay of list) {
      if (cancelled || userCancelled || satisfied) break
      const delay = Math.max(0, Number(rawDelay) || 0)
      if (delay === 0) {
        attempt()
        if (cancelled || userCancelled || satisfied) break
      } else {
        let handle = null
        handle = schedule(() => {
          timers.delete(handle)
          attempt()
        }, delay)
        timers.add(handle)
      }
    }
    return api
  }

  const api = {
    start,
    stop,
    cancelByUser,
    isCancelled: () => cancelled,
    isUserCancelled: () => userCancelled,
    isSatisfied: () => satisfied,
    pendingCount: () => timers.size,
  }
  return api
}

function SlashCommandIcon({ icon, size = 14 }) {
  if (icon === 'diff') return <IconDiff size={size} style={{ color: ACCENT }} />
  if (icon === 'terminal') return <IconTerminal size={size} style={{ color: WORKING }} />
  if (icon === 'chat') return <IconMessage size={size} style={{ color: TEXT_2 }} />
  if (icon === 'interrupt') return <IconStop size={size} style={{ color: ERROR }} />
  if (icon === 'approve') return <IconCheckCircle size={size} style={{ color: SUCCESS }} />
  if (icon === 'clear') return <IconTrash size={size} style={{ color: TEXT_2 }} />
  return <IconTarget size={size} style={{ color: ACCENT }} />
}

function HighlightedLabel({ text, query }) {
  const segments = splitMentionMatch(text, query)
  return (
    <>
      {segments.map((seg, idx) => (
        seg.match
          ? <mark key={idx} style={{ background: SUBTLE_BG, color: ACCENT, fontWeight: 600, borderRadius: 3, padding: '0 1px' }}>{seg.text}</mark>
          : <span key={idx}>{seg.text}</span>
      ))}
    </>
  )
}

export function BridgeRuntimeSelector({
  bridgedSessionId,
  binding,
  open = false,
  onOpenChange,
  onNotice,
  onError,
  onOpenSession,
  onSetAcpConfig = setBridgedAcpConfig,
  onStartNativeDsh = requestBridgeStartNativeDsh,
  apiClient,
}) {
  const [modelFilter, setModelFilter] = useState('')
  const [busyTarget, setBusyTarget] = useState(null)
  const [configError, setConfigError] = useState('')
  const wrapRef = useRef(null)

  const isAcp = binding?.engine === 'acp'
  const agentKind = binding?.agentKind || binding?.pane?.agent?.kind || binding?.engine || 'default'
  const runtimeOpts = useMemo(
    () => (isAcp ? extractRuntimeOptions(binding?.pane?.runtime) : extractRuntimeOptions(null)),
    [isAcp, binding?.pane?.runtime],
  )

  useEffect(() => {
    if (!open) {
      setModelFilter('')
      setConfigError('')
    }
  }, [open, bridgedSessionId])

  useEffect(() => {
    if (!open) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (event) => {
      if (wrapRef.current && wrapRef.current.contains(event.target)) return
      onOpenChange?.(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onOpenChange?.(false)
      }
    }
    doc.addEventListener?.('pointerdown', onPointerDown, true)
    doc.addEventListener?.('keydown', onKeyDown, true)
    return () => {
      doc.removeEventListener?.('pointerdown', onPointerDown, true)
      doc.removeEventListener?.('keydown', onKeyDown, true)
    }
  }, [open, onOpenChange])

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase()
    if (!q) return runtimeOpts.modelOptions
    return runtimeOpts.modelOptions.filter((opt) => (
      opt.label.toLowerCase().includes(q)
      || opt.value.toLowerCase().includes(q)
      || (opt.group && opt.group.toLowerCase().includes(q))
      || (opt.description && opt.description.toLowerCase().includes(q))
    ))
  }, [runtimeOpts.modelOptions, modelFilter])

  const groupedModels = useMemo(() => {
    const hasGroups = filteredModels.some((opt) => Boolean(opt.group))
    if (!hasGroups) return [{ group: '', items: filteredModels }]
    const map = new Map()
    for (const opt of filteredModels) {
      const key = opt.group || '其他'
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(opt)
    }
    return [...map.entries()].map(([group, items]) => ({ group, items }))
  }, [filteredModels])

  const handleSelectMode = async (opt) => {
    if (!opt || busyTarget) return
    setBusyTarget(`mode:${opt.value}`)
    setConfigError('')
    try {
      const payload = runtimeOpts.modeConfigId
        ? { configId: runtimeOpts.modeConfigId, value: opt.value }
        : { modeId: opt.value }
      const res = await onSetAcpConfig(bridgedSessionId, payload)
      if (!res || res.ok === false) {
        setConfigError(String(res?.message || res?.reason || '切换模式失败'))
        return
      }
      onNotice?.(`已切换模式为 ${opt.label}`)
    } catch (error) {
      setConfigError(String(error?.message || error || '切换模式失败'))
    } finally {
      setBusyTarget(null)
    }
  }

  const handleSelectModel = async (opt) => {
    if (!opt || busyTarget) return
    setBusyTarget(`model:${opt.value}`)
    setConfigError('')
    try {
      const payload = runtimeOpts.modelConfigId
        ? { configId: runtimeOpts.modelConfigId, value: opt.value }
        : { modelId: opt.value }
      const res = await onSetAcpConfig(bridgedSessionId, payload)
      if (!res || res.ok === false) {
        setConfigError(String(res?.message || res?.reason || '切换模型失败'))
        return
      }
      onNotice?.(`已切换模型为 ${opt.label}`)
      onOpenChange?.(false)
    } catch (error) {
      setConfigError(String(error?.message || error || '切换模型失败'))
    } finally {
      setBusyTarget(null)
    }
  }

  const triggerLabel = isAcp
    ? (runtimeOpts.currentModelLabel || binding?.title || (agentKind === 'default' ? 'ACP' : agentKind))
    : (agentKind === 'default' ? 'herdr' : agentKind)
  const triggerMode = isAcp ? runtimeOpts.currentModeLabel : ''
  const targetCwd = binding?.cwd || binding?.workspacePath || binding?.pane?.cwd || ''

  return (
    <div ref={wrapRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        type="button"
        data-fleet-runtime-trigger="true"
        className={'dsh-fleet-bridge-runtime-btn' + (open ? ' is-open' : '')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={isAcp ? [triggerLabel, triggerMode].filter(Boolean).join(' · ') : `Herdr · ${triggerLabel}`}
        onClick={() => onOpenChange?.(!open)}
      >
        <AgentGlyph kind={agentKind} size={13} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{triggerLabel}</span>
        {triggerMode && (
          <span style={{ padding: '1px 5px', borderRadius: 4, background: SUBTLE_BG, color: TEXT_2, fontSize: 10.5, flexShrink: 0 }}>
            {triggerMode}
          </span>
        )}
        {busyTarget
          ? <IconSpinner size={11} className="dsh-fleet-spin" style={{ color: ACCENT, flexShrink: 0 }} />
          : <IconChevronDown size={11} style={{ color: TEXT_3, flexShrink: 0 }} />}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="模型、模式与运行引擎"
          data-fleet-runtime-menu="true"
          className="dsh-fleet-bridge-runtime-menu"
        >
          {configError && (
            <div
              role="alert"
              data-fleet-runtime-error="true"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                margin: '4px 4px 6px',
                padding: '6px 9px',
                borderRadius: 8,
                border: '1px solid ' + ERROR,
                background: ELEV_BG,
                color: TEXT,
                fontSize: 12,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <IconAlert size={12} style={{ color: ERROR, flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{configError}</span>
              </span>
              <button
                type="button"
                aria-label="关闭配置错误提示"
                onClick={() => setConfigError('')}
                style={{ border: 0, background: 'transparent', color: TEXT_2, cursor: 'pointer', display: 'inline-flex', padding: 2, flexShrink: 0 }}
              >
                <IconClose size={11} />
              </button>
            </div>
          )}

          {isAcp ? (
            <>
              {runtimeOpts.modeOptions.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 2px 6px' }} data-fleet-acp-modes="true">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 6px', fontSize: 11, fontWeight: 500, color: TEXT_3 }}>模式</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '0 4px' }} role="group" aria-label="ACP 模式">
                    {runtimeOpts.modeOptions.map((opt) => {
                      const active = opt.value === runtimeOpts.currentModeId
                        || (!runtimeOpts.currentModeId && opt.label === runtimeOpts.currentModeLabel)
                      const itemBusy = busyTarget === `mode:${opt.value}`
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          data-fleet-acp-mode={opt.value}
                          disabled={Boolean(busyTarget)}
                          className={'fl-br-p' + (active ? ' is-active' : '')}
                          title={opt.description || opt.label}
                          onClick={() => void handleSelectMode(opt)}
                        >
                          {itemBusy && <IconSpinner size={10} className="dsh-fleet-spin" />}
                          <span>{opt.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {runtimeOpts.modelOptions.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 2px 6px' }} data-fleet-acp-models="true">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 6px', fontSize: 11, fontWeight: 500, color: TEXT_3 }}>
                    <span>模型</span>
                    {runtimeOpts.modelOptions.length > 8 && (
                      <span className="dsh-fleet-num">{filteredModels.length}/{runtimeOpts.modelOptions.length}</span>
                    )}
                  </div>
                  {runtimeOpts.modelOptions.length > 8 && (
                    <input
                      type="text"
                      value={modelFilter}
                      onChange={(event) => setModelFilter(event.target.value)}
                      placeholder="筛选模型…"
                      aria-label="筛选模型"
                      className="fl-br-q"
                      style={{
                        width: 'calc(100% - 8px)',
                        margin: '0 4px 4px',
                        padding: '5px 8px',
                        border: '1px solid ' + BORDER,
                        borderRadius: 7,
                        background: INPUT_BG,
                        color: TEXT,
                        font: 'inherit',
                        fontSize: 12,
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  )}
                  <div style={{ maxHeight: 190, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 }} role="group" aria-label="ACP 模型">
                    {filteredModels.length === 0 ? (
                      <div style={{ padding: '8px', fontSize: 11.5, color: TEXT_3 }}>未找到匹配模型</div>
                    ) : (
                      groupedModels.map((bucket) => (
                        <div key={bucket.group || '__flat'}>
                          {bucket.group && (
                            <div style={{ padding: '5px 8px 2px', fontSize: 10.5, fontWeight: 600, color: TEXT_3 }}>{bucket.group}</div>
                          )}
                          {bucket.items.map((opt) => {
                            const active = opt.value === runtimeOpts.currentModelId
                              || (!runtimeOpts.currentModelId && opt.label === runtimeOpts.currentModelLabel)
                            const itemBusy = busyTarget === `model:${opt.value}`
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                data-fleet-acp-model={opt.value}
                                disabled={Boolean(busyTarget)}
                                className={'fl-br-r' + (active ? ' is-active' : '')}
                                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, textAlign: 'left' }}
                                title={opt.description || opt.value}
                                onClick={() => void handleSelectModel(opt)}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>{opt.label}</span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                                  {itemBusy ? (
                                    <IconSpinner size={12} className="dsh-fleet-spin" style={{ color: ACCENT }} />
                                  ) : active ? (
                                    <IconCheck size={13} style={{ color: ACCENT }} />
                                  ) : null}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div style={{ padding: '6px 8px 4px', fontSize: 11, color: TEXT_3 }}>
              Herdr TUI 托管会话 · 可切换或新开其他运行引擎
            </div>
          )}

          <FleetModelEngineOptions
            sessionId={bridgedSessionId}
            cwd={targetCwd}
            isBridged
            dismiss={() => onOpenChange?.(false)}
            reportFailure={(msg) => onError?.(String(msg || '切换运行引擎失败'))}
            onOpenedSession={(nextSid, res) => {
              if (typeof onOpenSession === 'function') onOpenSession(nextSid, res)
              else requestBridgeOpenSession(nextSid)
            }}
            onSelectNativeDsh={(cwdArg) => {
              onStartNativeDsh(cwdArg)
            }}
            apiClient={apiClient}
          />
        </div>
      )}
    </div>
  )
}

export function FleetNativeComposer({
  matched,
  sessionId,
  onOpenOfficialTerminal,
  onActivateFleetView,
  onOpenInFleet,
  onOpenSession,
  onSendPrompt = sendBridgedPrompt,
  onSetAcpConfig = setBridgedAcpConfig,
  onStartNativeDsh = requestBridgeStartNativeDsh,
  apiClient,
}) {
  useEffect(() => { ensureFleetStyles() }, [])
  const targetSessionId = sessionId ?? matched?.sessionId ?? ''
  const descriptor = useBridgeSessionDescriptor(targetSessionId)
  const binding = descriptor ?? matched
  const bridgedSessionId = targetSessionId || binding?.sessionId || ''
  const effectiveState = useEffectiveBridgeState(
    bridgedSessionId,
    binding?.bridgeState ?? (binding ? 'live' : null),
  )
  const activePanes = useBridgeActivePanes()

  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [runtimeMenuOpen, setRuntimeMenuOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [slashTrigger, setSlashTrigger] = useState(null)
  const [mentionTrigger, setMentionTrigger] = useState(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [workspaceFiles, setWorkspaceFiles] = useState([])
  const [filesLoading, setFilesLoading] = useState(false)
  const [notice, setNotice] = useState('')
  const [recovering, setRecovering] = useState(false)
  const [hiding, setHiding] = useState(false)
  const [recoverError, setRecoverError] = useState('')

  const textareaRef = useRef(null)
  const cardRef = useRef(null)
  const noticeTimerRef = useRef(null)

  useEffect(() => {
    setRecoverError('')
    setSendError('')
    setRuntimeMenuOpen(false)
  }, [bridgedSessionId, effectiveState])

  useEffect(() => {
    if (!bridgedSessionId || !binding) return undefined
    const doc = globalThis.document
    const guard = createAutoActivateGuard({
      sessionId: bridgedSessionId,
      activate: (id) => onActivateFleetView?.(id),
      delays: DEFAULT_AUTO_ACTIVATE_DELAYS,
      isFleetTabActive: () => isFleetTabActiveInDom(doc),
    })
    const onPointerDown = (event) => {
      if (isNonFleetTabTarget(event?.target)) {
        guard.cancelByUser()
      }
    }
    doc?.addEventListener?.('pointerdown', onPointerDown, true)
    guard.start()
    return () => {
      guard.stop()
      doc?.removeEventListener?.('pointerdown', onPointerDown, true)
    }
  }, [bridgedSessionId, Boolean(binding)])

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
  }, [])

  const flashNotice = useCallback((msg) => {
    setNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setNotice(''), 2000)
  }, [])

  // Auto-grow inner borderless textarea cleanly between 32px and 140px
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const nextHeight = Math.max(32, Math.min(el.scrollHeight || 32, 140))
    el.style.height = `${nextHeight}px`
  }, [value])

  const slashOpen = slashTrigger !== null
  const mentionOpen = !slashOpen && mentionTrigger !== null
  const popoverOpen = slashOpen || mentionOpen
  const mentionQuery = mentionTrigger?.query ?? ''
  const slashQuery = slashTrigger?.query ?? ''

  // Fetch workspace files via SDK (`api.files`) inside `fleet-bridge-store.js`
  useEffect(() => {
    if (!mentionOpen || !bridgedSessionId || effectiveState !== 'live') return undefined
    let cancelled = false
    setFilesLoading(true)
    const timer = setTimeout(async () => {
      try {
        const res = await listBridgeFiles(bridgedSessionId, mentionQuery)
        if (!cancelled) {
          setWorkspaceFiles(Array.isArray(res?.files) ? res.files : [])
        }
      } catch {
        if (!cancelled) setWorkspaceFiles([])
      } finally {
        if (!cancelled) setFilesLoading(false)
      }
    }, 40)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [mentionOpen, mentionQuery, bridgedSessionId, effectiveState])

  // Dismiss popover on outside pointerdown
  useEffect(() => {
    if (!popoverOpen) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (ev) => {
      if (cardRef.current && cardRef.current.contains(ev.target)) return
      setSlashTrigger(null)
      setMentionTrigger(null)
    }
    doc.addEventListener('pointerdown', onPointerDown, true)
    return () => doc.removeEventListener('pointerdown', onPointerDown, true)
  }, [popoverOpen])

  const slashItems = useMemo(
    () => (slashOpen ? filterNativeSlashCommands(slashQuery) : []),
    [slashOpen, slashQuery],
  )

  const mentionData = useMemo(
    () => (mentionOpen
      ? buildNativeMentionItems({
        files: workspaceFiles,
        panes: activePanes,
        currentPaneId: binding?.paneId ?? bridgedSessionId,
        query: mentionQuery,
      })
      : { files: [], agents: [], items: [] }),
    [mentionOpen, workspaceFiles, activePanes, binding?.paneId, bridgedSessionId, mentionQuery],
  )

  const popoverItems = slashOpen ? slashItems : mentionData.items

  useEffect(() => {
    if (popoverItems.length === 0) setActiveIndex(0)
    else if (activeIndex >= popoverItems.length) setActiveIndex(0)
  }, [popoverItems.length, activeIndex])

  if (!binding) return null

  const engineLabel = binding.engine === 'acp' ? 'ACP' : 'Herdr'
  const agentKind = binding.agentKind || binding.pane?.agent?.kind || binding.engine || 'default'

  const handleComposerRecover = async () => {
    if (!bridgedSessionId || recovering) return
    setRecovering(true)
    setRecoverError('')
    try {
      const res = await resumeBridgedSession(bridgedSessionId, { descriptor: binding })
      if (!res || res.ok === false) {
        setRecoverError(String(res?.message || res?.reason || '恢复会话失败'))
        return
      }
      if (res.sessionId && res.sessionId !== bridgedSessionId) {
        if (typeof onOpenSession === 'function') onOpenSession(res.sessionId, res)
        else requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      setRecoverError(String(error?.message || error || '恢复会话失败'))
    } finally {
      setRecovering(false)
    }
  }

  const handleComposerHide = async () => {
    if (!bridgedSessionId || hiding) return
    setHiding(true)
    try {
      await hideBridgedSession(bridgedSessionId)
    } finally {
      setHiding(false)
    }
  }

  if (effectiveState === 'hydrating') {
    return (
      <div
        className="dsh-fleet-root"
        data-fleet-native-composer={bridgedSessionId}
        data-fleet-bridge-state="hydrating"
        style={{ height: 'auto', overflow: 'visible', padding: '10px 16px 12px', borderTop: '1px solid ' + BORDER, background: PANEL_BG, color: TEXT }}
      >
        <div
          role="status"
          aria-live="polite"
          style={{
            maxWidth: 880,
            width: '100%',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 14px',
            borderRadius: 12,
            border: '1px solid ' + BORDER,
            background: INPUT_BG,
            fontSize: 12.5,
            color: TEXT_2,
          }}
        >
          <IconSpinner size={13} className="dsh-fleet-spin" style={{ color: ACCENT }} />
          <AgentGlyph kind={agentKind} size={14} />
          <span>正在同步会话状态…</span>
        </div>
      </div>
    )
  }

  if (effectiveState === 'offline') {
    return (
      <div
        className="dsh-fleet-root"
        data-fleet-native-composer={bridgedSessionId}
        data-fleet-bridge-state="offline"
        style={{ height: 'auto', overflow: 'visible', padding: '10px 16px 12px', borderTop: '1px solid ' + BORDER, background: PANEL_BG, color: TEXT }}
      >
        <div
          style={{
            maxWidth: 880,
            width: '100%',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 12,
            border: '1px solid ' + BORDER,
            background: INPUT_BG,
            fontSize: 12.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 220px' }}>
            <IconWifiOff size={14} style={{ color: BLOCKED }} />
            <AgentGlyph kind={agentKind} size={14} />
            <span style={{ color: TEXT, fontWeight: 500 }}>{engineLabel} 会话已离线</span>
            <span style={{ color: recoverError ? BLOCKED : TEXT_3, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {recoverError || '历史只读，恢复后可继续对话'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              data-fleet-composer-action="recover"
              disabled={recovering || hiding}
              onClick={() => void handleComposerRecover()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                border: 0,
                borderRadius: 8,
                padding: '6px 12px',
                background: ACCENT,
                color: '#fff',
                fontSize: 12,
                fontWeight: 500,
                cursor: recovering || hiding ? 'default' : 'pointer',
                opacity: recovering || hiding ? 0.55 : 1,
              }}
            >
              {recovering ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconHistory size={12} />}
              <span>{recovering ? '恢复中…' : '重新拉起 / 恢复会话'}</span>
            </button>
            <button
              type="button"
              data-fleet-composer-action="hide"
              disabled={recovering || hiding}
              onClick={() => void handleComposerHide()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                border: '1px solid ' + BORDER,
                borderRadius: 8,
                padding: '6px 10px',
                background: PANEL_BG,
                color: TEXT,
                fontSize: 12,
                fontWeight: 500,
                cursor: recovering || hiding ? 'default' : 'pointer',
                opacity: recovering || hiding ? 0.55 : 1,
              }}
            >
              <IconTrash size={12} />
              <span>{hiding ? '移出中…' : '从侧栏移出'}</span>
            </button>
          </div>
        </div>
      </div>
    )
  }

  const focusCursor = (pos) => {
    const raf = globalThis.requestAnimationFrame ?? ((cb) => setTimeout(cb, 0))
    raf(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      if (typeof pos === 'number') {
        try { el.setSelectionRange(pos, pos) } catch { /* ignore */ }
      }
    })
  }

  const updateTriggers = (nextVal, cursorPos) => {
    const nextSlash = detectSlashTrigger(nextVal, cursorPos)
    if (nextSlash) {
      setSlashTrigger(nextSlash)
      setMentionTrigger(null)
      setActiveIndex(0)
      return
    }
    setSlashTrigger(null)
    const nextMention = detectMentionTrigger(nextVal, cursorPos)
    setMentionTrigger(nextMention)
    if (nextMention) setActiveIndex(0)
  }

  const slashActions = {
    setTab: (tab) => {
      setBridgeActiveTab(bridgedSessionId, tab)
      flashNotice(tab === 'diff' ? '已切换到 Diff 视图' : tab === 'terminal' ? '已切换到真终端' : '已切换到对话视图')
    },
    interrupt: () => {
      void interruptBridgedSession(bridgedSessionId)
      flashNotice('已发送中断信号')
    },
    approve: () => {
      void respondBridgedApproval(bridgedSessionId, 'approve')
      flashNotice('已发送批准响应')
    },
    clear: () => {
      setValue('')
      flashNotice('已清空草稿')
    },
    locateInFleet: () => {
      if (typeof onOpenInFleet === 'function') onOpenInFleet(binding)
      else requestBridgeOpenInFleet(bridgedSessionId)
    },
  }

  const handleSelectSlash = (item) => {
    if (!item) return
    const trigger = slashTrigger
    setSlashTrigger(null)
    if (trigger) {
      const before = value.slice(0, trigger.start)
      const after = value.slice(trigger.end)
      setValue(`${before}${after}`.trimStart())
    }
    dispatchNativeSlashCommand(item, slashActions)
    focusCursor()
  }

  const handleSelectMention = (item) => {
    if (!item) return
    const { text: nextText, cursor } = insertMentionToken(value, mentionTrigger, item.token)
    setValue(nextText)
    setMentionTrigger(null)
    focusCursor(cursor)
  }

  const openQuickTrigger = (sigil) => {
    setRuntimeMenuOpen(false)
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? value.length
    if (sigil === '/' && slashOpen) {
      setSlashTrigger(null)
      return
    }
    if (sigil === '@' && mentionOpen) {
      setMentionTrigger(null)
      return
    }
    if (sigil === '/') {
      if (value.trim() === '') {
        setValue('/')
        updateTriggers('/', 1)
        focusCursor(1)
      } else {
        setSlashTrigger({ start: cursor, end: cursor, query: '' })
        setMentionTrigger(null)
        setActiveIndex(0)
        focusCursor(cursor)
      }
      return
    }
    const before = value.slice(0, cursor)
    const after = value.slice(cursor)
    const needsPrefixSpace = before.length > 0 && !/[\s([（，、]$/.test(before)
    const inserted = `${needsPrefixSpace ? ' ' : ''}@`
    const nextVal = `${before}${inserted}${after}`
    const nextCursor = before.length + inserted.length
    setValue(nextVal)
    updateTriggers(nextVal, nextCursor)
    focusCursor(nextCursor)
  }

  const submit = async () => {
    const text = value.trim()
    if (!text || sending) return
    if (/^\/[a-z-]+$/i.test(text)) {
      const dispatched = dispatchNativeSlashCommand(text, slashActions)
      if (dispatched.handled) {
        setValue('')
        setSlashTrigger(null)
        return
      }
    }
    setSending(true)
    setSendError('')
    setSlashTrigger(null)
    setMentionTrigger(null)
    setRuntimeMenuOpen(false)
    try {
      const res = await onSendPrompt(bridgedSessionId, text)
      if (res && res.ok !== false) {
        setValue('')
      } else {
        setSendError(String(res?.message || res?.reason || '发送失败，请重试'))
      }
    } catch (error) {
      setSendError(String(error?.message || error || '发送失败，请重试'))
    } finally {
      setSending(false)
    }
  }

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && runtimeMenuOpen) {
      event.preventDefault()
      setRuntimeMenuOpen(false)
      return
    }
    if (popoverOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (popoverItems.length > 0) setActiveIndex((idx) => (idx + 1) % popoverItems.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (popoverItems.length > 0) setActiveIndex((idx) => (idx - 1 + popoverItems.length) % popoverItems.length)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashTrigger(null)
        setMentionTrigger(null)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) || event.key === 'Tab') {
        if (popoverItems.length > 0) {
          event.preventDefault()
          const chosen = popoverItems[activeIndex] ?? popoverItems[0]
          if (slashOpen) handleSelectSlash(chosen)
          else handleSelectMention(chosen)
          return
        }
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  }

  const iconBtnStyle = (active = false) => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: '1px solid ' + (active ? ACCENT : BORDER),
    borderRadius: 8,
    width: 28,
    height: 28,
    background: active ? SUBTLE_BG : PANEL_BG,
    color: active ? ACCENT : TEXT,
    cursor: 'pointer',
  })

  return (
    <div
      className="dsh-fleet-root"
      data-fleet-native-composer={bridgedSessionId}
      data-fleet-bridge-state="live"
      style={{ height: 'auto', overflow: 'visible', padding: '10px 16px 12px', borderTop: '1px solid ' + BORDER, background: PANEL_BG, color: TEXT }}
    >
      <div
        ref={cardRef}
        style={{
          position: 'relative',
          maxWidth: 880,
          width: '100%',
          margin: '0 auto',
          border: '1px solid ' + (focused ? ACCENT : BORDER),
          borderRadius: 14,
          background: INPUT_BG,
          padding: '8px 10px',
          boxShadow: '0 2px 10px rgba(0, 0, 0, 0.06)',
        }}
      >
        {popoverOpen && (
          <div
            role="listbox"
            aria-label={slashOpen ? '快捷斜杠命令' : '引用工作区文件或 Agent'}
            data-native-composer-popover={slashOpen ? 'slash' : 'mention'}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 'calc(100% + 6px)',
              width: '100%',
              zIndex: 60,
              background: POPOVER_BG,
              border: '1px solid ' + BORDER,
              borderRadius: 12,
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.16)',
              overflow: 'hidden',
              color: TEXT,
            }}
          >
            <div style={{ maxHeight: 280, overflowY: 'auto', padding: 6 }}>
              {slashOpen ? (
                <>
                  <div style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, color: TEXT_3 }}>会话控制指令</div>
                  {slashItems.length === 0 ? (
                    <div style={{ padding: '10px 8px', fontSize: 12, color: TEXT_3 }}>未找到匹配的斜杠指令</div>
                  ) : (
                    slashItems.map((item, idx) => {
                      const selected = idx === activeIndex
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseMove={() => setActiveIndex(idx)}
                          onClick={() => handleSelectSlash(item)}
                          style={{
                            width: '100%',
                            height: 34,
                            padding: '0 8px',
                            border: 0,
                            borderRadius: 8,
                            background: selected ? HOVER_BG : 'transparent',
                            color: TEXT,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontSize: 12.5,
                          }}
                        >
                          <SlashCommandIcon icon={item.icon} size={14} />
                          <span style={{ fontFamily: MONO, fontWeight: 600, flexShrink: 0 }}>{item.label}</span>
                          <span style={{ color: TEXT_2, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' }}>
                            {item.description}
                          </span>
                          {item.shortcut && (
                            <span style={{ fontFamily: MONO, fontSize: 10.5, padding: '1px 6px', borderRadius: 5, background: SUBTLE_BG, color: TEXT_3, flexShrink: 0 }}>
                              {item.shortcut}
                            </span>
                          )}
                        </button>
                      )
                    })
                  )}
                </>
              ) : (
                <>
                  {mentionData.files.length > 0 && (
                    <div style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, color: TEXT_3 }}>工作区文件</div>
                  )}
                  {mentionData.files.map((item, idx) => {
                    const selected = idx === activeIndex
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseMove={() => setActiveIndex(idx)}
                        onClick={() => handleSelectMention(item)}
                        style={{
                          width: '100%',
                          height: 34,
                          padding: '0 8px',
                          border: 0,
                          borderRadius: 8,
                          background: selected ? HOVER_BG : 'transparent',
                          color: TEXT,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontSize: 12.5,
                        }}
                      >
                        <FileTypeIcon path={item.path} size={14} />
                        <span style={{ fontFamily: MONO, fontWeight: 500, flexShrink: 0 }}>
                          <HighlightedLabel text={item.label} query={mentionQuery} />
                        </span>
                        <span style={{ color: TEXT_3, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' }}>
                          {item.detail}
                        </span>
                        {item.modified && (
                          <span style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 999, background: SUBTLE_BG, color: BLOCKED, flexShrink: 0 }}>
                            已改
                          </span>
                        )}
                      </button>
                    )
                  })}
                  {mentionData.agents.length > 0 && (
                    <div style={{ padding: '6px 8px 4px', fontSize: 11, fontWeight: 600, color: TEXT_3 }}>Fleet Agents</div>
                  )}
                  {mentionData.agents.map((item, idx) => {
                    const flatIdx = mentionData.files.length + idx
                    const selected = flatIdx === activeIndex
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseMove={() => setActiveIndex(flatIdx)}
                        onClick={() => handleSelectMention(item)}
                        style={{
                          width: '100%',
                          height: 34,
                          padding: '0 8px',
                          border: 0,
                          borderRadius: 8,
                          background: selected ? HOVER_BG : 'transparent',
                          color: TEXT,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontSize: 12.5,
                        }}
                      >
                        <AgentGlyph kind={item.agentKind} isBot={item.isBot} isRemote={item.isRemote} size={14} />
                        <span style={{ fontWeight: 500, flexShrink: 0 }}>
                          <HighlightedLabel text={item.label} query={mentionQuery} />
                        </span>
                        <span style={{ fontFamily: MONO, fontSize: 11, color: TEXT_3, flexShrink: 0 }}>{item.alias}</span>
                        <span style={{ color: TEXT_2, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto', textAlign: 'right' }}>
                          {item.detail}
                        </span>
                      </button>
                    )
                  })}
                  {popoverItems.length === 0 && (
                    <div style={{ padding: '10px 8px', fontSize: 12, color: TEXT_3 }}>
                      {filesLoading ? '正在索引工作区文件…' : '暂无匹配的工作区文件或活跃 Agent'}
                    </div>
                  )}
                </>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '5px 10px', borderTop: '1px solid ' + BORDER, background: ELEV_BG, fontSize: 11, color: TEXT_3 }}>
              <span>↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
              <span>{slashOpen ? '/ 命令' : '@ 文件与 Agent'}</span>
            </div>
          </div>
        )}

        {sendError && (
          <div
            role="alert"
            data-fleet-send-error="true"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 6,
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid ' + ERROR,
              background: ELEV_BG,
              color: TEXT,
              fontSize: 12,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <IconAlert size={13} style={{ color: ERROR, flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{sendError}</span>
            </span>
            <button
              type="button"
              aria-label="关闭发送错误提示"
              onClick={() => setSendError('')}
              style={{ border: 0, background: 'transparent', color: TEXT_2, cursor: 'pointer', display: 'inline-flex', padding: 2, flexShrink: 0 }}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={value}
          rows={1}
          aria-label="发送到桥接会话"
          aria-expanded={popoverOpen}
          aria-autocomplete="list"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => {
            const nextVal = event.target.value
            setValue(nextVal)
            if (sendError) setSendError('')
            updateTriggers(nextVal, event.target.selectionStart ?? nextVal.length)
          }}
          onSelect={(event) => {
            updateTriggers(event.target.value, event.target.selectionStart ?? event.target.value.length)
          }}
          onKeyDown={handleKeyDown}
          placeholder={binding.engine === 'acp' ? '发送到 ACP 会话… 输入 / 命令或 @ 引用文件与 Agent' : '发送到 Herdr 会话… 输入 / 命令或 @ 引用文件与 Agent'}
          style={{
            width: '100%',
            resize: 'none',
            minHeight: 32,
            maxHeight: 140,
            border: 0,
            outline: 'none',
            background: 'transparent',
            color: TEXT,
            font: 'inherit',
            fontSize: 13,
            lineHeight: 1.5,
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <button
              type="button"
              aria-label="插入斜杠命令"
              title="斜杠命令 (/)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => openQuickTrigger('/')}
              style={iconBtnStyle(slashOpen)}
            >
              <IconSlash size={13} />
            </button>
            <button
              type="button"
              aria-label="引用文件或 Agent"
              title="引用工作区文件或 Agent (@)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => openQuickTrigger('@')}
              style={iconBtnStyle(mentionOpen)}
            >
              <IconAt size={13} />
            </button>
            <span style={{ fontSize: 11, color: notice ? ACCENT : TEXT_3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {notice || `⌘↵ 发送 · 输入直接进入 ${engineLabel}`}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              aria-label="中断会话"
              title="中断会话 (/interrupt)"
              onClick={() => {
                void interruptBridgedSession(bridgedSessionId)
                flashNotice('已发送中断信号')
              }}
              style={iconBtnStyle(false)}
            >
              <IconStop size={12} />
            </button>
            <button
              type="button"
              aria-label="打开真终端"
              title="打开官方终端"
              onClick={() => onOpenOfficialTerminal?.(binding)}
              style={iconBtnStyle(false)}
            >
              <IconTerminal size={13} />
            </button>
            <BridgeRuntimeSelector
              bridgedSessionId={bridgedSessionId}
              binding={binding}
              open={runtimeMenuOpen}
              onOpenChange={(nextOpen) => {
                setRuntimeMenuOpen(Boolean(nextOpen))
                if (nextOpen) {
                  setSlashTrigger(null)
                  setMentionTrigger(null)
                }
              }}
              onNotice={flashNotice}
              onError={(msg) => setSendError(String(msg || '操作失败'))}
              onOpenSession={onOpenSession}
              onSetAcpConfig={onSetAcpConfig}
              onStartNativeDsh={onStartNativeDsh}
              apiClient={apiClient}
            />
            <button
              type="button"
              disabled={sending || !value.trim()}
              onClick={() => void submit()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                border: 0,
                borderRadius: 8,
                padding: '6px 13px',
                background: ACCENT,
                color: '#fff',
                fontSize: 12,
                fontWeight: 500,
                cursor: sending || !value.trim() ? 'default' : 'pointer',
                opacity: sending || !value.trim() ? 0.5 : 1,
              }}
            >
              {sending ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconArrowUp size={12} />}
              <span>{sending ? '发送中…' : '发送'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
