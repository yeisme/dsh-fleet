const array = (value) => Array.isArray(value) ? value : []

export function createMonitorScope({ projects = [], telemetry = null, selection = null, filters = {} } = {}) {
  return { projects: array(projects), telemetry, selection, filters: { ...filters } }
}

export function scopeForProject(scope, projectId) {
  const id = projectId == null ? null : String(projectId)
  const project = array(scope?.projects).find((item) => String(item?.id) === id) || null
  const telemetry = scope?.telemetry && typeof scope.telemetry === 'object' ? scope.telemetry : null
  const slice = telemetry?.projects?.[id] || telemetry?.byProject?.[id] || null
  return { ...scope, selection: project ? { type: 'project', id: project.id } : null, project, telemetry: slice || telemetry, filters: { ...(scope?.filters || {}), projectId: project?.id || null } }
}

export function scopeForHost(scope, hostKey) {
  const key = hostKey == null ? null : String(hostKey)
  const projects = array(scope?.projects).filter((project) => array(project?.hosts).some((host) => String(host?.hostKey) === key))
  const telemetry = scope?.telemetry && typeof scope.telemetry === 'object' ? scope.telemetry : null
  const slice = telemetry?.hosts?.[key] || telemetry?.byHost?.[key] || null
  return { ...scope, selection: key ? { type: 'host', id: key } : null, projects, telemetry: slice || telemetry, filters: { ...(scope?.filters || {}), hostKey: key } }
}

export function clearScope(scope) { return { ...scope, selection: null, filters: { ...(scope?.filters || {}), projectId: null, hostKey: null } } }

export function coverageBadge(coverage = {}, fallbackTotal = 0) {
  const total = Number.isFinite(coverage?.total) ? coverage.total : fallbackTotal
  const covered = Number.isFinite(coverage?.covered) ? coverage.covered : null
  const source = coverage?.source === 'server' ? 'L-B' : coverage?.source === 'client' ? 'L-A' : '未知来源'
  return { covered, total, source, label: covered === null ? '覆盖 —/' + total + ' · ' + source : '覆盖 ' + covered + '/' + total + ' · ' + source }
}

export function costDisplay(value = {}) {
  const cost = value?.cost && typeof value.cost === 'object' ? value.cost : null
  const amount = Number.isFinite(cost?.amount) ? cost.amount : Number.isFinite(value?.estCostUsd) ? value.estCostUsd : null
  if (amount === null) return { kind: 'null', label: '未配置价目表', amount: null }
  const kind = cost?.kind === 'ledger' ? 'ledger' : 'estimate'
  return { kind, amount, label: (kind === 'ledger' ? '账本' : '估算') + ' $' + amount.toFixed(2) }
}

export function sliceTelemetry(scope, selection) {
  if (!selection?.type) return scope?.telemetry || null
  if (selection.type === 'project') return scopeForProject(scope, selection.id).telemetry
  if (selection.type === 'host') return scopeForHost(scope, selection.id).telemetry
  return scope?.telemetry || null
}

export class MonitorScope {
  constructor(initial = {}) { this.value = createMonitorScope(initial); this.rootTelemetry = initial.telemetry || null; this.listeners = new Set() }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  snapshot() { return this.value }
  update(patch = {}) { if (patch.telemetry) this.rootTelemetry = patch.telemetry; this.value = createMonitorScope({ ...this.value, ...patch, telemetry: this.rootTelemetry, filters: { ...this.value.filters, ...(patch.filters || {}) } }); this.listeners.forEach((listener) => listener(this.value)); return this.value }
  selectProject(id) { this.value = scopeForProject({ ...this.value, telemetry: this.rootTelemetry }, id); this.listeners.forEach((listener) => listener(this.value)); return this.value }
  selectHost(key) { this.value = scopeForHost({ ...this.value, telemetry: this.rootTelemetry }, key); this.listeners.forEach((listener) => listener(this.value)); return this.value }
  clear() { this.value = clearScope(this.value); this.listeners.forEach((listener) => listener(this.value)); return this.value }
  chartData(selection = this.value.selection) { return sliceTelemetry(this.value, selection) }
}
