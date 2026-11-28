export function createCamera(mode = 'monitor') {
  const radius = mode === 'topology' ? 12.6 : 10.8
  return { theta: 0.62, phi: 1.06, radius, lookAt: { x: 0, y: 0, z: 0 }, targetTheta: 0.62, targetPhi: 1.06, targetRadius: radius, targetLookAt: { x: 0, y: 0, z: 0 } }
}

export function critSpring(value, velocity, target, omega, dt) {
  const delta = value - target; const e = Math.exp(-omega * Math.max(0, dt)); const t = (velocity + omega * delta) * dt
  return { value: target + (delta + t) * e, velocity: (velocity - omega * t) * e }
}

export function updateCamera(camera, dt = 1 / 60) {
  const next = { ...camera, lookAt: { ...camera.lookAt } }
  for (const key of ['theta', 'phi', 'radius']) { const spring = critSpring(camera[key], 0, camera[`target${key[0].toUpperCase()}${key.slice(1)}`], key === 'radius' ? 6 : 9, dt); next[key] = spring.value }
  for (const axis of ['x', 'y', 'z']) { const spring = critSpring(camera.lookAt[axis], 0, camera.targetLookAt[axis], 7, dt); next.lookAt[axis] = spring.value }
  return next
}

export function cameraPreset(camera, preset, bounds = {}) {
  const next = { ...camera, targetLookAt: { x: 0, y: 0, z: 0 } }
  if (preset === 'topology') { next.targetPhi = 0.18; next.targetRadius = 18 }
  else if (preset === 'focus') { next.targetRadius = Math.max(5.5, Math.min(14, (bounds.radius || 1) * 3.1)) }
  else if (preset === 'overview') { next.targetPhi = 1.06; next.targetRadius = Math.max(10.8, Math.min(80, (bounds.radius || 8) * 2.5)) }
  else if (preset === 'reset') { return createCamera('monitor') }
  return next
}
