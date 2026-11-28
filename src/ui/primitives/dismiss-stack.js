const PRIORITY = { selection: 1, dock: 2, preview: 3, popover: 4, palette: 5, modal: 6 }
let layers = []
let listening = false

function restoreFocus(layer) {
  const el = layer?.triggerEl
  if (el?.isConnected && typeof el.focus === 'function') el.focus()
  if (layer?.announce && typeof document !== 'undefined') {
    let live = document.querySelector('[data-fleet-dismiss-live]')
    if (!live) {
      live = document.createElement('div')
      live.dataset.fleetDismissLive = ''
      live.setAttribute('aria-live', 'polite')
      live.className = 'sr-only'
      document.body.appendChild(live)
    }
    live.textContent = layer.announce
  }
}

export function handleDismissKeyDown(event) {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
  if (event.target?.closest?.('[data-fleet-terminal]')) return
  const layer = layers[layers.length - 1]
  if (!layer) return
  if (typeof layer.onDismiss === 'function' && layer.onDismiss(event) === 'consumed') return
  layers.pop()
  event.preventDefault()
  restoreFocus(layer)
  if (!layers.length) stop()
}

function start() {
  if (listening || typeof document === 'undefined') return
  document.addEventListener('keydown', handleDismissKeyDown)
  listening = true
}
function stop() {
  if (!listening || typeof document === 'undefined') return
  document.removeEventListener('keydown', handleDismissKeyDown)
  listening = false
}

export function pushDismissLayer(layer) {
  const next = { ...layer, priority: PRIORITY[layer?.priority] ? layer.priority : 'popover' }
  layers = layers.filter((entry) => entry.id !== next.id)
  const rank = PRIORITY[next.priority]
  const index = layers.findIndex((entry) => PRIORITY[entry.priority] > rank)
  if (index === -1) layers.push(next)
  else layers.splice(index, 0, next)
  start()
  return () => popDismissLayer(next.id)
}
export function popDismissLayer(id) {
  const index = layers.findIndex((entry) => entry.id === id)
  if (index === -1) return null
  const [layer] = layers.splice(index, 1)
  restoreFocus(layer)
  if (!layers.length) stop()
  return layer
}
export function clearDismissStack() { layers = []; stop() }
export function getDismissStack() { return [...layers] }
export { PRIORITY as DISMISS_PRIORITY }
