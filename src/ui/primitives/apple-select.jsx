import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from './portal-root.js'

export function getFleetPortalRoot() {
  return getPortalRoot()
}
const POPOVER_SURFACE_TOKEN = '--fl-bg-popover-solid'

function CheckIcon() {
  return <svg className="dsh-fleet-apple-select-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.25 8.5 6.5 11.75 12.75 4.5" /></svg>
}

function ChevronIcon() {
  return <svg className="dsh-fleet-apple-select-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6 3.5 3.5L11.5 6" /><path d="m4.5 10 3.5-3.5 3.5 3.5" /></svg>
}

function optionLabel(option) {
  return option?.label ?? option?.value ?? ''
}

export function AppleSelect({
  value = '', options = [], onChange, placeholder = '选择', disabled = false,
  size = 'sm', variant = 'field', align = 'start', searchable = false,
  ariaLabel, title, className = '', style, emptyLabel = '暂无选项',
}) {
  const triggerRef = useRef(null)
  const listRef = useRef(null)
  const searchRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState(null)
  const selected = options.find((option) => String(option?.value) === String(value))
  const showSearch = searchable || options.length > 10
  const filteredOptions = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle) return options
    return options.filter((option) => (optionLabel(option) + ' ' + (option?.description ?? '')).toLocaleLowerCase().includes(needle))
  }, [options, query])
  const enabledIndexes = useMemo(() => filteredOptions.map((option, index) => option?.disabled ? -1 : index).filter((index) => index >= 0), [filteredOptions])

  function updatePosition() {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const viewportWidth = globalThis.innerWidth || document.documentElement.clientWidth || 1024
    const viewportHeight = globalThis.innerHeight || document.documentElement.clientHeight || 768
    const width = Math.max(rect.width, 220)
    const estimatedHeight = Math.min(360, Math.max(44, filteredOptions.length * 34 + (showSearch ? 48 : 8)))
    const top = rect.bottom + 4 + estimatedHeight <= viewportHeight ? rect.bottom + 4 : Math.max(8, rect.top - estimatedHeight - 4)
    const left = align === 'end' ? Math.min(Math.max(8, rect.right - width), viewportWidth - width - 8) : Math.min(Math.max(8, rect.left), viewportWidth - width - 8)
    setPosition({ top, left, width })
  }

  function openMenu() {
    if (disabled) return
    setOpen(true)
    setQuery('')
    const selectedIndex = options.findIndex((option) => String(option?.value) === String(value) && !option?.disabled)
    const firstEnabled = options.findIndex((option) => !option?.disabled)
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : firstEnabled)
  }

  function closeMenu() {
    setOpen(false)
    setQuery('')
    triggerRef.current?.focus()
  }

  function commit(index) {
    const option = filteredOptions[index]
    if (!option || option.disabled) return
    onChange?.(option.value)
    closeMenu()
  }

  function moveActive(direction) {
    if (!enabledIndexes.length) return
    const current = enabledIndexes.indexOf(activeIndex)
    const next = current < 0 ? 0 : (current + direction + enabledIndexes.length) % enabledIndexes.length
    setActiveIndex(enabledIndexes[next])
  }

  function onTriggerKeyDown(event) {
    if (event.key === 'ArrowDown') { event.preventDefault(); if (!open) openMenu(); else moveActive(1); return }
    if (event.key === 'ArrowUp') { event.preventDefault(); if (!open) openMenu(); else moveActive(-1); return }
    if (event.key === 'Home' && open) { event.preventDefault(); setActiveIndex(enabledIndexes[0] ?? -1); return }
    if (event.key === 'End' && open) { event.preventDefault(); setActiveIndex(enabledIndexes.at(-1) ?? -1); return }
    if (event.key === 'Escape' && open) { event.preventDefault(); closeMenu(); return }
    if ((event.key === 'Enter' || event.key === ' ') && open) { event.preventDefault(); commit(activeIndex); return }
    if ((event.key === 'Enter' || event.key === ' ') && !open) { event.preventDefault(); openMenu(); return }
    if (!open && event.key.length === 1 && /\S/.test(event.key)) {
      const match = options.findIndex((option) => !option?.disabled && optionLabel(option).toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()))
      if (match >= 0) { onChange?.(options[match].value); setActiveIndex(match) }
    }
  }

  useEffect(() => {
    if (!open) return undefined
    updatePosition()
    const onPointerDown = (event) => {
      if (!triggerRef.current?.contains(event.target) && !listRef.current?.contains(event.target)) closeMenu()
    }
    const onViewportChange = () => updatePosition()
    document.addEventListener('pointerdown', onPointerDown)
    globalThis.addEventListener?.('resize', onViewportChange)
    globalThis.addEventListener?.('scroll', onViewportChange, true)
    if (showSearch) globalThis.requestAnimationFrame?.(() => searchRef.current?.focus())
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      globalThis.removeEventListener?.('resize', onViewportChange)
      globalThis.removeEventListener?.('scroll', onViewportChange, true)
    }
  }, [open, showSearch, filteredOptions.length])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    listRef.current?.querySelector('[data-option-index="' + activeIndex + '"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, open])

  const portalRoot = open ? getFleetPortalRoot() : null
  const menu = open && portalRoot && position ? createPortal(
    <div ref={listRef} className="dsh-fleet-apple-select-popover" role="listbox" aria-label={ariaLabel || title || placeholder} style={{ top: position.top, left: position.left, minWidth: position.width }}>
      {showSearch && <input ref={searchRef} className="dsh-fleet-apple-select-search" value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0) }} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); closeMenu() } if (event.key === 'ArrowDown') { event.preventDefault(); moveActive(1) } if (event.key === 'ArrowUp') { event.preventDefault(); moveActive(-1) } if (event.key === 'Enter') { event.preventDefault(); commit(activeIndex) } }} placeholder="搜索" aria-label="搜索选项" />}
      <div className="dsh-fleet-apple-select-options">
        {filteredOptions.length === 0 ? <div className="dsh-fleet-apple-select-empty">{emptyLabel}</div> : filteredOptions.map((option, index) => (
          <React.Fragment key={String(option?.value) + '-' + index}>
            {option?.group && (index === 0 || filteredOptions[index - 1]?.group !== option.group) && <div className="dsh-fleet-apple-select-group" role="presentation">{option.group}</div>}
            <button type="button" role="option" aria-selected={String(option?.value) === String(value)} aria-disabled={option?.disabled || undefined} disabled={option?.disabled} data-option-index={index} className={'dsh-fleet-apple-select-option' + (index === activeIndex ? ' is-active' : '') + (String(option?.value) === String(value) ? ' is-selected' : '')} onMouseEnter={() => setActiveIndex(index)} onClick={() => commit(index)}>
              <span className="dsh-fleet-apple-select-option-copy"><span className="dsh-fleet-apple-select-option-label">{optionLabel(option)}</span>{option?.description && <span className="dsh-fleet-apple-select-option-description">{option.description}</span>}</span>
              {option?.badge && <span className="dsh-fleet-apple-select-option-badge">{option.badge}</span>}
              {String(option?.value) === String(value) && <CheckIcon />}
            </button>
          </React.Fragment>
        ))}
      </div>
    </div>, portalRoot,
  ) : null

  return <>
    <button ref={triggerRef} type="button" className={'dsh-fleet-apple-select dsh-fleet-apple-select--' + size + ' dsh-fleet-apple-select--' + variant + (open ? ' is-open' : '') + ' ' + className} style={style} disabled={disabled} title={title} aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} onClick={() => open ? closeMenu() : openMenu()} onKeyDown={onTriggerKeyDown}>
      <span className={'dsh-fleet-apple-select-value' + (selected ? '' : ' is-placeholder')}>{selected ? optionLabel(selected) : placeholder}</span>
      <ChevronIcon />
    </button>
    {menu}
  </>
}

export default AppleSelect
