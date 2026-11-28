export function projectPoint(point, camera, width, height) {
  const theta = camera?.theta ?? 0.62; const phi = camera?.phi ?? 1.06; const radius = camera?.radius ?? 10.8
  const lookAt = camera?.lookAt || { x: 0, y: 0, z: 0 }
  const cx = lookAt.x + radius * Math.sin(phi) * Math.cos(theta)
  const cy = lookAt.y + radius * Math.cos(phi)
  const cz = lookAt.z + radius * Math.sin(phi) * Math.sin(theta)
  let fx = lookAt.x - cx; let fy = lookAt.y - cy; let fz = lookAt.z - cz
  const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl
  let rx = -fz; let rz = fx; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl
  const ux = -rz * fy; const uy = rz * fx - rx * fz; const uz = rx * fy
  const dx = point.x - cx; const dy = point.y - cy; const dz = point.z - cz
  const vx = dx * rx + dz * rz; const vy = dx * ux + dy * uy + dz * uz; const vz = dx * fx + dy * fy + dz * fz
  if (vz <= 0.1) return null
  const scale = Math.min(width, height) * 1.15 / vz
  return { sx: width / 2 + vx * scale, sy: height / 2 - vy * scale, depth: vz, scale }
}

export function projectLayout(layout, camera, width, height) {
  return (layout?.items || []).map((item) => ({ ...item, screen: projectPoint(item, camera, width, height) })).filter((item) => item.screen)
}
