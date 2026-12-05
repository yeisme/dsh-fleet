/**
 * Official `conversation.input.model.options` entry: `运行引擎`.
 *
 * Uses a `document.body`-portaled submenu with a native DOM `mousedown` guard
 * (`preventDefault` + `stopPropagation`) so clicking an ACP engine NEVER gets
 * swallowed by DSH ModelSelect's `onBlur` unmount.
 */
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ensureStyles,
  IconCheck,
  IconChevronRight,
  IconEngine,
  IconHistory,
} from '../ui/primitives.jsx'
import { useAcpState } from './store.js'

export function createModelOptionsComponent({ acpStore, getUiWorkspace }) {
  return function EngineModelOption({ sessionId, locked, dismiss, reportFailure, useWorkspaces }) {
    const snap = useAcpState(acpStore)
    const wsSnap = typeof useWorkspaces === 'function' ? useWorkspaces((s) => s) : null
    const binding = sessionId ? snap.bindings.get(sessionId) : null

    const [open, setOpen] = useState(false)
    const [busyId, setBusyId] = useState(null)
    const [pos, setPos] = useState({ top: 0, left: 0 })
    const rowRef = useRef(null)
    const subRef = useRef(null)
    const closeTimer = useRef(null)

    useEffect(() => { ensureStyles() }, [])

    // CRITICAL: native DOM mousedown guard blocks ModelSelect onBlur unmount & outside-close
    useEffect(() => {
      if (!open || !subRef.current) return
      const el = subRef.current
      const onMouseDown = (ev) => {
        ev.preventDefault?.()
        ev.stopPropagation?.()
      }
      el.addEventListener('mousedown', onMouseDown)
      return () => el.removeEventListener('mousedown', onMouseDown)
    }, [open])

    useEffect(() => () => { clearTimeout(closeTimer.current) }, [])

    function resolveWorkspaceContext() {
      const list = Array.isArray(wsSnap?.workspaces)
        ? wsSnap.workspaces
        : Array.isArray(wsSnap?.items)
          ? wsSnap.items
          : []
      if (binding?.workspaceId) {
        const matched = list.find((w) => w.id === binding.workspaceId)
        return { workspaceId: binding.workspaceId, cwd: matched?.path || binding.cwd || '' }
      }
      for (const w of list) {
        if (sessionId && Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId)) {
          return { workspaceId: w.id, cwd: w.path || '' }
        }
      }
      const first = list[0]
      return { workspaceId: first?.id || null, cwd: first?.path || '' }
    }

    function openSubmenu() {
      clearTimeout(closeTimer.current)
      const rect = rowRef.current?.getBoundingClientRect()
      if (rect) {
        const subW = 248
        const preferLeft = rect.left - subW - 8
        const left = preferLeft >= 12 ? preferLeft : Math.min(window.innerWidth - subW - 12, rect.right + 8)
        const maxTop = Math.max(12, window.innerHeight - 280)
        const top = Math.min(Math.max(12, rect.top - 8), maxTop)
        setPos({ top, left })
      }
      setOpen(true)
    }

    function scheduleClose() {
      clearTimeout(closeTimer.current)
      closeTimer.current = setTimeout(() => setOpen(false), 180)
    }

    async function handleSelectNative() {
      if (busyId) return
      if (binding?.shared && binding.activeEngine !== 'dsh-native' && sessionId) {
        setBusyId('dsh-native')
        try {
          const res = await acpStore.sdk.switchSessionEngine(sessionId, { targetEngine: 'dsh-native' })
          if (res?.binding) acpStore.upsertBinding(res.binding)
          setOpen(false)
          dismiss?.()
        } catch (err) {
          reportFailure?.(`无法切回 DSH 原生：${String(err?.message ?? err)}`)
        } finally {
          setBusyId(null)
        }
        return
      }
      setOpen(false)
      dismiss?.()
      if (!binding || binding.activeEngine === 'dsh-native') return
      const { workspaceId } = resolveWorkspaceContext()
      getUiWorkspace()?.startSession?.(workspaceId || undefined)
    }

    async function handleSelectPreset(preset) {
      if (!preset?.installed || busyId) return
      setBusyId(preset.id)
      try {
        // M6 In-place hot-swap for ordinary host-created DSH sessions (`!fleet-acp-*`)
        if (sessionId && !sessionId.startsWith('fleet-acp-')) {
          try {
            const res = await acpStore.sdk.switchSessionEngine(sessionId, { targetEngine: preset.id })
            if (res?.binding) {
              acpStore.upsertBinding(res.binding)
              setOpen(false)
              dismiss?.()
              return
            }
          } catch (err) {
            if (err?.code !== 'inplace_disabled' && err?.code !== 'agent_not_live') {
              throw err
            }
          }
        }
        const { workspaceId, cwd } = resolveWorkspaceContext()
        const res = await acpStore.sdk.spawnAcpSession({
          presetId: preset.id,
          workspaceId,
          cwd,
        })
        if (res?.binding) {
          acpStore.upsertBinding(res.binding)
          setOpen(false)
          dismiss?.()
          getUiWorkspace()?.openSession?.(res.binding.sessionId)
        }
      } catch (err) {
        reportFailure?.(`无法切换至 ${preset.label}：${String(err?.message ?? err)}`)
      } finally {
        setBusyId(null)
      }
    }

    async function handleSelectMode(mode) {
      if (!binding || !mode?.id || busyId) return
      setBusyId(`mode:${mode.id}`)
      try {
        const res = await acpStore.sdk.setAcpMode(binding.sessionId, mode.id)
        if (res?.binding) acpStore.upsertBinding(res.binding)
        setOpen(false)
        dismiss?.()
      } catch (err) {
        reportFailure?.(`无法切换模式：${String(err?.message ?? err)}`)
      } finally {
        setBusyId(null)
      }
    }

    function handleOpenHistory() {
      const { workspaceId, cwd } = resolveWorkspaceContext()
      setOpen(false)
      dismiss?.()
      acpStore.openHistoryPicker({ workspaceId, cwd })
    }

    function handleOpenHandoff() {
      if (!sessionId) return
      const { cwd } = resolveWorkspaceContext()
      setOpen(false)
      dismiss?.()
      acpStore.openHandoffModal({ sessionId, cwd })
    }

    async function handleForkToPreset(preset) {
      if (!sessionId || !preset?.installed || busyId) return
      setBusyId(`fork:${preset.id}`)
      try {
        const { workspaceId, cwd } = resolveWorkspaceContext()
        const res = await acpStore.sdk.forkAcpSession({
          sourceSessionId: sessionId,
          targetPresetId: preset.id,
          workspaceId,
          cwd,
        })
        if (res?.binding) {
          acpStore.upsertBinding(res.binding)
          setOpen(false)
          dismiss?.()
          getUiWorkspace()?.openSession?.(res.binding.sessionId)
        }
      } catch (err) {
        reportFailure?.(`分叉到 ${preset.label} 失败：${String(err?.message ?? err)}`)
      } finally {
        setBusyId(null)
      }
    }

    const isNativeActive = !binding || binding.activeEngine === 'dsh-native'
    const currentLabel = isNativeActive ? 'DSH 原生' : binding.engineLabel
    const presets = snap.presets || []
    const installed = presets.filter((p) => p.installed)
    const missing = presets.filter((p) => !p.installed)
    const modes = !isNativeActive && binding && !binding.readonly && Array.isArray(binding.modes) ? binding.modes : []

    const submenu = open && typeof document !== 'undefined' && document.body
      ? createPortal(
          <div
            ref={subRef}
            className="df-portal df-engine-submenu"
            style={{ top: pos.top, left: pos.left }}
            role="menu"
            aria-label="选择运行引擎"
            onMouseEnter={() => clearTimeout(closeTimer.current)}
            onMouseLeave={scheduleClose}
          >
            <button
              type="button"
              role="menuitem"
              className={`df-menu-row${isNativeActive ? ' is-selected' : ''}`}
              disabled={Boolean(busyId)}
              onClick={handleSelectNative}
            >
              <IconEngine family="dsh" size={14} />
              <span className="df-menu-label">DSH 原生</span>
              {busyId === 'dsh-native' ? <span className="df-menu-meta">切回中…</span> : isNativeActive && <IconCheck size={13} />}
            </button>

            <div className="df-menu-sep" />
            <div className="df-menu-group">ACP 智能体</div>

            {installed.map((preset) => {
              const selected = !isNativeActive && binding?.presetId === preset.id
              const isBusy = busyId === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitem"
                  className={`df-menu-row${selected ? ' is-selected' : ''}`}
                  disabled={Boolean(busyId)}
                  onClick={() => handleSelectPreset(preset)}
                >
                  <IconEngine family={preset.family} size={14} />
                  <span className="df-menu-label">{preset.label}</span>
                  <span className="df-menu-meta">
                    {isBusy ? '启动中…' : selected ? <IconCheck size={13} /> : '已安装'}
                  </span>
                </button>
              )
            })}

            {missing.map((preset) => (
              <div key={preset.id} className="df-menu-row is-disabled" aria-disabled="true">
                <IconEngine family={preset.family} size={14} />
                <span className="df-menu-label">{preset.label}</span>
                <span className="df-menu-meta">未安装</span>
              </div>
            ))}

            {modes.length > 0 && (
              <>
                <div className="df-menu-sep" />
                <div className="df-menu-group">执行模式</div>
                {modes.map((m) => {
                  const selected = binding?.currentModeId === m.id
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="menuitem"
                      className={`df-menu-row${selected ? ' is-selected' : ''}`}
                      disabled={Boolean(busyId)}
                      title={m.description || ''}
                      onClick={() => handleSelectMode(m)}
                    >
                      <span className="df-menu-label">{m.name}</span>
                      <span className="df-menu-meta">
                        {busyId === `mode:${m.id}` ? '切换中…' : selected ? <IconCheck size={13} /> : ''}
                      </span>
                    </button>
                  )
                })}
              </>
            )}

            {sessionId && installed.length > 0 && (
              <>
                <div className="df-menu-sep" />
                <div className="df-menu-group">带上下文分叉到</div>
                {installed.map((preset) => (
                  <button
                    key={`fork-${preset.id}`}
                    type="button"
                    role="menuitem"
                    className="df-menu-row"
                    disabled={Boolean(busyId)}
                    onClick={() => handleForkToPreset(preset)}
                  >
                    <IconEngine family={preset.family} size={13} />
                    <span className="df-menu-label">{preset.label}</span>
                    <span className="df-menu-meta">{busyId === `fork:${preset.id}` ? '分叉中…' : '分叉'}</span>
                  </button>
                ))}
              </>
            )}

            <div className="df-menu-sep" />
            <button
              type="button"
              role="menuitem"
              className="df-menu-row"
              onClick={handleOpenHistory}
            >
              <IconHistory size={14} />
              <span className="df-menu-label">导入历史对话…</span>
            </button>
            {sessionId && (
              <button
                type="button"
                role="menuitem"
                className="df-menu-row"
                onClick={handleOpenHandoff}
              >
                <IconEngine family="dsh" size={14} />
                <span className="df-menu-label">交接与便携导出…</span>
              </button>
            )}
          </div>,
          document.body,
        )
      : null

    return (
      <>
        <div className="df-engine-divider" />
        <button
          ref={rowRef}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={locked}
          className="df-engine-trigger"
          onMouseDown={(ev) => {
            ev.preventDefault()
            ev.stopPropagation()
          }}
          onMouseEnter={openSubmenu}
          onMouseLeave={scheduleClose}
          onClick={(ev) => {
            ev.preventDefault()
            ev.stopPropagation()
            openSubmenu()
          }}
        >
          <span className="df-engine-trigger-label">运行引擎</span>
          <span className="df-engine-trigger-val">
            <span>{currentLabel}</span>
            <IconChevronRight size={13} />
          </span>
        </button>
        {submenu}
      </>
    )
  }
}
