import { useEffect, useRef } from 'react'

export function ComposerEditor({ value, onChange, onKeyDown, onSend, disabled = false, placeholder = '向 Agent 发送指令', contextRing = null }) {
  const ref = useRef(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = String(Math.min(180, Math.max(34, element.scrollHeight))) + 'px'
  }, [value])
  return (
    <form className="wb-composer-editor" onSubmit={onSend}>
      <div className="wb-composer-editor__row">
        <textarea ref={ref} value={value} rows={1} disabled={disabled} placeholder={placeholder} aria-label="向 Agent 发送指令" onChange={onChange} onKeyDown={onKeyDown} />
        {contextRing}
      </div>
      <div className="wb-composer-editor__actions"><button type="submit" disabled={disabled || !String(value ?? '').trim()} aria-label="发送消息">发送</button></div>
    </form>
  )
}
