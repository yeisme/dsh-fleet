import React from 'react'
import { IconAlert } from '../../ui/primitives/icons.jsx'

/** 首次读取时的占位行；只在还没有任何数据时出现，之后的轮询不会再闪。 */
export function SectionSkeleton({ rows = 3, label = '正在读取…', attr = 'data-connections-skeleton' }) {
  const marker = { [attr]: 'true' }
  return (
    <div className="connections-skel-list" role="status" aria-busy="true" aria-label={label} {...marker}>
      {Array.from({ length: rows }, (_, index) => <div className="connections-skel" key={index} />)}
    </div>
  )
}

/** 内联错误：说清楚哪里失败，并在有 onRetry 时给一个重试入口。 */
export function InlineError({ message, onRetry = null, attr = 'data-connections-error' }) {
  const marker = { [attr]: 'true' }
  return (
    <div className="connections-callout connections-callout--error" role="alert" {...marker}>
      <IconAlert size={14} />
      <span>{message}</span>
      {typeof onRetry === 'function' && (
        <button type="button" className="connections-link" onClick={onRetry}>重试</button>
      )}
    </div>
  )
}

/** 空态：一句标题加一句下一步建议，可再放一个操作。 */
export function EmptyState({ title, hint = '', children = null, attr = 'data-connections-empty' }) {
  const marker = { [attr]: 'true' }
  return (
    <div className="connections-empty" {...marker}>
      <strong>{title}</strong>
      {hint ? <span>{hint}</span> : null}
      {children}
    </div>
  )
}
