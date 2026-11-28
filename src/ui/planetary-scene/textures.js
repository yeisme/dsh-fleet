export function hashSeed(value) {
  let hash = 2166136261
  for (const char of String(value ?? '')) { hash ^= char.codePointAt(0); hash = Math.imul(hash, 16777619) >>> 0 }
  return hash >>> 0
}

export function generateSurfaceLuma({ seed = 1, width = 64, height = 32 } = {}) {
  let state = hashSeed(seed) || 1
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967295 }
  const bands = 5 + Math.floor(next() * 5); const pixels = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const v = (y + 0.5) / height; const u = (x + 0.5) / width
    const luma = 0.2 + 0.66 * (0.5 + 0.5 * Math.sin(Math.PI * 2 * (v * bands + Math.sin(u * Math.PI * 2) * 0.12)))
    const offset = (y * width + x) * 4; pixels[offset] = luma * 255; pixels[offset + 1] = (0.5 + luma * 0.5) * 255; pixels[offset + 2] = Math.max(0, Math.sin(u * Math.PI * 10)) * 255; pixels[offset + 3] = 255
  }
  return pixels
}

export const LIGHTING_RECIPES = Object.freeze({
  porcelain: Object.freeze({ toneMapping: 'NeutralToneMapping', atmosphereBlend: 'normal', contactShadow: true }),
  quartz: Object.freeze({ toneMapping: 'ACESFilmicToneMapping', atmosphereBlend: 'additive', starfield: true }),
})
