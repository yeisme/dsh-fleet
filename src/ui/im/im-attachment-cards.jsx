import React, { useMemo, useState } from 'react'
import { DshFileTypeIcon, DshTooltip } from '../dsh-bridge.jsx'
import { UnifiedDiffViewer, splitFilePath } from '../primitives/unified-diff-viewer.jsx'
import {
  IconAt,
  IconCheckCircle,
  IconClose,
  IconDiff,
  IconExpand,
  IconEye,
  IconFile,
  IconGitCommit,
  IconSparkles,
  IconWebhook,
} from '../../fleet/icons.jsx'

const CHIP_META = {
  member: { prefix: '@', Icon: IconAt },
  all: { prefix: '@', Icon: IconSparkles },
  bot: { prefix: '@', Icon: IconWebhook },
  file: { prefix: '@', Icon: IconFile },
  task: { prefix: '#', Icon: IconCheckCircle },
  checkpoint: { prefix: '#', Icon: IconGitCommit },
}

function ImTip({ label, children }) {
  if (!label) return children
  return (
    <DshTooltip content={label} fallback={children}>
      {children}
    </DshTooltip>
  )
}

export function formatFileBytes(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export function ImReferenceChip({
  kind = 'member',
  id = '',
  label = '',
  meta = '',
  onClick = null,
  onRemove = null,
  className = '',
}) {
  const info = CHIP_META[kind] || CHIP_META.member
  const Icon = info.Icon
  const display = String(label || id || '')
  const text = display.startsWith(info.prefix) ? display : `${info.prefix}${display}`
  const clickable = typeof onClick === 'function'

  return (
    <span
      className={`fl-im-chip fl-im-chip--${kind}${clickable ? ' is-clickable' : ''}${className ? ` ${className}` : ''}`}
      data-im-chip-kind={kind}
      data-im-chip-id={id || display}
    >
      {clickable ? (
        <button
          type="button"
          className="fl-im-chip-btn"
          onClick={(e) => {
            e.stopPropagation()
            onClick({ kind, id, label: display, meta })
          }}
          title={meta ? `${text} · ${meta}` : text}
        >
          <Icon size={11} />
          <span className="fl-im-chip-txt">{text}</span>
        </button>
      ) : (
        <span className="fl-im-chip-inner" title={meta ? `${text} · ${meta}` : text}>
          <Icon size={11} />
          <span className="fl-im-chip-txt">{text}</span>
        </span>
      )}
      {typeof onRemove === 'function' && (
        <button
          type="button"
          className="fl-im-chip-rm"
          aria-label={`移除 ${text}`}
          onClick={(e) => {
            e.stopPropagation()
            onRemove({ kind, id, label: display })
          }}
        >
          <IconClose size={10} />
        </button>
      )}
    </span>
  )
}

export function ImFileCard({
  file = null,
  attachment = null,
  inGrid = false,
  onPreview = null,
  onReference = null,
  onOpen = null,
}) {
  const item = file || attachment || {}
  const rawPath = String(item.path || item.title || item.name || 'untitled')
  const { dir, name } = useMemo(() => splitFilePath(rawPath), [rawPath])
  const title = item.title && !item.title.includes('/') ? item.title : name
  const sizeLabel = item.sizeLabel || formatFileBytes(item.size)
  const subtitle = item.subtitle || [dir ? dir.replace(/\/$/, '') : '', sizeLabel].filter(Boolean).join(' · ')
  const hasDiffStat = Number.isFinite(item.added) || Number.isFinite(item.removed)
  const previewHandler = onPreview || onOpen

  return (
    <div
      className={`fl-im-file${inGrid ? ' is-grid' : ''}`}
      data-im-file-card={rawPath}
      data-im-file-grid-item={inGrid ? 'true' : 'false'}
    >
      <div className="fl-im-file-ico" aria-hidden="true">
        <DshFileTypeIcon
          name={rawPath}
          size={20}
          fallback={<IconFile size={17} />}
        />
      </div>
      <div className="fl-im-file-body">
        <div className="fl-im-file-name" title={rawPath}>{title}</div>
        <div className="fl-im-file-meta">
          {subtitle && <span className="fl-im-file-dir" title={subtitle}>{subtitle}</span>}
          {hasDiffStat && (
            <span className="fl-im-file-stat dsh-fleet-num">
              {Number(item.added) > 0 && <span className="fl-im-add">+{item.added}</span>}
              {Number(item.removed) > 0 && <span className="fl-im-del">-{item.removed}</span>}
            </span>
          )}
        </div>
      </div>
      <div className="fl-im-file-acts">
        {typeof previewHandler === 'function' && (
          <ImTip label="预览文件">
            <button
              type="button"
              className="fl-im-fbtn"
              aria-label="预览文件"
              data-im-file-preview={rawPath}
              onClick={(e) => {
                e.stopPropagation()
                previewHandler(item)
              }}
            >
              <IconEye size={12} />
            </button>
          </ImTip>
        )}
        {typeof onReference === 'function' && (
          <ImTip label="引用到输入框">
            <button
              type="button"
              className="fl-im-fbtn"
              aria-label="引用文件"
              data-im-file-ref={rawPath}
              onClick={(e) => {
                e.stopPropagation()
                onReference(item)
              }}
            >
              <IconAt size={12} />
            </button>
          </ImTip>
        )}
      </div>
    </div>
  )
}

export function ImDiffCard({
  attachment = null,
  diff = null,
  onOpenFile = null,
  onCopyPatch = null,
}) {
  const item = attachment || diff || {}
  const [expanded, setExpanded] = useState(false)
  const title = item.title || item.path || '代码变更 Diff'
  const diffText = String(item.diff || item.preview || '')
  const files = Array.isArray(item.files) ? item.files : null
  const added = Number.isFinite(item.added) ? item.added : null
  const removed = Number.isFinite(item.removed) ? item.removed : null

  return (
    <div className="fl-im-diff-card" data-im-diff-card={item.path || item.id || title}>
      <div className="fl-im-diff-head">
        <span className="fl-im-diff-title">
          <IconDiff size={13} />
          <strong className="fl-im-diff-name" title={title}>{title}</strong>
          {(added != null || removed != null) && (
            <span className="fl-im-file-stat dsh-fleet-num">
              {added != null && <span className="fl-im-add">+{added}</span>}
              {removed != null && <span className="fl-im-del">-{removed}</span>}
            </span>
          )}
        </span>
        <button
          type="button"
          className="fl-im-diff-exp"
          data-im-diff-expand="true"
          onClick={() => setExpanded((v) => !v)}
        >
          <IconExpand size={11} />
          <span>{expanded ? '收起完整 Diff' : '展开完整 Diff'}</span>
        </button>
      </div>
      <div className="fl-im-diff-body">
        <UnifiedDiffViewer
          compact
          files={files}
          diffText={diffText}
          stat={item.stat || ''}
          onOpenFile={onOpenFile}
          onCopyPatch={onCopyPatch}
          emptyText="暂无 Diff 预览"
        />
      </div>
      {expanded && (
        <div
          className="fl-im-diff-modal-bd"
          data-im-diff-modal="true"
          role="dialog"
          aria-label={title}
          onClick={() => setExpanded(false)}
        >
          <div className="fl-im-diff-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fl-im-diff-modal-head">
              <span className="fl-im-diff-title">
                <IconDiff size={14} />
                <strong>{title}</strong>
              </span>
              <button
                type="button"
                className="fl-im-fbtn"
                aria-label="关闭完整 Diff"
                data-im-diff-close="true"
                onClick={() => setExpanded(false)}
              >
                <IconClose size={13} />
              </button>
            </div>
            <div className="fl-im-diff-modal-body">
              <UnifiedDiffViewer
                files={files}
                diffText={diffText}
                stat={item.stat || ''}
                defaultMode="split"
                onOpenFile={onOpenFile}
                onCopyPatch={onCopyPatch}
                emptyText="暂无 Diff 内容"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function ImInteractiveCard({
  card = null,
  attachment = null,
  onAction = null,
  disabled = false,
}) {
  const item = card || attachment || {}
  const tone = ['blue', 'amber', 'emerald', 'rose'].includes(item.tone) ? item.tone : 'blue'
  const fields = Array.isArray(item.fields) ? item.fields : []
  const actions = Array.isArray(item.actions) ? item.actions : []
  const resolved = item.resolvedAction || null

  return (
    <div
      className={`fl-im-icard fl-im-icard--${tone}`}
      data-im-interactive-card={item.id || item.title || 'card'}
      data-im-card-tone={tone}
    >
      <div className="fl-im-icard-bar" aria-hidden="true" />
      <div className="fl-im-icard-in">
        <div className="fl-im-icard-head">
          <strong className="fl-im-icard-title">{item.title || '协作卡片'}</strong>
          {item.status && !resolved && (
            <span className="fl-im-icard-status">{item.status}</span>
          )}
        </div>
        {item.summary && <p className="fl-im-icard-sum">{item.summary}</p>}
        {fields.length > 0 && (
          <div className="fl-im-icard-fields">
            {fields.slice(0, 6).map((f, idx) => (
              <div key={`${f.label || idx}-${idx}`} className="fl-im-icard-field">
                <span className="fl-im-icard-k">{f.label}</span>
                <span className="fl-im-icard-v">{f.value}</span>
              </div>
            ))}
          </div>
        )}
        {resolved ? (
          <div className="fl-im-icard-resolved" data-im-card-resolved="true">
            <IconCheckCircle size={12} />
            <span>
              {typeof resolved === 'string'
                ? `已处理：${resolved}`
                : `已处理：${resolved.label || resolved.actionId || resolved.id || '完成'}`}
            </span>
          </div>
        ) : actions.length > 0 && (
          <div className="fl-im-icard-acts">
            {actions.map((act) => {
              const style = act.style === 'primary' || act.style === 'danger' ? act.style : 'default'
              return (
                <button
                  key={act.id || act.label}
                  type="button"
                  disabled={disabled}
                  className={`fl-im-icard-btn fl-im-icard-btn--${style}`}
                  data-im-card-action={act.id || act.label}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (typeof onAction === 'function') onAction(act, item)
                  }}
                >
                  {act.label}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export function ImAttachmentList({
  attachments = [],
  onPreviewFile = null,
  onReferenceFile = null,
  onOpenFile = null,
  onCopyPatch = null,
  onCardAction = null,
  onSelectRef = null,
  cardDisabled = false,
}) {
  const [showAllFiles, setShowAllFiles] = useState(false)
  const list = Array.isArray(attachments) ? attachments.filter(Boolean) : []
  if (list.length === 0) return null

  const files = list.filter((a) => a.kind === 'file')
  const diffs = list.filter((a) => a.kind === 'diff')
  const cards = list.filter((a) => a.kind === 'card')
  const refs = list.filter((a) => a.kind === 'task' || a.kind === 'checkpoint')

  const isMultiFile = files.length >= 2
  const hiddenCount = isMultiFile && !showAllFiles && files.length > 4 ? files.length - 4 : 0
  const visibleFiles = hiddenCount > 0 ? files.slice(0, 4) : files

  return (
    <div className="fl-im-atts" data-im-attachments="true">
      {files.length === 1 && (
        <div className="fl-im-files-single" data-im-file-layout="single">
          <ImFileCard
            file={files[0]}
            onPreview={onPreviewFile}
            onReference={onReferenceFile}
            onOpen={onOpenFile}
          />
        </div>
      )}
      {isMultiFile && (
        <div className="fl-im-file-grid-wrap" data-im-file-layout="grid">
          <div className="fl-im-file-grid" data-im-file-grid="true">
            {visibleFiles.map((f, idx) => (
              <ImFileCard
                key={f.id || f.path || idx}
                file={f}
                inGrid
                onPreview={onPreviewFile}
                onReference={onReferenceFile}
                onOpen={onOpenFile}
              />
            ))}
          </div>
          {hiddenCount > 0 && (
            <button
              type="button"
              className="fl-im-file-more"
              data-im-file-overflow="true"
              onClick={() => setShowAllFiles(true)}
            >
              +{hiddenCount} 个文件，点击展开
            </button>
          )}
          {showAllFiles && files.length > 4 && (
            <button
              type="button"
              className="fl-im-file-more"
              data-im-file-collapse="true"
              onClick={() => setShowAllFiles(false)}
            >
              收起多余文件
            </button>
          )}
        </div>
      )}
      {diffs.map((d, idx) => (
        <ImDiffCard
          key={d.id || d.path || idx}
          attachment={d}
          onOpenFile={onOpenFile}
          onCopyPatch={onCopyPatch}
        />
      ))}
      {cards.map((c, idx) => (
        <ImInteractiveCard
          key={c.id || c.title || idx}
          card={c}
          disabled={cardDisabled}
          onAction={onCardAction}
        />
      ))}
      {refs.length > 0 && (
        <div className="fl-im-ref-row">
          {refs.map((r, idx) => (
            <ImReferenceChip
              key={r.id || r.title || idx}
              kind={r.kind}
              id={r.id || r.title}
              label={r.title || r.id}
              meta={r.subtitle || r.status || ''}
              onClick={onSelectRef}
            />
          ))}
        </div>
      )}
    </div>
  )
}
