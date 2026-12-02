import React, { useMemo } from 'react'
import { ImAttachmentList } from './im-attachment-cards.jsx'
import { ImMessageFeed, formatFeedTime } from './im-message-feed.jsx'
import { ImMentionComposer } from './im-mention-composer.jsx'
import { IconClose, IconMessage } from '../../fleet/icons.jsx'

export function ImThreadDrawer({
  open = false,
  parentMessage = null,
  replies = [],
  currentUser = 'user',
  isSelfMessage = null,
  members = [],
  bots = [],
  files = [],
  tasks = [],
  checkpoints = [],
  commands = [],
  sending = false,
  onClose = null,
  onSendReply = null,
  onToggleAck = null,
  onConvertToTask = null,
  onForward = null,
  onTogglePin = null,
  onPreviewFile = null,
  onReferenceFile = null,
  onOpenFile = null,
  onCopyPatch = null,
  onCardAction = null,
  onOpenTask = null,
  onClickReference = null,
}) {
  const threadReplies = useMemo(() => {
    if (!parentMessage?.id) return []
    const pid = String(parentMessage.id)
    return (Array.isArray(replies) ? replies : []).filter((m) => (
      m && String(m.threadParentId || '') === pid
    ))
  }, [replies, parentMessage?.id])

  if (!open || !parentMessage) return null

  const parentAttachments = Array.isArray(parentMessage.attachments) ? parentMessage.attachments : []
  const parentSender = String(parentMessage.senderName || parentMessage.sender || parentMessage.from || '成员')
  const parentTime = formatFeedTime(
    typeof parentMessage.at === 'number' ? parentMessage.at : Date.parse(parentMessage.at || '') || 0,
    true,
  )

  return (
    <aside
      className="fl-im-thread-drawer"
      data-im-thread-drawer="true"
      data-im-thread-parent={parentMessage.id}
      aria-label="话题回复抽屉"
    >
      <header className="fl-im-thread-head">
        <div className="fl-im-thread-title">
          <IconMessage size={14} />
          <strong>话题回复</strong>
          <span className="fl-im-thread-cnt dsh-fleet-num">{threadReplies.length} 条</span>
        </div>
        <button
          type="button"
          className="fl-im-fbtn"
          aria-label="关闭话题抽屉"
          data-im-thread-close="true"
          onClick={() => onClose?.()}
        >
          <IconClose size={13} />
        </button>
      </header>

      <div className="fl-im-thread-parent" data-im-thread-parent-box="true">
        <div className="fl-im-head">
          <span className="fl-im-sender">{parentSender}</span>
          {parentTime && <span className="fl-im-time dsh-fleet-num">{parentTime}</span>}
        </div>
        {parentMessage.text && (
          <div className="fl-im-thread-ptext">{parentMessage.text}</div>
        )}
        {parentAttachments.length > 0 && (
          <ImAttachmentList
            attachments={parentAttachments}
            onPreviewFile={onPreviewFile}
            onReferenceFile={onReferenceFile}
            onOpenFile={onOpenFile}
            onCopyPatch={onCopyPatch}
            onCardAction={(act, card) => onCardAction?.(act, card, parentMessage)}
            onSelectRef={onClickReference}
          />
        )}
      </div>

      <div className="fl-im-thread-body">
        <ImMessageFeed
          messages={threadReplies}
          currentUser={currentUser}
          isSelfMessage={isSelfMessage}
          members={members}
          bots={bots}
          showThreadReplies
          compact
          emptyText="暂无话题回复，在下方输入第一条回复"
          onToggleAck={onToggleAck}
          onConvertToTask={onConvertToTask}
          onForward={onForward}
          onTogglePin={onTogglePin}
          onPreviewFile={onPreviewFile}
          onReferenceFile={onReferenceFile}
          onOpenFile={onOpenFile}
          onCopyPatch={onCopyPatch}
          onCardAction={onCardAction}
          onOpenTask={onOpenTask}
          onClickReference={onClickReference}
        />
      </div>

      <div className="fl-im-thread-foot">
        <ImMentionComposer
          compact
          sending={sending}
          threadParentId={parentMessage.id}
          placeholder={`回复 ${parentSender} 的话题…`}
          members={members}
          bots={bots}
          files={files}
          tasks={tasks}
          checkpoints={checkpoints}
          commands={commands}
          onSend={(payload) => onSendReply?.({
            ...payload,
            threadParentId: parentMessage.id,
          })}
        />
      </div>
    </aside>
  )
}
