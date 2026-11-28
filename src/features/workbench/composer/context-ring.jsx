function ringTone(percent) {
  if (percent >= 90) return '#d14343'
  if (percent >= 70) return '#c47b16'
  return '#3978c7'
}

export function ContextRing({ contextPercent = null, cost = null, ledger = null, estimate = null }) {
  const known = Number.isFinite(Number(contextPercent))
  const percent = known ? Math.max(0, Math.min(100, Number(contextPercent))) : null
  const radius = 5
  const circumference = 2 * Math.PI * radius
  const dash = percent === null ? undefined : String((circumference * percent) / 100) + ' ' + String(circumference)
  const costText = cost !== null && cost !== undefined
    ? '$' + Number(cost).toFixed(2)
    : ledger !== null && ledger !== undefined
      ? '$' + Number(ledger).toFixed(2) + '（ledger）'
      : estimate !== null && estimate !== undefined
        ? '$' + Number(estimate).toFixed(2) + '（estimate）'
        : '费用未配置'
  const label = (percent === null ? '上下文未知' : '上下文 ' + percent + '%') + ' · ' + costText
  return (
    <span className="wb-context-ring" title={label} aria-label={label} role="img">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle cx="7" cy="7" r={radius} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
        <circle cx="7" cy="7" r={radius} fill="none" stroke={percent === null ? 'currentColor' : ringTone(percent)} strokeWidth="2" strokeDasharray={dash} strokeDashoffset={circumference * 0.25} strokeLinecap="round" className={percent === null ? 'wb-context-ring__unknown' : ''} />
      </svg>
      <span className="wb-context-ring__text">{percent === null ? '未知' : percent + '%'}</span>
    </span>
  )
}
