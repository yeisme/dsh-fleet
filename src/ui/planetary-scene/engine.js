import * as THREE from '../../vendor/three-slim.js'
import { layoutProjects } from './layout.js'
import { createCamera, updateCamera, cameraPreset } from './camera.js'
import { pickPoint, pickRect } from './pick.js'
import { projectLayout } from './projection.js'
import { generateSurfaceLuma, LIGHTING_RECIPES } from './textures.js'

const TONE_COLORS = Object.freeze({ conflict: 0xff453a, blocked: 0xff9f0a, stalled: 0xff6967, working: 0x0a84ff, done: 0x30d158, dormant: 0x98989d })
const finite = (value) => typeof value === 'number' && Number.isFinite(value)

function modelProjects(model) { return Array.isArray(model?.projects) ? model.projects : [] }

export class PlanetaryEngine {
  constructor({ host = null, mode = 'monitor', onSelect, onHover, onFocus, preferCanvas = false } = {}) {
    this.host = host
    this.mode = 'canvas25d'
    this.layoutMode = 'galaxy'
    this.camera = createCamera(mode)
    this.model = { projects: [], links: [] }
    this.layout = layoutProjects([], this.layoutMode)
    this.selection = null
    this.filter = {}
    this.paused = false
    this.destroyed = false
    this.onSelect = onSelect
    this.onHover = onHover
    this.onFocus = onFocus
    this.rebuildCount = 0
    this.diffCount = 0
    this.frameCount = 0
    this.lastFrameAt = 0
    this.pointer = { active: false, x: 0, y: 0, mode: 'orbit' }
    this.scene = null
    this.renderer = null
    this.camera3d = null
    this.projectMeshes = new Map()
    this.canvas = null
    this.contextLost = false
    this._boundResize = () => this.resize()
    this._boundFrame = (time) => this.frame(time)
    this._boundPointer = (event) => this.handlePointer(event)
    this._boundContextLost = (event) => { event.preventDefault(); this.contextLost = true; this.mode = 'canvas25d'; this.drawCanvas() }
    this._boundContextRestored = () => { this.contextLost = false; this.tryWebgl(); this.setModel(this.model) }
    if (host) this.mount(host, preferCanvas)
  }

  mount(host, preferCanvas = false) {
    this.host = host
    this.canvas = host.ownerDocument?.createElement?.('canvas') || null
    if (!this.canvas) return
    this.canvas.setAttribute('role', 'img')
    this.canvas.setAttribute('aria-label', '项目行星星系')
    this.canvas.style.width = '100%'; this.canvas.style.height = '100%'; this.canvas.style.display = 'block'
    host.replaceChildren(this.canvas)
    this.canvas.addEventListener('pointerdown', this._boundPointer)
    this.canvas.addEventListener('pointermove', this._boundPointer)
    this.canvas.addEventListener('pointerup', this._boundPointer)
    this.canvas.addEventListener('pointercancel', this._boundPointer)
    this.canvas.addEventListener('wheel', this._boundPointer, { passive: false })
    this.canvas.addEventListener('pointerleave', () => this.onHover?.(null))
    this.canvas.addEventListener('webglcontextlost', this._boundContextLost)
    this.canvas.addEventListener('webglcontextrestored', this._boundContextRestored)
    globalThis.window?.addEventListener?.('resize', this._boundResize)
    if (!preferCanvas) this.tryWebgl()
    this.resize()
    this.raf = globalThis.requestAnimationFrame?.(this._boundFrame) || null
  }

