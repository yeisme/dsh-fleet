const finite = (value) => typeof value === 'number' && Number.isFinite(value)

export function percentile(values, fraction = 0.5) {
  const sorted = (Array.isArray(values) ? values : []).filter(finite).sort((a, b) => a - b)
  if (!sorted.length) return 0
  const index = Math.max(0, Math.min(sorted.length - 1, Math.round((sorted.length - 1) * fraction)))
  return sorted[index]
}

export function projectActivityScore(project = {}) {
  const summary = project.statusSummary || {}
  const active = Math.max(0, Number(summary.working) || 0) + Math.max(0, Number(summary.blocked) || 0) + Math.max(0, Number(summary.stalled) || 0)
  const tokens = Math.max(0, Number(project.tokens ?? project.tokenTotal) || 0)
  const changed = Math.max(0, Number(project.changedFiles) || 0)
  const signal = Math.log1p(active) + 0.55 * Math.log1p(tokens / 200000) + 0.3 * Math.log1p(changed)
  return 1 - Math.exp(-signal / 4)
}

export function projectRadius(project = {}, peers = []) {
  const score = projectActivityScore(project)
  const values = (Array.isArray(peers) ? peers : []).map(projectActivityScore).sort((a, b) => a - b)
  const rank = values.length >= 6 ? values.findIndex((value) => value >= score) / Math.max(1, values.length - 1) : score
  return 0.45 + 1.55 * (0.75 * score + 0.25 * Math.max(0, rank))
}

export function satelliteRadius(projectRadiusValue = 0.45) {
  return Math.max(0.12, Math.min(0.26, 0.085 * projectRadiusValue + 0.07))
}

export function toneForProject(project = {}) {
  if (project.tone) return project.tone
  if ((project.conflictCount || 0) > 0) return 'conflict'
  const summary = project.statusSummary || {}
  if ((summary.blocked || 0) > 0) return 'blocked'
  if ((summary.stalled || 0) > 0) return 'stalled'
  if ((summary.working || 0) > 0) return 'working'
  if ((summary.done || 0) > 0) return 'done'
  return 'dormant'
}

export function normalizeCoverage(coverage = {}, fallbackTotal = 0) {
  const total = Number.isFinite(coverage.total) ? Math.max(0, coverage.total) : fallbackTotal
  const covered = Number.isFinite(coverage.covered) ? Math.max(0, Math.min(total, coverage.covered)) : null
  return { covered, total, source: coverage.source || (covered === null ? 'unknown' : 'client') }
}

export function costState(value = {}) {
  const cost = value.cost && typeof value.cost === 'object' ? value.cost : null
  const amount = Number.isFinite(cost?.amount) ? cost.amount : Number.isFinite(value.estCostUsd) ? value.estCostUsd : null
  if (amount !== null) return { kind: cost?.kind === 'ledger' ? 'ledger' : 'estimate', amount, currency: cost?.currency || 'USD' }
  return { kind: 'null', amount: null, currency: null }
}
