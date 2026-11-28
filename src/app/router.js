const VIEWS = new Set(['monitor', 'topology', 'workbench', 'connections'])
const listeners = new Set()
let currentIntent = { view: 'monitor' }
let returnTo = []
const emit = () => listeners.forEach((listener) => listener(currentIntent))
const normalize = (intent) => {
  const next = intent && typeof intent === 'object' ? intent : {}
  return VIEWS.has(next.view) ? { ...next } : null
}
export function getRoute() { return { intent: { ...currentIntent }, returnTo: returnTo.map((entry) => ({ ...entry })) } }
export function subscribeRoute(listener) { listeners.add(listener); return () => listeners.delete(listener) }
export function navigate(intent) {
  const next = normalize(intent)
  if (!next) return { ok: false, notice: '目标视图不可用' }
  const anchor = next.returnTo || null
  if (anchor && normalize(anchor)) returnTo = [...returnTo, { ...anchor }].slice(-5)
  const { returnTo: _ignored, ...clean } = next
  currentIntent = clean
  emit()
  return { ok: true, intent: { ...currentIntent } }
}
export function goBack() {
  const target = returnTo.pop()
  if (!target) return { ok: false, notice: '没有可返回的视图' }
  const next = normalize(target)
  if (!next) return { ok: false, notice: '原对象已不存在' }
  currentIntent = next
  emit()
  return { ok: true, intent: { ...currentIntent } }
}
export function clearReturnTo() { returnTo = [] }
export { VIEWS as NAV_VIEWS }
