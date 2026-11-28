import { writability } from '../../../../shared/fleet/writability.js'

const REASONS = Object.freeze({
  'not-an-agent': '当前 Pane 不是 Agent',
  'policy-read-only': '策略限制为只读',
  'policy-dsh-only': '当前 Pane 不在 DSH 可写范围',
  offline: '主机或 Pane 当前离线',
  'remote-unsupported': '远端 Agent 不支持写入',
  attach: 'Attach 中',
  exited: 'Pane 已退出',
})

function paneIsOffline(pane) {
  return Boolean(pane?.offline || pane?.connected === false || pane?.status === 'offline' || pane?.status === 'exited' || pane?.exited)
}

export function composerMode(pane = {}, policy = 'all', { attachActive = false } = {}) {
  if (attachActive) return { kind: 'readonly', reason: 'attach', label: REASONS.attach }
  if (pane?.status === 'exited' || pane?.exited) return { kind: 'offline', reason: 'exited', label: REASONS.exited }
  const policyName = typeof policy === 'string' ? policy : policy?.policy ?? policy?.write ?? 'all'
  const result = writability(
    { id: String(pane?.id ?? ''), isAgent: pane?.isAgent ?? Boolean(pane?.agent) },
    {
      policy: policyName,
      dshPanes: policy?.dshPanes instanceof Set ? policy.dshPanes : new Set(policy?.dshPanes ?? []),
      connected: !paneIsOffline(pane),
      stale: Boolean(pane?.stale),
    },
  )
  if (result.writable) return { kind: 'editable', reason: null, label: null }
  if (result.reason === 'offline') return { kind: 'offline', reason: result.reason, label: REASONS[result.reason] }
  const remoteUnsupported = Boolean(pane?.isRemote && pane?.remoteWritable === false && result.reason === 'not-an-agent')
  if (remoteUnsupported) return { kind: 'readonly', reason: 'remote-unsupported', label: REASONS['remote-unsupported'] }
  return { kind: 'readonly', reason: result.reason, label: REASONS[result.reason] ?? '当前 Pane 只读' }
}

export function modeAllowsInput(mode) {
  return mode?.kind === 'editable'
}

export { REASONS as COMPOSER_MODE_REASONS }