  tryWebgl() {
    if (!this.canvas || typeof document === 'undefined') return false
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
      this.renderer.setPixelRatio(Math.min(globalThis.window?.devicePixelRatio || 1, 2))
      this.scene = new THREE.Scene()
      this.camera3d = new THREE.PerspectiveCamera(38, 1, 0.1, 400)
      this.camera3d.position.set(0, 5.8, 10.8)
      this.mode = 'webgl'
      this.rebuildSceneObjects()
      return true
    } catch {
      try { this.renderer?.dispose?.() } catch { /* ignore */ }
      this.renderer = null; this.scene = null; this.mode = 'canvas25d'
      return false
    }
  }

  setModel(model = {}) {
    const next = { projects: modelProjects(model), links: Array.isArray(model.links) ? model.links : [] }
    const oldIds = new Set(this.model.projects.map((project) => String(project?.id)))
    const newIds = new Set(next.projects.map((project) => String(project?.id)))
    const topologyChanged = oldIds.size !== newIds.size || [...oldIds].some((id) => !newIds.has(id))
    this.model = next
    this.layout = layoutProjects(next.projects, this.layoutMode)
    this.diffCount += 1
    if (this.mode === 'webgl' && topologyChanged) this.rebuildSceneObjects()
    else if (this.mode === 'webgl') this.updateSceneObjects()
    this.drawCanvas()
    return { topologyChanged, projectCount: next.projects.length }
  }

  rebuildSceneObjects() {
    if (!this.scene) return
    for (const mesh of this.projectMeshes.values()) { try { mesh.geometry?.dispose?.(); mesh.material?.dispose?.() } catch { /* ignore */ }; this.scene.remove(mesh) }
    this.projectMeshes.clear()
    for (const item of this.layout.items) {
      const geometry = new THREE.SphereGeometry(item.radius, item.radius > 1 ? 24 : 16, item.radius > 1 ? 16 : 12)
      const tone = TONE_COLORS[item.project?.tone] ?? TONE_COLORS.dormant
      const material = new THREE.MeshStandardMaterial({ color: tone, roughness: 0.52, metalness: 0.08 })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(item.x, item.y, item.z); mesh.userData.planetId = item.id
      this.scene.add(mesh); this.projectMeshes.set(item.id, mesh)
    }
    this.rebuildCount += 1
  }

  updateSceneObjects() {
    for (const item of this.layout.items) {
      const mesh = this.projectMeshes.get(item.id)
      if (!mesh) continue
      mesh.position.set(item.x, item.y, item.z)
      mesh.material?.color?.setHex?.(TONE_COLORS[item.project?.tone] ?? TONE_COLORS.dormant)
    }
  }

  setSelection(selection) { this.selection = selection || null; if (selection?.id) this.flyTo(selection.id); this.drawCanvas() }
  setFilter(filter = {}) { this.filter = { ...filter }; this.drawCanvas() }
  setTheme(isDark) { this.theme = isDark ? 'quartz' : 'porcelain'; if (this.renderer) this.renderer.setClearColor?.(isDark ? 0x111319 : 0xf4f7fc, 0); this.drawCanvas() }
  setLayoutMode(mode = 'galaxy') { this.layoutMode = mode === 'sector' ? 'sector' : 'galaxy'; this.layout = layoutProjects(this.model.projects, this.layoutMode); if (this.mode === 'webgl') this.rebuildSceneObjects(); this.drawCanvas() }
  orbit(deltaX = 0, deltaY = 0) { this.camera.targetTheta += deltaX * 0.0085; this.camera.targetPhi = Math.max(0.18, Math.min(1.5, this.camera.targetPhi + deltaY * 0.007)); this.drawCanvas() }
  pan(deltaX = 0, deltaY = 0) { this.camera.targetLookAt = { ...this.camera.targetLookAt, x: this.camera.targetLookAt.x - deltaX * 0.01, y: this.camera.targetLookAt.y + deltaY * 0.01 }; this.drawCanvas() }
  zoom(delta = 0) { this.camera.targetRadius = Math.max(4.4, Math.min(80, this.camera.targetRadius * Math.exp(delta * 0.0011))); this.drawCanvas() }
  flyTo(target) {
    const item = this.layout.items.find((entry) => entry.id === String(target) || entry.project?.id === target)
    if (!item) return false
    this.camera.targetLookAt = { x: item.x, y: item.y, z: item.z }; this.camera.targetRadius = Math.max(5.5, Math.min(14, item.radius * 3.1)); this.onFocus?.(item.project || item); return true
  }
  pickRect(rect) { return pickRect(rect, this.projected || []) }
  pause() { this.paused = true }
  resume() { this.paused = false }
  resize() {
    if (!this.canvas) return
    const width = Math.max(240, this.host?.clientWidth || 480); const height = Math.max(180, this.host?.clientHeight || 340)
    this.canvas.width = Math.round(width * (globalThis.window?.devicePixelRatio || 1)); this.canvas.height = Math.round(height * (globalThis.window?.devicePixelRatio || 1))
    if (this.renderer) { this.renderer.setSize(width, height, false); if (this.camera3d) { this.camera3d.aspect = width / height; this.camera3d.updateProjectionMatrix() } }
    this.drawCanvas()
  }
  frame(time = performance.now()) {
    if (this.destroyed) return
    const dt = Math.min(0.1, Math.max(0, (time - this.lastFrameAt) / 1000 || 1 / 60)); this.lastFrameAt = time
    if (!this.paused) { this.camera = updateCamera(this.camera, dt); this.frameCount += 1; if (this.mode === 'webgl' && this.renderer && this.scene && this.camera3d) { this.camera3d.position.set(this.camera.lookAt.x, this.camera.lookAt.y + this.camera.radius * 0.48, this.camera.lookAt.z + this.camera.radius); this.camera3d.lookAt(this.camera.lookAt.x, this.camera.lookAt.y, this.camera.lookAt.z); this.renderer.render(this.scene, this.camera3d) } else this.drawCanvas() }
    this.raf = globalThis.requestAnimationFrame?.(this._boundFrame) || null
  }
  drawCanvas() {
    if (!this.canvas || this.mode === 'webgl') return
    const ctx = this.canvas.getContext?.('2d'); if (!ctx) return
    const width = this.canvas.clientWidth || this.canvas.width || 480; const height = this.canvas.clientHeight || this.canvas.height || 340
    ctx.clearRect(0, 0, width, height); ctx.fillStyle = this.theme === 'quartz' ? '#111319' : '#f4f7fc'; ctx.fillRect(0, 0, width, height)
    this.projected = projectLayout(this.layout, this.camera, width, height)
    for (const item of this.projected) {
      const tone = item.project?.tone || 'dormant'; const color = { conflict: '#ff453a', blocked: '#ff9f0a', stalled: '#ff6967', working: '#0a84ff', done: '#30d158', dormant: '#98989d' }[tone] || '#98989d'
      const radius = Math.max(5, Math.min(42, item.radius * item.screen.scale * 0.06)); ctx.globalAlpha = this.filter?.hiddenShells === false || item.project?.shells?.count === 0 ? 1 : 0.96; ctx.fillStyle = color; ctx.beginPath(); ctx.arc(item.screen.sx, item.screen.sy, radius, 0, Math.PI * 2); ctx.fill();
      if (item.id === this.selection?.id) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke() }
      ctx.fillStyle = this.theme === 'quartz' ? '#f5f5f7' : '#1d1d1f'; ctx.font = '12px system-ui'; ctx.fillText(String(item.project?.name || item.id), item.screen.sx + radius + 5, item.screen.sy + 4)
    }
    ctx.globalAlpha = 1
  }
  handlePointer(event) {
    const rect = this.canvas?.getBoundingClientRect?.() || { left: 0, top: 0 }; const x = event.clientX - rect.left; const y = event.clientY - rect.top
    if (event.type === 'wheel') { event.preventDefault?.(); this.zoom(event.deltaY || 0); return }
    if (event.type === 'pointerdown') { this.pointer = { active: true, moved: false, item: pickPoint(x, y, this.projected || []), x, y, mode: event.shiftKey ? 'pan' : 'orbit' }; this.canvas?.setPointerCapture?.(event.pointerId); return }
    if (event.type === 'pointerup' || event.type === 'pointercancel') { const clickItem = event.type === 'pointerup' && !this.pointer.moved ? this.pointer.item : null; this.pointer.active = false; this.canvas?.releasePointerCapture?.(event.pointerId); if (clickItem) { this.selection = { id: clickItem.id }; this.onSelect?.(clickItem.project || clickItem); this.drawCanvas() } return }
    if (event.type === 'pointermove' && this.pointer.active) { const dx = x - this.pointer.x; const dy = y - this.pointer.y; this.pointer.x = x; this.pointer.y = y; if (Math.hypot(dx, dy) > 2) this.pointer.moved = true; this.pointer.mode === 'pan' ? this.pan(dx, dy) : this.orbit(dx, dy); return }
    const item = pickPoint(x, y, this.projected || [])
    if (event.type === 'pointermove') { this.onHover?.(item?.project || null); return }
    if (event.type === 'pointerdown' && item) { this.selection = { id: item.id }; this.onSelect?.(item.project || item); this.drawCanvas() }
  }
  getProjected() { return this.projected || projectLayout(this.layout, this.camera, this.canvas?.clientWidth || 480, this.canvas?.clientHeight || 340) }
  getStats() { return { mode: this.mode, rebuilds: this.rebuildCount, diffs: this.diffCount, frames: this.frameCount, drawCalls: this.mode === 'webgl' ? this.projectMeshes.size : 0, recipe: LIGHTING_RECIPES[this.theme === 'quartz' ? 'quartz' : 'porcelain'] } }
  dispose() {
    this.destroyed = true; if (this.raf && globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame(this.raf); globalThis.window?.removeEventListener?.('resize', this._boundResize); this.canvas?.removeEventListener?.('pointerdown', this._boundPointer); this.canvas?.removeEventListener?.('pointermove', this._boundPointer); this.canvas?.removeEventListener?.('pointerup', this._boundPointer); this.canvas?.removeEventListener?.('pointercancel', this._boundPointer); this.canvas?.removeEventListener?.('wheel', this._boundPointer); this.canvas?.removeEventListener?.('webglcontextlost', this._boundContextLost); this.canvas?.removeEventListener?.('webglcontextrestored', this._boundContextRestored)
    for (const mesh of this.projectMeshes.values()) { try { mesh.geometry?.dispose?.(); mesh.material?.dispose?.() } catch { /* ignore */ } }
    this.projectMeshes.clear(); try { this.renderer?.dispose?.() } catch { /* ignore */ }; this.renderer = null; this.scene = null
  }
}
