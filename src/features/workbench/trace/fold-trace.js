import { classifyToolStep } from './tool-kinds.js'
export const MIN_RUN = 3
export function flatten(blocks = []) {
  return blocks.flatMap((block) => block?.type === 'exploration-capsule' ? block.steps : [block])
}
function capsule(run, index) {
  const counts = { read: 0, search: 0, list: 0, fetch: 0 }
  const paths = new Map()
  for (const step of run) {
    const kind = classifyToolStep(step); if (kind) counts[kind] += 1
    for (const path of (step.paths || step.path ? [ ...(step.paths || []), ...(step.path ? [step.path] : []) ] : [])) paths.set(path, (paths.get(path) || 0) + 1)
  }
  const duration = run.reduce((n, item) => n + (Number(item.ms || item.durationMs) || 0), 0)
  return { type: 'exploration-capsule', id: `exploration-${index}`, steps: run, counts, paths: [...paths.entries()].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([path]) => path), durationMs: duration, minRun: MIN_RUN }
}
export function fold(blocks = [], { minRun = MIN_RUN } = {}) {
  const result = []; let run = []; let seq = 0
  const flush = () => { if (run.length >= minRun) result.push(capsule(run, seq++)); else result.push(...run); run = [] }
  for (const block of blocks) {
    if (classifyToolStep(block)) run.push(block); else { flush(); result.push(block) }
  }
  flush(); return result
}
export function capsuleLabel(capsule) {
  const c = capsule?.counts || {}; const parts = [['read','读'],['search','搜'],['list','列'],['fetch','取']].filter(([key]) => c[key]).map(([key,label]) => `${label} ${c[key]}`)
  return `探索 ${capsule?.steps?.length || 0} 步 · ${parts.join(' / ')} · ${((capsule?.durationMs || 0) / 1000).toFixed(1)} s`
}
