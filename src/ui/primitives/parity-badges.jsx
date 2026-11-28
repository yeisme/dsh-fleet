const ITEMS = [
  ['transcript', 'Transcript'], ['metrics', 'Metrics'], ['git', 'Git'], ['files', 'Files'], ['worktree', 'Worktree'],
]
const STATUS_LABEL = { ready: '就绪', degraded: '降级', unsupported: '不支持' }
function Mark({ status }) { return <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" /><path d={status === 'ready' ? 'M5 8l2 2 4-4' : status === 'degraded' ? 'M5 8h6' : 'M5 5l6 6M11 5L5 11'} stroke="currentColor" strokeWidth="1.4" /></svg> }
export function ParityBadges({ capabilities = {}, size = 'compact' }) {
  return <div className={("dsh-fleet-parity-badges dsh-fleet-parity-badges--" + size)} role="list" aria-label="远程能力对等性">
    {ITEMS.map(([key, label]) => { const status = capabilities[key] || 'unsupported'; return <span key={key} role="listitem" className={("dsh-fleet-parity-badge dsh-fleet-parity-badge--" + status)} aria-label={label + '：' + STATUS_LABEL[status]}><Mark status={status} /><span>{label}</span>{size === 'full' && <small>{STATUS_LABEL[status]}</small>}</span> })}
  </div>
}
