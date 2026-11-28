import { projectRadius, projectActivityScore } from './metrics.js'

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

function hash(value) {
  let h = 2166136261
  for (const ch of String(value ?? '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0 }
  return h / 4294967295
}

function gap(a, b) { return a.radius + b.radius + 0.6 }

export function layoutGalaxy(projects = [], options = {}) {
  const list = (Array.isArray(projects) ? projects : []).slice().sort((a, b) => {
    const score = projectActivityScore(b) - projectActivityScore(a)
    return score || String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
  })
  const radii = list.map((project) => projectRadius(project, list))
  const placed = list.map((project, index) => {
    const radius = radii[index]
    const distance = 1.18 * Math.sqrt(index + 0.5)
    const angle = index * GOLDEN_ANGLE
    return { id: String(project?.id ?? `project-${index}`), project, radius, x: distance * Math.cos(angle), y: (hash(project?.id) - 0.5) * 0.7 * radius, z: distance * Math.sin(angle) }
  })
  const iterations = Number.isInteger(options.iterations) ? options.iterations : 96
  for (let round = 0; round < iterations; round += 1) {
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i]; const b = placed[j]
        const dx = b.x - a.x; const dz = b.z - a.z
        const distance = Math.hypot(dx, dz) || 0.001
        const needed = gap(a, b)
        if (distance >= needed) continue
        const push = (needed - distance) * 0.5
        const nx = dx / distance; const nz = dz / distance
        a.x -= nx * push; a.z -= nz * push
        b.x += nx * push; b.z += nz * push
      }
      const weight = projectActivityScore(placed[i].project)
      const pull = 0.012 / (1 + 2 * weight)
      placed[i].x *= 1 - pull; placed[i].z *= 1 - pull
    }
  }
  for (let round = 0; round < 12; round += 1) {
    let moved = false
    for (let i = 0; i < placed.length; i += 1) for (let j = i + 1; j < placed.length; j += 1) {
      const a = placed[i]; const b = placed[j]; const dx = b.x - a.x; const dz = b.z - a.z
      const distance = Math.hypot(dx, dz) || 0.001; const needed = gap(a, b)
      if (distance >= needed) continue
      const push = (needed - distance) * 0.52; const nx = dx / distance; const nz = dz / distance
      a.x -= nx * push; a.z -= nz * push; b.x += nx * push; b.z += nz * push; moved = true
    }
    if (!moved) break
  }
  const totalWeight = placed.reduce((sum, item) => sum + Math.max(1, item.radius * item.radius), 0) || 1
  const center = placed.reduce((acc, item) => { const weight = Math.max(1, item.radius * item.radius); acc.x += item.x * weight; acc.y += item.y * weight; acc.z += item.z * weight; return acc }, { x: 0, y: 0, z: 0 })
  center.x /= totalWeight; center.y /= totalWeight; center.z /= totalWeight
  for (const item of placed) { item.x -= center.x; item.y -= center.y; item.z -= center.z }
  const bounds = placed.reduce((acc, item) => {
    acc.minX = Math.min(acc.minX, item.x - item.radius); acc.maxX = Math.max(acc.maxX, item.x + item.radius)
    acc.minY = Math.min(acc.minY, item.y - item.radius); acc.maxY = Math.max(acc.maxY, item.y + item.radius)
    acc.minZ = Math.min(acc.minZ, item.z - item.radius); acc.maxZ = Math.max(acc.maxZ, item.z + item.radius)
    return acc
  }, { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 })
  return { mode: 'galaxy', items: placed, bounds }
}

export function layoutHostSectors(projects = []) {
  const byHost = new Map()
  for (const project of Array.isArray(projects) ? projects : []) {
    for (const host of Array.isArray(project?.hosts) ? project.hosts : [{ hostKey: 'local' }]) {
      const key = host?.hostKey || 'local'; const list = byHost.get(key) || []; list.push(project); byHost.set(key, list)
    }
  }
  const hosts = [...byHost.entries()]
  const result = []
  hosts.forEach(([hostKey, list], hostIndex) => {
    const angle = hostIndex * (Math.PI * 2 / Math.max(1, hosts.length))
    const centerX = hosts.length === 1 ? 0 : Math.cos(angle) * 6
    const centerZ = hosts.length === 1 ? 0 : Math.sin(angle) * 6
    const layout = layoutGalaxy(list, { iterations: 18 })
    for (const item of layout.items) result.push({ ...item, hostKey, x: item.x + centerX, z: item.z + centerZ })
  })
  return { mode: 'sector', items: result, bounds: layoutGalaxy(result.map((item) => item.project)).bounds }
}

export function layoutProjects(projects, mode = 'galaxy', options = {}) {
  return mode === 'sector' ? layoutHostSectors(projects, options) : layoutGalaxy(projects, options)
}
