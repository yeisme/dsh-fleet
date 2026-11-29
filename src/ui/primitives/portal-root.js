let portalRoot = null
let observer = null
let frame = 0

function themeSource() {
  const doc = globalThis.document
  const shell = doc?.querySelector?.('.dsh-fleet-root:not([data-fl-portal])')
  const root = doc?.documentElement
  return {
    theme: shell?.getAttribute('data-theme') || root?.getAttribute('data-theme') || '',
    dark: Boolean(shell?.classList?.contains('dark') || root?.classList?.contains('dark')),
  }
}

export function syncPortalTheme() {
  if (!portalRoot) return
  const { theme, dark } = themeSource()
  if (theme) portalRoot.setAttribute('data-theme', theme)
  else portalRoot.removeAttribute('data-theme')
  portalRoot.classList.toggle('dark', dark)
}

function scheduleSync() {
  if (frame) return
  const raf = globalThis.requestAnimationFrame || ((fn) => setTimeout(fn, 0))
  frame = raf(() => { frame = 0; syncPortalTheme() })
}

export function getPortalRoot() {
  const doc = globalThis.document
  if (!doc?.body) return null
  if (portalRoot?.isConnected) return portalRoot
  portalRoot = doc.createElement('div')
  portalRoot.dataset.flPortal = ''
  portalRoot.className = 'dsh-fleet-root'
  if (portalRoot.style) {
    portalRoot.style.position = 'fixed'
    portalRoot.style.inset = '0'
    portalRoot.style.width = '0'
    portalRoot.style.height = '0'
    portalRoot.style.minHeight = '0'
    portalRoot.style.overflow = 'visible'
    portalRoot.style.background = 'transparent'
    portalRoot.style.pointerEvents = 'none'
  }
  doc.body.appendChild(portalRoot)
  syncPortalTheme()
  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver(scheduleSync)
    observer.observe(doc.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-theme', 'class'] })
  }
  return portalRoot
}

export function destroyPortalRoot() {
  if (frame) {
    const cancel = globalThis.cancelAnimationFrame
    if (cancel) cancel(frame)
    frame = 0
  }
  observer?.disconnect()
  observer = null
  portalRoot?.remove()
  portalRoot = null
}
