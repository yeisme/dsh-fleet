/**
 * V6 3-Layer Engineering Guardrails & GitHub CI/CD Panel (`GatesPanel`):
 *  1. 事前约束提示词 & 静态 Diff 护栏
 *     - Project rules (`AGENTS.md`, `CLAUDE.md`, `.dsh-fleet.json`, `.cursorrules`)
 *     - 6 toggleable preset constraint chips + custom rules + `autoGateOnDone` toggle
 *     - 1-click「将已选约束注入对话」(`onSendPrompt`) &「静态 Diff 护栏体检」(`POST /plugin/fleet/guardrails/audit`)
 *  2. 事中本地质量门禁流水线
 *     - Visualizes `pane.checks` (steps timeline, status pills, proportional duration bars,
 *       expandable failure excerpt), Run Gate trigger, & 1-click「将失败日志转修复提示词」
 *  3. 事后 CI/CD 联防（GitHub Actions / PR Checks）
 *     - Loads `GET /plugin/fleet/cicd?pane=...`
 *     - PR status card (`#num`, title, `reviewDecision`, `mergeable`, check rollup bar, external link)
 *     - Local workflow YAML badges + Workflow Runs waterfall list
 *     - Failed runs: 1-click「拉取失败日志并交 Agent 修复」& RiskConfirmation-gated「重跑失败 Job」
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconActivity,
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconCopy,
  IconExternal,
  IconFile,
  IconGitBranch,
  IconGitCommit,
  IconLink,
  IconMessage,
  IconPlay,
  IconRefresh,
  IconShield,
  IconSpinner,
} from './icons.jsx'

export const GUARDRAIL_FALLBACK_PRESETS = Object.freeze([
  {
    id: 'test-first',
    title: '测试先行与全量验证',
    category: '质量',
    description: '修改前先明确验收用例，交付前必须运行相关单元测试与构建校验。',
    promptSnippet: '为每个新增或修改的行为补充自动化单元测试，并在汇报前运行完整相关测试确保全部通过。',
    enabledByDefault: true,
  },
  {
    id: 'minimal-diff',
    title: '最小变更边界',
    category: '范围',
    description: '严禁顺手重构无关文件，保持变更聚焦、可读且易于回滚。',
    promptSnippet: '严格控制改动范围，仅修改与当前任务直接相关的代码行，不做无关格式化或越界重构。',
    enabledByDefault: true,
  },
  {
    id: 'security-hygiene',
    title: '零密钥与敏感路径泄露',
    category: '安全',
    description: '严禁提交 API Key、私钥、内网私有地址或本机个人主目录绝对路径。',
    promptSnippet: '严禁在代码、测试或注释中硬编码密钥、Token、私有内网 IP 或个人主目录路径；子进程调用必须 shell: false。',
    enabledByDefault: true,
  },
  {
    id: 'strict-contract',
    title: '向后兼容与契约守护',
    category: '契约',
    description: '不破坏既有 API 导出与 Schema 契约，扩展字段默认可选。',
    promptSnippet: '保持现有公开接口、导出签名和 Schema 100% 向后兼容；新增字段必须为可选并提供安全默认值。',
    enabledByDefault: false,
  },
  {
    id: 'no-destructive-git',
    title: '禁止危险 Git 操作',
    category: '安全',
    description: '禁止 force-push、hard reset 或跳过 pre-commit 钩子提交。',
    promptSnippet: '禁止执行 git push --force、git reset --hard 或 --no-verify 跳过钩子；任何破坏性操作必须先征求确认。',
    enabledByDefault: false,
  },
  {
    id: 'ui-dsh-standards',
    title: 'DSH 视觉与双主题规范',
    category: '界面',
    description: '遵循 DSH 官方语义令牌、零 UI Emoji、Light 与 Quartz Dark 双主题高对比度。',
    promptSnippet: 'UI 样式严格使用 DSH 语义 CSS 变量令牌，确保浅色与 Quartz Dark 双主题清晰可读，界面中不使用 Emoji 图标。',
    enabledByDefault: false,
  },
])

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const s = ms / 1000
  if (s < 60) return `${s >= 10 ? Math.round(s) : s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  const rem = Math.round(s % 60)
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`
}

function formatAgeFromIso(isoOrMs) {
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(String(isoOrMs || ''))
  if (!Number.isFinite(ts) || ts <= 0) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`
  return `${Math.floor(diffSec / 86_400)} 天前`
}

function normalizeCustomRule(rule, idx) {
  if (typeof rule === 'string') {
    return { id: `custom-${idx}`, text: rule }
  }
  return {
    id: rule?.id || `custom-${idx}`,
    text: String(rule?.text || rule?.pattern || rule?.title || '').trim(),
  }
}

export function buildConstraintsInjectionPrompt(selectedPresets = [], customRules = [], projectFiles = []) {
  const lines = ['<engineering_guardrails>']
  if (projectFiles.length > 0) {
    lines.push(`项目约束文件：${projectFiles.map((f) => f.name).join(', ')}`)
  }
  if (selectedPresets.length > 0) {
    lines.push('请严格遵守以下工程约束：')
    for (const p of selectedPresets) {
      lines.push(`- [${p.title}] ${p.promptSnippet || p.description}`)
    }
  }
  const cleanCustom = customRules.map((r, i) => normalizeCustomRule(r, i)).filter((r) => r.text)
  if (cleanCustom.length > 0) {
    lines.push('补充自定义约束：')
    for (const r of cleanCustom) {
      lines.push(`- ${r.text}`)
    }
  }
  lines.push('</engineering_guardrails>', '', '请在后续改动中严格落实上述约束，完成后再汇报结果。')
  return lines.join('\n')
}

export function buildGateRepairPrompt(pane, checks) {
  const failure = checks?.failure
  const failedSteps = (checks?.steps ?? []).filter((s) => s.status === 'failed' || s.status === 'error')
  const lines = [
    `本地质量门禁校验失败，请根据以下失败信息定位并修复问题（面板：${pane?.title || pane?.id || '当前会话'}）：`,
    '',
  ]
  if (failure) {
    lines.push(`失败阶段：${failure.step || 'gate'}`)
    if (failure.reason) lines.push(`失败原因：${failure.reason}`)
    if (failure.excerpt) {
      lines.push('', '```text', String(failure.excerpt).slice(-4000), '```')
    }
  } else if (failedSteps.length > 0) {
    for (const st of failedSteps) {
      lines.push(`- 失败步骤 ${st.name}: ${st.summary || st.status}`)
    }
  }
  lines.push('', '修复后请重新运行相关测试与门禁校验并汇报结果。')
  return lines.join('\n')
}

export function buildCiFailureRepairPrompt({ pane, ciData, run, logs }) {
  const runTitle = run?.displayTitle || run?.name || `#${run?.databaseId || run?.id || ''}`
  const sha = run?.headSha ? String(run.headSha).slice(0, 7) : ''
  const lines = [
    `远端 CI/CD 流水线执行失败，请排查并修复以下失败日志：`,
    '',
    `- 仓库 / 分支：${ciData?.repo || pane?.workspaceLabel || '当前仓库'} (${ciData?.branch || 'HEAD'})`,
    `- Workflow Run：${runTitle}${sha ? ` @ ${sha}` : ''}`,
  ]
  if (ciData?.pr?.number) {
    lines.push(`- 关联 PR：#${ciData.pr.number} ${ciData.pr.title || ''}`)
  }
  if (run?.url) {
    lines.push(`- 链接：${run.url}`)
  }
  if (logs && String(logs).trim()) {
    lines.push('', '失败日志摘录：', '```text', String(logs).trim().slice(-6000), '```')
  }
  lines.push('', '请定位根因、完成最小必要修复，并在本地运行测试验证通过。')
  return lines.join('\n')
}

function verdictVisual(verdict) {
  if (verdict === 'pass') {
    return {
      label: '通过',
      color: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))',
      bg: 'color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 12%, transparent)',
    }
  }
  if (verdict === 'warn') {
    return {
      label: '警告',
      color: 'var(--fleet-c-blocked)',
      bg: 'color-mix(in srgb, var(--fleet-c-blocked) 12%, transparent)',
    }
  }
  return {
    label: '阻断',
    color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))',
    bg: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 12%, transparent)',
  }
}

function ciRunTone(run) {
  const status = String(run?.status || '').toLowerCase()
  const conclusion = String(run?.conclusion || '').toLowerCase()
  if (status === 'in_progress' || status === 'queued' || status === 'waiting' || status === 'pending') {
    return { key: 'working', label: status === 'queued' ? '排队中' : '运行中', color: 'var(--fleet-c-working)' }
  }
  if (conclusion === 'success') {
    return { key: 'success', label: '通过', color: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))' }
  }
  if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure') {
    return { key: 'error', label: conclusion === 'timed_out' ? '超时' : '失败', color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))' }
  }
  if (conclusion === 'cancelled' || conclusion === 'skipped' || conclusion === 'neutral') {
    return { key: 'idle', label: conclusion === 'cancelled' ? '已取消' : '已跳过', color: 'var(--fleet-text-3)' }
  }
  return { key: 'idle', label: conclusion || status || '未知', color: 'var(--fleet-text-3)' }
}

function summarizeRollup(rollup = []) {
  const counts = { pass: 0, fail: 0, pending: 0, total: 0 }
  for (const item of rollup) {
    if (!item) continue
    counts.total += 1
    const c = String(item.conclusion || item.state || '').toUpperCase()
    const s = String(item.status || '').toUpperCase()
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c)) counts.pass += 1
    else if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'].includes(c)) counts.fail += 1
    else if (['IN_PROGRESS', 'QUEUED', 'PENDING', 'EXPECTED'].includes(s) || ['PENDING', 'EXPECTED'].includes(c)) counts.pending += 1
    else counts.pending += 1
  }
  return counts
}

function RerunRiskModal({ run, busy, onCancel, onConfirm }) {
  const [ack, setAck] = useState(false)
  const runId = run?.databaseId ?? run?.id ?? null
  useEffect(() => {
    setAck(false)
  }, [runId])
  useEffect(() => {
    if (!run) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    globalThis.document?.addEventListener?.('keydown', onKey)
    return () => globalThis.document?.removeEventListener?.('keydown', onKey)
  }, [run, busy, onCancel])
  if (!run) return null
  return (
    <div
      className="dsh-fleet-risk-backdrop"
      role="presentation"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel() }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'rgba(0, 0, 0, 0.36)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        className="dsh-fleet-risk-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label="确认重跑远端失败 CI Job"
        style={{
          width: 'min(440px, 100%)',
          borderRadius: 12,
          border: '0.5px solid var(--fleet-border-strong)',
          background: 'var(--dsw-specific-menu, var(--fleet-card))',
          boxShadow: 'var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.2))',
          padding: '16px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 14, color: 'var(--fleet-c-blocked)' }}>
            <IconAlert size={16} />
            <span>确认触发远端 CI 重跑</span>
          </span>
          <button type="button" className="dsh-fleet-ghost-btn" disabled={busy} onClick={onCancel} aria-label="关闭">
            <IconClose size={13} />
          </button>
        </div>
        <div style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--fleet-text-2)' }}>
          <p style={{ margin: 0 }}>
            即将调用 <code>gh run rerun {runId} --failed</code> 重新执行远端失败的 GitHub Actions Job，这将消耗仓库 CI 额度并可能触发外部 Webhook。
          </p>
          <p style={{ margin: '8px 0 0', padding: '6px 8px', borderRadius: 6, background: 'var(--fleet-bg-subtle)', color: 'var(--fleet-text)', fontSize: 12 }}>
            {run.name || 'Workflow'} · {run.displayTitle || `#${runId}`}
          </p>
        </div>
        <label className="dsh-fleet-risk-ack" style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, color: 'var(--fleet-text)', cursor: 'pointer', userSelect: 'none' }}>
          <input type="checkbox" checked={ack} disabled={busy} onChange={(e) => setAck(e.target.checked)} style={{ marginTop: 2 }} />
          <span>我确认在远端仓库重新触发该失败 Job</span>
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
            disabled={busy || !ack}
            onClick={() => onConfirm(run)}
          >
            {busy ? '正在触发…' : '确认重跑失败 Job'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function GatesPanel({
  pane,
  transport = null,
  baseUrl = '',
  writable = undefined,
  onRunGate = null,
  onSendPrompt = null,
  onOpenDiff = null,
  onNotice = null,
}) {
  const paneId = pane?.id ?? ''
  const canWrite = typeof writable === 'boolean'
    ? writable
    : Boolean(pane?.writable && pane?.status !== 'offline')

  const apiOrigin = useMemo(
    () => (baseUrl || (transport?.baseUrl ?? '')).replace(/\/plugin\/fleet\/?$/, '').replace(/\/+$/, ''),
    [baseUrl, transport?.baseUrl],
  )

  // Section 1: Guardrails state
  const [guardLoading, setGuardLoading] = useState(false)
  const [guardSaving, setGuardSaving] = useState(false)
  const [presets, setPresets] = useState(GUARDRAIL_FALLBACK_PRESETS)
  const [selectedPresetIds, setSelectedPresetIds] = useState(() =>
    GUARDRAIL_FALLBACK_PRESETS.filter((p) => p.enabledByDefault).map((p) => p.id),
  )
  const [customRules, setCustomRules] = useState([])
  const [newRuleText, setNewRuleText] = useState('')
  const [projectFiles, setProjectFiles] = useState([])
  const [expandedRuleFile, setExpandedRuleFile] = useState(null)
  const [autoGateOnDone, setAutoGateOnDone] = useState(false)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditResult, setAuditResult] = useState(null)

  // Section 2: Local Gate state
  const [gateRunning, setGateRunning] = useState(false)
  const [copiedExcerpt, setCopiedExcerpt] = useState(false)

  // Section 3: CI/CD state
  const [ciLoading, setCiLoading] = useState(false)
  const [ciData, setCiData] = useState(null)
  const [ciError, setCiError] = useState(null)
  const [logsBusyRunId, setLogsBusyRunId] = useState(null)
  const [fetchedLogs, setFetchedLogs] = useState(null) // { runId, text }
  const [rerunTarget, setRerunTarget] = useState(null)
  const [rerunBusy, setRerunBusy] = useState(false)

  const loadGuardrails = useCallback(async () => {
    if (!paneId) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setGuardLoading(true)
    try {
      const res = await fetchFn(`${apiOrigin}/plugin/fleet/guardrails?pane=${encodeURIComponent(paneId)}`, {
        credentials: 'same-origin',
      })
      const json = await res.json().catch(() => null)
      if (res.ok && json?.ok) {
        if (Array.isArray(json.presets) && json.presets.length > 0) setPresets(json.presets)
        const cfg = json.config ?? json
        const enabled = cfg.selectedPresetIds ?? cfg.enabledPresets ?? cfg.presets
        if (Array.isArray(enabled) && enabled.every((x) => typeof x === 'string')) {
          setSelectedPresetIds(enabled)
        }
        const custom = cfg.customRules
        if (Array.isArray(custom)) {
          setCustomRules(custom.map(normalizeCustomRule).filter((r) => r.text))
        }
        if (typeof cfg.autoGateOnDone === 'boolean') {
          setAutoGateOnDone(cfg.autoGateOnDone)
        }
        const discovered = json.projectRules?.files ?? json.projectFiles ?? json.discoveredRules ?? []
        if (Array.isArray(discovered)) setProjectFiles(discovered)
      }
    } catch {
      // Keep graceful fallback presets
    } finally {
      setGuardLoading(false)
    }
  }, [paneId, apiOrigin])

  const loadCiCd = useCallback(async () => {
    if (!paneId) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setCiLoading(true)
    setCiError(null)
    try {
      const res = await fetchFn(`${apiOrigin}/plugin/fleet/cicd?pane=${encodeURIComponent(paneId)}`, {
        credentials: 'same-origin',
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json) {
        setCiError(json?.message || `CI/CD 状态读取失败 (${res.status})`)
      } else {
        setCiData(json)
      }
    } catch {
      setCiError('无法连接后端 CI/CD 接口')
    } finally {
      setCiLoading(false)
    }
  }, [paneId, apiOrigin])

  useEffect(() => {
    setAuditResult(null)
    setFetchedLogs(null)
    setExpandedRuleFile(null)
    setRerunTarget(null)
    void loadGuardrails()
    void loadCiCd()
  }, [paneId, loadGuardrails, loadCiCd])

  const saveGuardrails = useCallback(async (patch) => {
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setGuardSaving(true)
    try {
      const payload = {
        pane: paneId,
        selectedPresetIds: patch.selectedPresetIds ?? selectedPresetIds,
        enabledPresets: patch.selectedPresetIds ?? selectedPresetIds,
        customRules: (patch.customRules ?? customRules).map((r) => r.text),
        autoGateOnDone: patch.autoGateOnDone ?? autoGateOnDone,
      }
      const res = await fetchFn(`${apiOrigin}/plugin/fleet/guardrails/save`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        onNotice?.({ tone: 'warn', text: json?.message || '保存约束配置未同步到磁盘（已在当前视图生效）' })
      }
    } catch {
      // Non-fatal in fixture/offline mode
    } finally {
      setGuardSaving(false)
    }
  }, [paneId, apiOrigin, selectedPresetIds, customRules, autoGateOnDone, onNotice])

  const handleTogglePreset = (id) => {
    const next = selectedPresetIds.includes(id)
      ? selectedPresetIds.filter((x) => x !== id)
      : [...selectedPresetIds, id]
    setSelectedPresetIds(next)
    void saveGuardrails({ selectedPresetIds: next })
  }

  const handleAddCustomRule = (e) => {
    e.preventDefault()
    const trimmed = newRuleText.trim()
    if (!trimmed) return
    const next = [...customRules, { id: `custom-${Date.now()}`, text: trimmed }]
    setCustomRules(next)
    setNewRuleText('')
    void saveGuardrails({ customRules: next })
  }

  const handleRemoveCustomRule = (id) => {
    const next = customRules.filter((r) => r.id !== id)
    setCustomRules(next)
    void saveGuardrails({ customRules: next })
  }

  const handleToggleAutoGate = (checked) => {
    setAutoGateOnDone(checked)
    void saveGuardrails({ autoGateOnDone: checked })
  }

  const selectedPresets = useMemo(
    () => presets.filter((p) => selectedPresetIds.includes(p.id)),
    [presets, selectedPresetIds],
  )

  const handleInjectConstraints = () => {
    if (typeof onSendPrompt !== 'function') return
    const prompt = buildConstraintsInjectionPrompt(selectedPresets, customRules, projectFiles)
    onSendPrompt(prompt)
    onNotice?.({ tone: 'success', text: `已将 ${selectedPresets.length + customRules.length} 条约束注入当前 Agent 对话` })
  }

  const handleRunStaticAudit = async () => {
    if (!paneId || auditLoading) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setAuditLoading(true)
    try {
      const res = await fetchFn(`${apiOrigin}/plugin/fleet/guardrails/audit`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pane: paneId,
          presetIds: selectedPresetIds,
          customRules: customRules.map((r) => r.text),
        }),
      })
      const json = await res.json().catch(() => null)
      if (res.ok && json?.ok) {
        setAuditResult(json)
      } else {
        onNotice?.({ tone: 'error', text: json?.message || '静态 Diff 护栏体检失败' })
      }
    } catch {
      onNotice?.({ tone: 'error', text: '无法连接静态护栏扫描接口' })
    } finally {
      setAuditLoading(false)
    }
  }

  const handleRepairAuditFindings = () => {
    if (typeof onSendPrompt !== 'function' || !auditResult?.findings?.length) return
    const items = auditResult.findings.slice(0, 15).map((f) =>
      `- [${f.severity || 'warn'}] ${f.rule || 'guardrail'}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}: ${f.message}`,
    )
    const prompt = [
      `静态 Diff 护栏体检发现 ${auditResult.findings.length} 项问题（得分 ${auditResult.score ?? '—'}），请逐项修复：`,
      '',
      ...items,
      '',
      '修复完成后请确保不再触发静态护栏告警。',
    ].join('\n')
    onSendPrompt(prompt)
    onNotice?.({ tone: 'info', text: '已将静态护栏问题清单发送给 Agent' })
  }

  const handleTriggerLocalGate = async () => {
    if (gateRunning) return
    setGateRunning(true)
    try {
      if (typeof onRunGate === 'function') {
        await onRunGate(pane)
      } else if (typeof globalThis.fetch === 'function' && paneId) {
        const res = await globalThis.fetch(`${apiOrigin}/plugin/fleet/gate/run`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pane: paneId }),
        })
        const json = await res.json().catch(() => null)
        if (!res.ok || !json?.ok) {
          onNotice?.({ tone: 'error', text: json?.message || '触发本地门禁失败' })
        } else {
          onNotice?.({ tone: 'success', text: '已触发本地质量门禁流水线' })
        }
      }
    } finally {
      setGateRunning(false)
    }
  }

  const handleFetchFailedLogsAndRepair = async (run, sendDirectly = true) => {
    const runId = run?.databaseId ?? run?.id
    if (!paneId || !runId) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setLogsBusyRunId(runId)
    try {
      const params = new URLSearchParams({ pane: paneId, runId: String(runId) })
      const res = await fetchFn(`${apiOrigin}/plugin/fleet/cicd/logs?${params.toString()}`, {
        credentials: 'same-origin',
      })
      const json = await res.json().catch(() => null)
      const logText = json?.logs ?? json?.text ?? json?.excerpt ?? ''
      if (!res.ok || !json?.ok) {
        onNotice?.({ tone: 'error', text: json?.message || `拉取 Run #${runId} 失败日志出错` })
        return
      }
      setFetchedLogs({ runId, text: logText })
      if (sendDirectly && typeof onSendPrompt === 'function') {
        const prompt = buildCiFailureRepairPrompt({ pane, ciData, run, logs: logText })
        onSendPrompt(prompt)
        onNotice?.({ tone: 'success', text: `已提取 Run #${runId} 失败日志并生成修复提示词` })
      }
    } catch {
      onNotice?.({ tone: 'error', text: '无法连接 CI 日志拉取接口' })
    } finally {
      setLogsBusyRunId(null)
    }
  }

  const handleConfirmRerun = async (run) => {
    const runId = run?.databaseId ?? run?.id
    if (!paneId || !runId || !canWrite) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setRerunBusy(true)
    try {
      const res = await fetchFn(`${apiOrigin}/plugin/fleet/cicd/rerun`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pane: paneId, runId: String(runId), confirm: true }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        onNotice?.({ tone: 'error', text: json?.message || `重跑 Run #${runId} 失败` })
      } else {
        onNotice?.({ tone: 'success', text: `已触发重跑 Run #${runId} 的失败 Job` })
        setRerunTarget(null)
        void loadCiCd()
      }
    } catch {
      onNotice?.({ tone: 'error', text: '无法连接 CI 重跑接口' })
    } finally {
      setRerunBusy(false)
    }
  }

  const rollup = useMemo(() => summarizeRollup(ciData?.pr?.statusCheckRollup ?? []), [ciData?.pr?.statusCheckRollup])

  if (!pane) {
    return (
      <div className="dsh-fleet-empty">
        <strong>未选择面板</strong>
        <span>选择一个 Agent 面板以管理工程约束、本地门禁与远端 CI/CD 状态。</span>
      </div>
    )
  }

  const checks = pane.checks ?? { gate: 'none', steps: [], failure: null, durationMs: null, baseRevision: null, headRevision: null }
  const maxStepMs = Math.max(1, ...(checks.steps ?? []).map((s) => (Number.isFinite(s?.durationMs) ? s.durationMs : 0)))

  return (
    <div
      className="dsh-fleet-gates-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0, paddingBottom: 12 }}
    >
      {/* ================================================================== Layer 1: Prompt Guardrails & Static Diff Audit */}
      <section
        className="dsh-fleet-gates-section dsh-fleet-cfg-card"
        aria-label="事前约束提示词与静态护栏"
      >
        <div className="dsh-fleet-gates-head dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconShield size={14} />
            <strong>事前约束提示词 & 静态 Diff 护栏</strong>
            <span className="dsh-fleet-pill dsh-fleet-num">
              {selectedPresetIds.length + customRules.length} 条生效
            </span>
          </span>
          <div className="dsh-fleet-cfg-head-actions">
            <label className="dsh-fleet-cfg-switch" title="Agent 完成任务后自动触发本地质量门禁">
              <input
                type="checkbox"
                checked={autoGateOnDone}
                disabled={guardSaving}
                onChange={(e) => handleToggleAutoGate(e.target.checked)}
              />
              <span>完成后自动门禁</span>
            </label>
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              disabled={guardLoading}
              onClick={() => void loadGuardrails()}
              title="重新扫描项目约束文件"
            >
              <IconRefresh size={12} />
            </button>
          </div>
        </div>

        {/* Project Rule Files */}
        {projectFiles.length > 0 && (
          <div className="dsh-fleet-guard-project-files" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
              <span>已发现项目约束文件：</span>
              {projectFiles.map((rf) => {
                const open = expandedRuleFile === rf.name
                return (
                  <button
                    key={rf.name}
                    type="button"
                    className={`dsh-fleet-pill dsh-fleet-guard-file-chip ${open ? 'dsh-fleet-guard-file-chip--active' : ''}`}
                    onClick={() => setExpandedRuleFile(open ? null : rf.name)}
                    style={{ cursor: 'pointer', fontFamily: 'var(--fleet-mono)', fontSize: 11 }}
                  >
                    <IconFile size={11} />
                    <span>{rf.name}</span>
                    {Number.isFinite(rf.ruleCount) && rf.ruleCount > 0 && (
                      <span className="dsh-fleet-num" style={{ color: 'var(--fleet-text-3)' }}>· {rf.ruleCount}</span>
                    )}
                  </button>
                )
              })}
            </div>
            {expandedRuleFile && (() => {
              const target = projectFiles.find((f) => f.name === expandedRuleFile)
              if (!target?.excerpt) return null
              return (
                <pre
                  className="dsh-fleet-guard-file-excerpt"
                  style={{
                    margin: 0,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg-elev)',
                    fontFamily: 'var(--fleet-mono)',
                    fontSize: 11,
                    lineHeight: 1.45,
                    maxHeight: 140,
                    overflow: 'auto',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {target.excerpt}
                </pre>
              )
            })()}
          </div>
        )}

        {/* 6 Preset Constraint Chips */}
        <div
          className="dsh-fleet-guard-preset-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
            gap: 8,
          }}
        >
          {presets.map((preset) => {
            const active = selectedPresetIds.includes(preset.id)
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                className={`dsh-fleet-guard-preset ${active ? 'dsh-fleet-guard-preset--active' : ''}`}
                onClick={() => handleTogglePreset(preset.id)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: active ? '0.5px solid var(--fleet-accent)' : '0.5px solid var(--fleet-border)',
                  background: active
                    ? 'color-mix(in srgb, var(--fleet-accent) 9%, var(--fleet-bg))'
                    : 'var(--fleet-bg)',
                  color: 'var(--fleet-text)',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 560, fontSize: 12 }}>
                    {active && <IconCheck size={12} style={{ color: 'var(--fleet-accent)' }} />}
                    <span>{preset.title}</span>
                  </span>
                  {preset.category && (
                    <span className="dsh-fleet-pill" style={{ fontSize: 10, padding: '0 5px' }}>{preset.category}</span>
                  )}
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--fleet-text-2)', lineHeight: 1.4 }}>
                  {preset.description}
                </span>
              </button>
            )
          })}
        </div>

        {/* Custom Rules List & Add Input */}
        <div className="dsh-fleet-guard-custom" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {customRules.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {customRules.map((rule) => (
                <span
                  key={rule.id}
                  className="dsh-fleet-pill dsh-fleet-guard-custom-chip"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', fontSize: 11.5 }}
                >
                  <span>{rule.text}</span>
                  <button
                    type="button"
                    className="dsh-fleet-ghost-btn"
                    onClick={() => handleRemoveCustomRule(rule.id)}
                    aria-label={`移除约束 ${rule.text}`}
                    style={{ padding: 0 }}
                  >
                    <IconClose size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <form onSubmit={handleAddCustomRule} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="text"
              className="dsh-fleet-input"
              value={newRuleText}
              onChange={(e) => setNewRuleText(e.target.value)}
              placeholder="添加自定义约束（例如：禁止修改数据库迁移目录）…"
              aria-label="添加自定义约束规则"
              style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, padding: '5px 8px' }}
            />
            <button
              type="submit"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={!newRuleText.trim() || guardSaving}
            >
              + 添加规则
            </button>
          </form>
        </div>

        {/* Layer 1 Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
            disabled={!canWrite || typeof onSendPrompt !== 'function' || (selectedPresets.length === 0 && customRules.length === 0)}
            title={!canWrite ? '当前面板只读，无法注入对话' : '将已勾选的约束片段注入当前 Agent 对话'}
            onClick={handleInjectConstraints}
          >
            <IconMessage size={12} />
            <span>将已选约束注入对话</span>
          </button>

          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            disabled={auditLoading}
            onClick={() => void handleRunStaticAudit()}
          >
            {auditLoading ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconShield size={12} />}
            <span>{auditLoading ? '体检扫描中…' : '静态 Diff 护栏体检'}</span>
          </button>
        </div>

        {/* Static Audit Result Scorecard */}
        {auditResult && (() => {
          const v = verdictVisual(auditResult.verdict)
          const findings = Array.isArray(auditResult.findings) ? auditResult.findings : []
          return (
            <div
              className="dsh-fleet-guard-audit"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 9,
                border: '0.5px solid var(--fleet-border)',
                background: 'var(--fleet-bg-elev)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span
                    className={`dsh-fleet-pill dsh-fleet-guard-verdict--${auditResult.verdict}`}
                    style={{ color: v.color, background: v.bg, fontWeight: 600 }}
                  >
                    {v.label} · {Number.isFinite(auditResult.score) ? `${auditResult.score} 分` : '已检'}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--fleet-text-2)' }}>
                    {findings.length === 0 ? '未发现敏感泄露、越界改动或禁用模式。' : `共发现 ${findings.length} 项护栏提醒`}
                  </span>
                </span>
                {findings.length > 0 && canWrite && typeof onSendPrompt === 'function' && (
                  <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={handleRepairAuditFindings}>
                    <IconMessage size={12} />
                    <span>交 Agent 修复</span>
                  </button>
                )}
              </div>

              {findings.length > 0 && (
                <div className="dsh-fleet-guard-findings" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {findings.map((f, idx) => {
                    const sevColor = f.severity === 'error'
                      ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                      : f.severity === 'warn'
                        ? 'var(--fleet-c-blocked)'
                        : 'var(--fleet-accent)'
                    return (
                      <button
                        key={f.id || `${f.rule}-${idx}`}
                        type="button"
                        className="dsh-fleet-guard-finding"
                        onClick={() => onOpenDiff?.({ file: f.file || null, line: f.line || null })}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          padding: '7px 9px',
                          borderRadius: 7,
                          border: '0.5px solid var(--fleet-border)',
                          background: 'var(--fleet-bg)',
                          color: 'var(--fleet-text)',
                          textAlign: 'left',
                          cursor: typeof onOpenDiff === 'function' ? 'pointer' : 'default',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                            <span style={{ color: sevColor, fontWeight: 600, textTransform: 'uppercase', fontSize: 10.5 }}>
                              {f.severity || 'warn'}
                            </span>
                            <strong style={{ fontWeight: 560 }}>{f.rule || 'guardrail'}</strong>
                            <span>{f.message}</span>
                          </span>
                          {f.file && (
                            <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11, color: 'var(--fleet-accent)' }}>
                              {f.file}{f.line ? `:${f.line}` : ''}
                            </span>
                          )}
                        </div>
                        {f.snippet && (
                          <code style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11, color: 'var(--fleet-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {f.snippet}
                          </code>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })()}
      </section>

      {/* ================================================================== Layer 2: Local Quality Gate Pipeline */}
      <section
        className="dsh-fleet-gates-section dsh-fleet-cfg-card"
        aria-label="事中本地质量门禁流水线"
      >
        <div className="dsh-fleet-gates-head dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconActivity size={14} />
            <strong>事中本地质量门禁流水线</strong>
            <span className={`dsh-fleet-pill dsh-fleet-pill--${checks.gate || 'none'}`}>
              {checks.gate || 'none'}
            </span>
            {checks.durationMs !== null && checks.durationMs !== undefined && (
              <span className="dsh-fleet-row-time dsh-fleet-num">
                总耗时 {formatDurationMs(checks.durationMs)}
              </span>
            )}
          </span>
          <div className="dsh-fleet-cfg-head-actions">
            {checks.baseRevision && checks.headRevision && (
              <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5 }}>
                {String(checks.baseRevision).slice(0, 7)} → {String(checks.headRevision).slice(0, 7)}
              </span>
            )}
            {(checks.gate === 'failed' || checks.failure) && canWrite && typeof onSendPrompt === 'function' && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                onClick={() => {
                  onSendPrompt(buildGateRepairPrompt(pane, checks))
                  onNotice?.({ tone: 'success', text: '已将本地门禁失败日志转为修复提示词发送给 Agent' })
                }}
              >
                <IconMessage size={12} />
                <span>将失败日志转修复提示词</span>
              </button>
            )}
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={gateRunning || checks.gate === 'running' || (!canWrite && typeof onRunGate !== 'function')}
              onClick={() => void handleTriggerLocalGate()}
            >
              {gateRunning || checks.gate === 'running' ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconPlay size={12} />}
              <span>{gateRunning || checks.gate === 'running' ? '门禁运行中…' : '运行本地门禁'}</span>
            </button>
          </div>
        </div>

        {(checks.steps ?? []).length === 0 ? (
          <div className="dsh-fleet-cfg-empty">
            <span>当前面板尚未运行本地质量门禁。可在仓库配置 <code>.dsh-fleet.json</code> 门禁步骤后点击「运行本地门禁」。</span>
          </div>
        ) : (
          <div className="dsh-fleet-gate-timeline" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {checks.steps.map((step, i) => {
              const isPass = step.status === 'passed'
              const isFail = step.status === 'failed' || step.status === 'error'
              const isRun = step.status === 'running'
              const barColor = isPass
                ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                : isFail
                  ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                  : isRun
                    ? 'var(--fleet-c-working)'
                    : 'var(--fleet-text-3)'
              const pct = Number.isFinite(step.durationMs)
                ? Math.max(6, Math.min(100, Math.round((step.durationMs / maxStepMs) * 100)))
                : 0
              return (
                <div
                  key={`${step.name}-${i}`}
                  className={`dsh-fleet-gate-step dsh-fleet-gate-step--${step.status || 'pending'}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                      <span style={{ color: barColor, display: 'inline-flex' }}>
                        {isPass ? <IconCheck size={13} /> : isFail ? <IconAlert size={13} /> : isRun ? <IconSpinner size={13} className="dsh-fleet-spin" /> : <span className="dsh-fleet-dot dsh-fleet-dot--idle" />}
                      </span>
                      <strong>{step.name}</strong>
                      <span className="dsh-fleet-pill" style={{ color: barColor, fontSize: 10.5 }}>{step.status}</span>
                    </span>
                    <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
                      {formatDurationMs(step.durationMs)}
                    </span>
                  </div>
                  {pct > 0 && (
                    <div
                      className="dsh-fleet-gate-bar-track"
                      style={{
                        height: 4,
                        borderRadius: 99,
                        background: 'var(--fleet-bg-subtle)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        className="dsh-fleet-gate-bar-fill"
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          borderRadius: 99,
                          background: barColor,
                        }}
                      />
                    </div>
                  )}
                  {step.summary && (
                    <span style={{ fontSize: 11.5, color: 'var(--fleet-text-2)' }}>{step.summary}</span>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {checks.failure && (
          <details className="dsh-fleet-gate-failure" open style={{ borderRadius: 8, border: '0.5px solid color-mix(in srgb, var(--fleet-c-error) 35%, var(--fleet-border))', background: 'color-mix(in srgb, var(--fleet-c-error) 5%, var(--fleet-bg))', padding: '8px 10px' }}>
            <summary style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, cursor: 'pointer', fontSize: 12, fontWeight: 580, color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))' }}>
              <span>失败详情：{checks.failure.step} — {checks.failure.reason}</span>
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={(e) => {
                  e.preventDefault()
                  globalThis.navigator?.clipboard?.writeText?.(String(checks.failure.excerpt || '')).catch(() => {})
                  setCopiedExcerpt(true)
                  setTimeout(() => setCopiedExcerpt(false), 1500)
                }}
              >
                {copiedExcerpt ? <IconCheck size={11} /> : <IconCopy size={11} />}
                <span>{copiedExcerpt ? '已复制' : '复制日志'}</span>
              </button>
            </summary>
            {checks.failure.excerpt && (
              <pre className="dsh-fleet-check-excerpt" style={{ marginTop: 8 }}>{checks.failure.excerpt}</pre>
            )}
          </details>
        )}
      </section>

      {/* ================================================================== Layer 3: Remote CI/CD (GitHub Actions / PR Checks) */}
      <section
        className="dsh-fleet-gates-section dsh-fleet-cfg-card"
        aria-label="事后远端 CI/CD 联防"
      >
        <div className="dsh-fleet-gates-head dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconGitBranch size={14} />
            <strong>事后 CI/CD 联防（GitHub Actions / PR Checks）</strong>
            {ciData?.provider && (
              <span className="dsh-fleet-pill">{ciData.provider}</span>
            )}
            {ciData?.branch && (
              <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5 }}>
                {ciData.branch}
              </span>
            )}
          </span>
          <div className="dsh-fleet-cfg-head-actions">
            {ciData && (
              <span
                className="dsh-fleet-pill"
                style={{
                  color: ciData.cliAvailable && ciData.authOk
                    ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                    : 'var(--fleet-text-3)',
                }}
              >
                {ciData.cliAvailable
                  ? (ciData.authOk ? 'CLI 已鉴权' : 'CLI 未登录')
                  : '本地离线视图'}
              </span>
            )}
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              disabled={ciLoading}
              onClick={() => void loadCiCd()}
              title="刷新 CI/CD 与 PR 状态"
            >
              <IconRefresh size={12} />
              <span>{ciLoading ? '查询中…' : '刷新'}</span>
            </button>
          </div>
        </div>

        {ciError && (
          <div className="dsh-fleet-cfg-empty">
            <IconAlert size={14} />
            <span>{ciError}</span>
          </div>
        )}

        {ciLoading && !ciData && (
          <div className="dsh-fleet-cfg-empty">
            <IconSpinner size={13} className="dsh-fleet-spin" />
            <span>正在读取当前分支的 PR 与 Workflow Runs…</span>
          </div>
        )}

        {/* Local Workflow Files Badges */}
        {Array.isArray(ciData?.workflows) && ciData.workflows.length > 0 && (
          <div className="dsh-fleet-cicd-workflows" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, color: 'var(--fleet-text-3)' }}>本地工作流：</span>
            {ciData.workflows.map((wf, idx) => (
              <span
                key={wf.file || wf.path || idx}
                className="dsh-fleet-pill dsh-fleet-cicd-wf-badge"
                title={wf.path || wf.file}
                style={{ fontSize: 11 }}
              >
                <IconLink size={10} />
                <span>{wf.name || wf.file}</span>
                {Array.isArray(wf.triggers) && wf.triggers.length > 0 && (
                  <span style={{ color: 'var(--fleet-text-3)' }}>({wf.triggers.slice(0, 2).join(', ')})</span>
                )}
              </span>
            ))}
          </div>
        )}

        {/* PR Card */}
        {ciData?.pr && (
          <div
            className="dsh-fleet-cicd-pr-card"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '10px 12px',
              borderRadius: 9,
              border: '0.5px solid var(--fleet-border)',
              background: 'var(--fleet-bg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontWeight: 600, color: 'var(--fleet-accent)' }}>
                  PR #{ciData.pr.number}
                </span>
                <strong style={{ fontSize: 13 }}>{ciData.pr.title}</strong>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {ciData.pr.reviewDecision && (
                  <span
                    className="dsh-fleet-pill"
                    style={{
                      color: ciData.pr.reviewDecision === 'APPROVED'
                        ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                        : ciData.pr.reviewDecision === 'CHANGES_REQUESTED'
                          ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                          : 'var(--fleet-c-blocked)',
                    }}
                  >
                    {ciData.pr.reviewDecision}
                  </span>
                )}
                {ciData.pr.mergeable && (
                  <span
                    className="dsh-fleet-pill"
                    style={{
                      color: ciData.pr.mergeable === 'MERGEABLE'
                        ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                        : ciData.pr.mergeable === 'CONFLICTING'
                          ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                          : 'var(--fleet-text-3)',
                    }}
                  >
                    {ciData.pr.mergeable}
                  </span>
                )}
                {ciData.pr.url && (
                  <a
                    href={ciData.pr.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="dsh-fleet-ghost-btn"
                    style={{ textDecoration: 'none' }}
                  >
                    <IconExternal size={12} />
                    <span>GitHub</span>
                  </a>
                )}
              </span>
            </div>

            {rollup.total > 0 && (
              <div className="dsh-fleet-cicd-rollup" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', height: 6, borderRadius: 99, overflow: 'hidden', background: 'var(--fleet-bg-subtle)' }}>
                  {rollup.pass > 0 && (
                    <div style={{ width: `${(rollup.pass / rollup.total) * 100}%`, background: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))' }} />
                  )}
                  {rollup.pending > 0 && (
                    <div style={{ width: `${(rollup.pending / rollup.total) * 100}%`, background: 'var(--fleet-c-working)' }} />
                  )}
                  {rollup.fail > 0 && (
                    <div style={{ width: `${(rollup.fail / rollup.total) * 100}%`, background: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))' }} />
                  )}
                </div>
                <div className="dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
                  <span>PR Checks ({rollup.total})</span>
                  <span style={{ color: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))' }}>通过 {rollup.pass}</span>
                  {rollup.pending > 0 && <span style={{ color: 'var(--fleet-c-working)' }}>进行中 {rollup.pending}</span>}
                  {rollup.fail > 0 && <span style={{ color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))' }}>失败 {rollup.fail}</span>}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Workflow Runs Waterfall List */}
        {ciData && Array.isArray(ciData.runs) && ciData.runs.length > 0 ? (
          <div className="dsh-fleet-cicd-runs" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {ciData.runs.map((run) => {
              const runId = run.databaseId ?? run.id
              const tone = ciRunTone(run)
              const isFailed = tone.key === 'error'
              const startTs = Date.parse(run.createdAt || '')
              const endTs = Date.parse(run.updatedAt || '')
              const durMs = Number.isFinite(startTs) && Number.isFinite(endTs) && endTs >= startTs ? endTs - startTs : null
              const logsBusy = logsBusyRunId === runId

              return (
                <div
                  key={runId}
                  className={`dsh-fleet-cicd-run-row dsh-fleet-cicd-run-row--${tone.key}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: '1 1 220px' }}>
                      <span style={{ color: tone.color, display: 'inline-flex', flexShrink: 0 }}>
                        {tone.key === 'success'
                          ? <IconCheck size={13} />
                          : tone.key === 'error'
                            ? <IconAlert size={13} />
                            : tone.key === 'working'
                              ? <IconSpinner size={13} className="dsh-fleet-spin" />
                              : <span className="dsh-fleet-dot dsh-fleet-dot--idle" />}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 560, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {run.name || 'Workflow'}
                          {run.displayTitle && run.displayTitle !== run.name && (
                            <span style={{ fontWeight: 420, color: 'var(--fleet-text-2)' }}> · {run.displayTitle}</span>
                          )}
                        </div>
                        <div className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', fontSize: 11, color: 'var(--fleet-text-3)' }}>
                          <span style={{ color: tone.color }}>{tone.label}</span>
                          {run.headSha && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: 'var(--fleet-mono)' }}>
                              <IconGitCommit size={10} />
                              {String(run.headSha).slice(0, 7)}
                            </span>
                          )}
                          {run.event && <span>{run.event}</span>}
                          <span>{formatAgeFromIso(run.createdAt)}</span>
                          {durMs !== null && <span>耗时 {formatDurationMs(durMs)}</span>}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0, flexWrap: 'wrap' }}>
                      {isFailed && (
                        <>
                          <button
                            type="button"
                            className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                            disabled={logsBusy || (!canWrite && typeof onSendPrompt !== 'function')}
                            onClick={() => void handleFetchFailedLogsAndRepair(run, true)}
                          >
                            {logsBusy ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconMessage size={11} />}
                            <span>{logsBusy ? '拉取日志…' : '拉取失败日志并交 Agent 修复'}</span>
                          </button>
                          {canWrite && (
                            <button
                              type="button"
                              className="dsh-fleet-btn dsh-fleet-btn--sm"
                              onClick={() => setRerunTarget(run)}
                            >
                              <IconRefresh size={11} />
                              <span>重跑失败 Job</span>
                            </button>
                          )}
                        </>
                      )}
                      {run.url && (
                        <a
                          href={run.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="dsh-fleet-ghost-btn"
                          title="在浏览器查看 Workflow Run"
                          style={{ textDecoration: 'none' }}
                        >
                          <IconExternal size={12} />
                        </a>
                      )}
                    </div>
                  </div>

                  {fetchedLogs && fetchedLogs.runId === runId && (
                    <details open style={{ borderTop: '0.5px solid var(--fleet-border)', paddingTop: 6 }}>
                      <summary style={{ fontSize: 11, color: 'var(--fleet-text-2)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <IconChevronDown size={11} />
                        <span>失败日志摘录</span>
                      </summary>
                      <pre className="dsh-fleet-check-excerpt" style={{ marginTop: 6, maxHeight: 180 }}>
                        {fetchedLogs.text || '（无失败日志输出）'}
                      </pre>
                    </details>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          !ciLoading && !ciError && ciData && (
            <div className="dsh-fleet-cfg-empty">
              <span>
                {ciData.error
                  ? ciData.error
                  : (ciData.provider === 'other' || ciData.provider === 'none')
                    ? '当前仓库未配置 GitHub / GitLab 远端，已展示本地工作流清单。'
                    : !ciData.cliAvailable
                      ? '未检测到可用的 gh / glab CLI，已展示本地工作流清单。安装并登录 gh CLI 后可实时联动 GitHub Actions 与 PR Checks。'
                      : !ciData.authOk
                        ? '检测到 CI CLI 但尚未完成鉴权，请在终端运行 gh auth login 后刷新。'
                        : '当前分支暂无关联的 Workflow Runs。'}
              </span>
            </div>
          )
        )}
      </section>

      {/* Protected Rerun RiskConfirmation Modal */}
      <RerunRiskModal
        run={rerunTarget}
        busy={rerunBusy}
        onCancel={() => setRerunTarget(null)}
        onConfirm={(r) => void handleConfirmRerun(r)}
      />
    </div>
  )
}
