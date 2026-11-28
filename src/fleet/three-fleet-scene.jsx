/**
 * Three.js WebGL 3D Fleet Spatial Galaxy + Graceful 2.5D Canvas Constellation Fallback (V8).
 *
 * - Lazily requires ONLY tree-shaken `three` primitives inside `loadThree()` so Node SSR
 *   and `loader-sim` NEVER execute browser WebGL code at load time.
 * - Restrained Apple macOS Sequoia spatial craft: porcelain-silver atmosphere in Light mode,
 *   deep obsidian twilight in Quartz Dark, frosted translucent host orbital rings, luminous
 *   jewel spheres with breathing status halos, smooth cubic/quadratic Bezier arcs with gliding
 *   micro-photons, built-in damped spherical orbit camera, and smooth fly-to on click.
 * - 1st click on an agent node calls `onInspectPane?.(pane)` (pops `NodeDetailSheet` — NEVER
 *   jumps abruptly!); double-click calls `onOpenPane?.(pane.id)`.
 * - Automatic headless/no-GPU fallback: if `WebGLRenderer` fails or loses context, seamlessly
 *   switches to an interactive 2.5D Perspective HTML5 Canvas Constellation with identical orbit,
 *   zoom, hover tooltip, and 1st-click / double-click picking!
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  build3DFleetGraphData,
  getMacPalette,
  hexToRgba,
} from './chart-options.js'
import { useIsDarkTheme } from './echarts-suite.jsx'
import {
  AgentGlyph,
  IconCompass,
  IconCube3D,
  IconMaximize,
  IconOrbit,
  IconServer,
  IconTarget,
  IconZoomIn,
  IconZoomOut,
} from './icons.jsx'

let cachedThree = null

/**
 * Browser-only lazy Three.js module loader (mirrors `loadXtermModules` in `xterm-terminal.jsx`).
 * Bundled statically by `Bun.build` into `client.js` with zero external host requires.
 */
export function loadThree() {
  if (cachedThree) return cachedThree
  if (typeof globalThis.document === 'undefined') return null
  try {
    // eslint-disable-next-line no-undef
    const T = require('three')
    cachedThree = {
      Scene: T.Scene,
      PerspectiveCamera: T.PerspectiveCamera,
      WebGLRenderer: T.WebGLRenderer,
      Color: T.Color,
      AmbientLight: T.AmbientLight,
      DirectionalLight: T.DirectionalLight,
      PointLight: T.PointLight,
      Group: T.Group,
      Mesh: T.Mesh,
      SphereGeometry: T.SphereGeometry,
      OctahedronGeometry: T.OctahedronGeometry,
      TorusGeometry: T.TorusGeometry,
      RingGeometry: T.RingGeometry,
      MeshPhysicalMaterial: T.MeshPhysicalMaterial,
      MeshStandardMaterial: T.MeshStandardMaterial,
      MeshBasicMaterial: T.MeshBasicMaterial,
      BufferGeometry: T.BufferGeometry,
      Float32BufferAttribute: T.Float32BufferAttribute,
      Line: T.Line,
      LineBasicMaterial: T.LineBasicMaterial,
      Points: T.Points,
      PointsMaterial: T.PointsMaterial,
      QuadraticBezierCurve3: T.QuadraticBezierCurve3,
      Vector3: T.Vector3,
      Vector2: T.Vector2,
      Raycaster: T.Raycaster,
      SRGBColorSpace: T.SRGBColorSpace,
    }
    return cachedThree
  } catch {
    return null
  }
}

const STATUS_LABELS = {
  working: '运行中',
  blocked: '待审批',
  done: '已完成',
  stalled: '停滞',
  idle: '空闲',
  shell: '终端',
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function formatCompactTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

function createInitialOrbit(mode) {
  const defaultRadius = mode === 'topology' ? 12.6 : 10.8
  return {
    theta: 0.62,
    phi: 1.06,
    radius: defaultRadius,
    targetTheta: 0.62,
    targetPhi: 1.06,
    targetRadius: defaultRadius,
    lookAt: { x: 0, y: 0, z: 0 },
    targetLookAt: { x: 0, y: 0, z: 0 },
  }
}

function createStarfieldSeeds(count = 130) {
  const stars = []
  let s = 42197
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967295
  }
  for (let i = 0; i < count; i += 1) {
    const r = 11 + next() * 14
    const theta = next() * Math.PI * 2
    const phi = Math.acos(2 * next() - 1)
    stars.push({
      x: r * Math.sin(phi) * Math.cos(theta),
      y: r * Math.cos(phi) * 0.62,
      z: r * Math.sin(phi) * Math.sin(theta),
      size: 0.8 + next() * 1.6,
      alpha: 0.25 + next() * 0.5,
    })
  }
  return stars
}

const STARFIELD_SEEDS = createStarfieldSeeds(130)

/**
 * Project a 3D world point through our damped spherical perspective camera
 * for the interactive 2.5D HTML5 Canvas fallback.
 */
function projectPoint3D(pt, cam, width, height) {
  const cx = cam.lookAt.x + cam.radius * Math.sin(cam.phi) * Math.cos(cam.theta)
  const cy = cam.lookAt.y + cam.radius * Math.cos(cam.phi)
  const cz = cam.lookAt.z + cam.radius * Math.sin(cam.phi) * Math.sin(cam.theta)

  // Camera basis vectors (forward, right, up)
  let fx = cam.lookAt.x - cx
  let fy = cam.lookAt.y - cy
  let fz = cam.lookAt.z - cz
  const fLen = Math.hypot(fx, fy, fz) || 1
  fx /= fLen
  fy /= fLen
  fz /= fLen

  // Right = normalize(forward x worldUp(0,1,0))
  let rx = -fz
  let ry = 0
  let rz = fx
  const rLen = Math.hypot(rx, ry, rz) || 1
  rx /= rLen
  rz /= rLen

  // Up = right x forward
  const ux = ry * fz - rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy - ry * fx

  const dx = pt.x - cx
  const dy = pt.y - cy
  const dz = pt.z - cz

  const vx = dx * rx + dy * ry + dz * rz
  const vy = dx * ux + dy * uy + dz * uz
  const vz = dx * fx + dy * fy + dz * fz

  if (vz <= 0.4) return null

  const fovScale = Math.min(width, height) * 1.15
  const scale = fovScale / vz
  return {
    sx: width / 2 + vx * scale,
    sy: height / 2 - vy * scale,
    depth: vz,
    scale,
  }
}

export function ThreeFleetScene({
  state,
  telemetry = null,
  now = Date.now(),
  selectedId = null,
  mode = 'monitor',
  height = 340,
  activeMachine = null,
  onInspectPane = null,
  onOpenPane = null,
  onHoverPane = null,
}) {
  const isDark = useIsDarkTheme()
  const palette = getMacPalette(isDark)

  const [orbitPaused, setOrbitPaused] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [engineMode, setEngineMode] = useState('webgl') // 'webgl' | 'canvas25d'
  const [hoveredInfo, setHoveredInfo] = useState(null) // { node, x, y }

  const containerRef = useRef(null)
  const canvasHostRef = useRef(null)
  const fallbackCanvasRef = useRef(null)
  const orbitRef = useRef(createInitialOrbit(mode))
  const pointerStateRef = useRef({
    dragging: false,
    hovering: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    movedDist: 0,
    pointerNdcX: -99,
    pointerNdcY: -99,
    localX: 0,
    localY: 0,
  })
  const projectedNodesRef = useRef([]) // For 2.5D canvas fallback hit testing
  const hoveredNodeIdRef = useRef(null)

  const reducedMotionRef = useRef(false)
  useEffect(() => {
    try {
      const mq = globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')
      reducedMotionRef.current = Boolean(mq?.matches)
      const onChange = () => { reducedMotionRef.current = Boolean(mq?.matches) }
      mq?.addEventListener?.('change', onChange)
      return () => mq?.removeEventListener?.('change', onChange)
    } catch {
      return undefined
    }
  }, [])

  const graph = useMemo(
    () =>
      build3DFleetGraphData({
        panes: state?.panes ?? [],
        machines: telemetry?.machines ?? state?.machines ?? [],
        telemetry,
        now,
        activeMachine,
      }),
    [state?.panes, state?.machines, telemetry, now, activeMachine],
  )

  const latestRef = useRef({
    graph,
    isDark,
    palette,
    selectedId,
    orbitPaused,
    onInspectPane,
    onOpenPane,
    onHoverPane,
    mode,
  })
  latestRef.current = {
    graph,
    isDark,
    palette,
    selectedId,
    orbitPaused,
    onInspectPane,
    onOpenPane,
    onHoverPane,
    mode,
  }

  // Smooth fly-to whenever selectedId updates
  useEffect(() => {
    if (!selectedId) return
    const targetNode = graph.nodes.find((n) => n.paneId === selectedId)
    if (!targetNode) return
    const orb = orbitRef.current
    orb.targetLookAt = { x: targetNode.x * 0.72, y: targetNode.y * 0.72, z: targetNode.z * 0.72 }
    orb.targetRadius = clamp(orb.targetRadius, 5.8, 9.6)
  }, [selectedId, graph.nodes])

  const handleResetView = useCallback(() => {
    const fresh = createInitialOrbit(mode)
    const orb = orbitRef.current
    orb.targetTheta = fresh.targetTheta
    orb.targetPhi = fresh.targetPhi
    orb.targetRadius = fresh.targetRadius
    orb.targetLookAt = { ...fresh.targetLookAt }
  }, [mode])

  const handleZoom = useCallback((factor) => {
    const orb = orbitRef.current
    orb.targetRadius = clamp(orb.targetRadius * factor, 4.4, 24)
  }, [])

  const handleFocusSelected = useCallback(() => {
    const targetNode = graph.nodes.find((n) => n.paneId === selectedId)
    if (!targetNode) return
    const orb = orbitRef.current
    orb.targetLookAt = { x: targetNode.x, y: targetNode.y, z: targetNode.z }
    orb.targetRadius = 6.2
  }, [graph.nodes, selectedId])

  const effectiveHeight = expanded ? Math.max(540, height + 220) : height

  /* -------------------------------------------------------------------------
   * Primary Three.js WebGL Renderer Loop (with automatic 2.5D fallback)
   * ------------------------------------------------------------------------- */
  useEffect(() => {
    if (engineMode !== 'webgl') return undefined
    const host = canvasHostRef.current
    if (!host) return undefined

    const THREE = loadThree()
    if (!THREE) {
      setEngineMode('canvas25d')
      return undefined
    }

    let renderer = null
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      })
      const gl = renderer.getContext?.()
      if (!gl) throw new Error('WebGL context unavailable')
    } catch {
      try { renderer?.dispose?.() } catch { /* ignore */ }
      setEngineMode('canvas25d')
      return undefined
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setPixelRatio(Math.min(globalThis.window?.devicePixelRatio || 1, 2))
    const initW = Math.max(240, host.clientWidth || 480)
    const initH = Math.max(180, host.clientHeight || effectiveHeight)
    renderer.setSize(initW, initH, false)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.display = 'block'

    host.innerHTML = ''
    host.appendChild(renderer.domElement)

    const handleContextLost = (e) => {
      e.preventDefault?.()
      setEngineMode('canvas25d')
    }
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(42, initW / initH, 0.1, 140)
    const raycaster = new THREE.Raycaster()
    const pointerVec = new THREE.Vector2()

    // Restrained Apple Studio 3-point lighting
    const ambient = new THREE.AmbientLight(0xffffff, isDark ? 0.65 : 1.05)
    scene.add(ambient)

    const keyLight = new THREE.DirectionalLight(0xffffff, isDark ? 1.15 : 1.0)
    keyLight.position.set(9, 14, 10)
    scene.add(keyLight)

    const rimLight = new THREE.PointLight(isDark ? 0x0a84ff : 0x5856d6, isDark ? 2.2 : 1.1, 40)
    rimLight.position.set(-10, 6, -8)
    scene.add(rimLight)

    const disposables = []
    const track = (obj) => {
      if (obj) disposables.push(obj)
      return obj
    }

    // Subtle spatial ambient starfield dust
    const starPositions = new Float32Array(STARFIELD_SEEDS.length * 3)
    STARFIELD_SEEDS.forEach((st, i) => {
      starPositions[i * 3] = st.x
      starPositions[i * 3 + 1] = st.y
      starPositions[i * 3 + 2] = st.z
    })
    const starGeo = track(new THREE.BufferGeometry())
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPositions, 3))
    const starMat = track(
      new THREE.PointsMaterial({
        color: new THREE.Color(palette.starColor),
        size: isDark ? 0.085 : 0.06,
        transparent: true,
        opacity: isDark ? 0.48 : 0.22,
        depthWrite: false,
      }),
    )
    const starPoints = new THREE.Points(starGeo, starMat)
    scene.add(starPoints)

    const fleetGroup = new THREE.Group()
    scene.add(fleetGroup)

    // 1. Host orbital glass rings
    for (const hostItem of graph.hosts) {
      const ringColor = new THREE.Color(isDark ? hostItem.colorDark : hostItem.colorLight)
      const torusGeo = track(new THREE.TorusGeometry(hostItem.radius, hostItem.isLocal ? 0.036 : 0.026, 16, 96))
      const torusMat = track(
        new THREE.MeshStandardMaterial({
          color: ringColor,
          emissive: ringColor,
          emissiveIntensity: isDark ? 0.28 : 0.08,
          roughness: 0.3,
          metalness: 0.45,
          transparent: true,
          opacity: isDark ? 0.46 : 0.34,
        }),
      )
      const ringMesh = new THREE.Mesh(torusGeo, torusMat)
      ringMesh.rotation.x = Math.PI / 2 + hostItem.tiltX
      ringMesh.rotation.z = hostItem.tiltZ
      ringMesh.position.y = hostItem.y
      fleetGroup.add(ringMesh)

      const haloGeo = track(new THREE.RingGeometry(hostItem.radius - 0.16, hostItem.radius + 0.16, 72))
      const haloMat = track(
        new THREE.MeshBasicMaterial({
          color: ringColor,
          transparent: true,
          opacity: isDark ? 0.06 : 0.045,
          side: 2, // DoubleSide
          depthWrite: false,
        }),
      )
      const haloMesh = new THREE.Mesh(haloGeo, haloMat)
      haloMesh.rotation.x = Math.PI / 2 + hostItem.tiltX
      haloMesh.rotation.z = hostItem.tiltZ
      haloMesh.position.y = hostItem.y
      fleetGroup.add(haloMesh)
    }

    // 2. Central subtle core hub
    const coreGeo = track(new THREE.OctahedronGeometry(0.32, 0))
    const coreMat = track(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(palette.blue),
        emissive: new THREE.Color(palette.indigo),
        emissiveIntensity: isDark ? 0.35 : 0.14,
        roughness: 0.18,
        metalness: 0.25,
        clearcoat: 0.8,
        transparent: true,
        opacity: 0.82,
      }),
    )
    const coreMesh = new THREE.Mesh(coreGeo, coreMat)
    fleetGroup.add(coreMesh)

    // 3. Workspace octahedron cluster nodes
    const wsGeo = track(new THREE.OctahedronGeometry(0.16, 0))
    const wsMat = track(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(palette.indigo),
        emissive: new THREE.Color(palette.indigo),
        emissiveIntensity: isDark ? 0.25 : 0.08,
        roughness: 0.28,
        metalness: 0.35,
        transparent: true,
        opacity: 0.72,
      }),
    )
    for (const ws of graph.workspaces) {
      const m = new THREE.Mesh(wsGeo, wsMat)
      m.position.set(ws.x, ws.y, ws.z)
      fleetGroup.add(m)
    }

    // 4. Curved Bezier edges + animated photon particles
    const photonTrails = []
    for (const edge of graph.edges) {
      const p0 = new THREE.Vector3(edge.from.x, edge.from.y, edge.from.z)
      const p2 = new THREE.Vector3(edge.to.x, edge.to.y, edge.to.z)
      const mid = new THREE.Vector3().addVectors(p0, p2).multiplyScalar(0.5)
      mid.y += edge.kind === 'swarm' ? 0.95 : edge.kind === 'workspace-agent' ? 0.34 : 0.16
      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2)
      const pts = curve.getPoints(24)
      const lineGeo = track(new THREE.BufferGeometry().setFromPoints(pts))
      const lineColor = edge.kind === 'swarm'
        ? palette.violet
        : edge.active
          ? palette.blue
          : palette.ringColor
      const lineMat = track(
        new THREE.LineBasicMaterial({
          color: new THREE.Color(lineColor),
          transparent: true,
          opacity: edge.kind === 'swarm' ? (isDark ? 0.72 : 0.6) : edge.active ? (isDark ? 0.56 : 0.45) : (isDark ? 0.2 : 0.22),
        }),
      )
      fleetGroup.add(new THREE.Line(lineGeo, lineMat))

      if (edge.active || edge.kind === 'swarm') {
        photonTrails.push({
          curve,
          phase: (photonTrails.length * 0.29) % 1,
          speed: edge.kind === 'swarm' ? 0.42 : 0.32,
        })
      }
    }

    let photonPoints = null
    if (photonTrails.length > 0) {
      const pArr = new Float32Array(photonTrails.length * 3)
      const pGeo = track(new THREE.BufferGeometry())
      pGeo.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3))
      const pMat = track(
        new THREE.PointsMaterial({
          color: new THREE.Color(palette.cyan),
          size: isDark ? 0.17 : 0.14,
          transparent: true,
          opacity: 0.92,
          depthWrite: false,
        }),
      )
      photonPoints = new THREE.Points(pGeo, pMat)
      fleetGroup.add(photonPoints)
    }

    // 5. Agent 3D jewel spheres + breathing status halos
    const pickables = []
    const animatedHalos = []
    const nodeMeshByPaneId = new Map()

    for (const node of graph.nodes) {
      const hex = isDark ? node.colorDark : node.colorLight
      const color = new THREE.Color(hex)
      const geo = track(new THREE.SphereGeometry(node.radius, 28, 28))
      const mat = track(
        new THREE.MeshPhysicalMaterial({
          color,
          emissive: color,
          emissiveIntensity: node.pulse ? (isDark ? 0.42 : 0.18) : (isDark ? 0.16 : 0.05),
          roughness: 0.22,
          metalness: 0.18,
          clearcoat: 0.9,
          clearcoatRoughness: 0.15,
        }),
      )
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.set(node.x, node.y, node.z)
      mesh.userData = { node }
      fleetGroup.add(mesh)
      pickables.push(mesh)
      nodeMeshByPaneId.set(node.paneId, mesh)

      // Outer luminous status ring
      const haloGeo = track(new THREE.TorusGeometry(node.radius * 1.44, 0.022, 12, 42))
      const haloMat = track(
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: node.pulse ? 0.65 : 0.24,
        }),
      )
      const halo = new THREE.Mesh(haloGeo, haloMat)
      halo.position.set(node.x, node.y, node.z)
      halo.rotation.x = Math.PI / 2.4
      fleetGroup.add(halo)
      animatedHalos.push({
        halo,
        mat: haloMat,
        node,
        phase: (animatedHalos.length * 0.8) % (Math.PI * 2),
      })
    }

    // ResizeObserver for crisp responsive WebGL sizing
    const handleResize = () => {
      if (!host) return
      const w = Math.max(200, host.clientWidth || 480)
      const h = Math.max(160, host.clientHeight || effectiveHeight)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h, false)
    }
    let ro = null
    if (typeof globalThis.ResizeObserver === 'function') {
      ro = new globalThis.ResizeObserver(handleResize)
      ro.observe(host)
    }

    // Raycaster click/double-click picking bound to renderer canvas
    const pickAtPointer = (clientX, clientY) => {
      const rect = renderer.domElement.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) return null
      pointerVec.x = ((clientX - rect.left) / rect.width) * 2 - 1
      pointerVec.y = -((clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointerVec, camera)
      const hits = raycaster.intersectObjects(pickables, false)
      return hits.length > 0 ? hits[0].object?.userData?.node ?? null : null
    }

    const onClick = (ev) => {
      if (pointerStateRef.current.movedDist > 6) return
      const hitNode = pickAtPointer(ev.clientX, ev.clientY)
      if (!hitNode) return
      const orb = orbitRef.current
      orb.targetLookAt = { x: hitNode.x * 0.72, y: hitNode.y * 0.72, z: hitNode.z * 0.72 }
      orb.targetRadius = clamp(orb.targetRadius, 5.6, 9.2)
      latestRef.current.onInspectPane?.(hitNode.pane)
    }

    const onDblClick = (ev) => {
      const hitNode = pickAtPointer(ev.clientX, ev.clientY)
      if (!hitNode) return
      latestRef.current.onOpenPane?.(hitNode.paneId)
    }

    renderer.domElement.addEventListener('click', onClick)
    renderer.domElement.addEventListener('dblclick', onDblClick)

    // Animation loop
    let rafId = null
    let lastTs = globalThis.performance?.now?.() ?? Date.now()
    let elapsed = 0
    const tmpVec = new THREE.Vector3()
    const lookVec = new THREE.Vector3()

    const tick = (nowTs) => {
      rafId = globalThis.requestAnimationFrame(tick)
      const dt = Math.min(0.05, Math.max(0.001, (nowTs - lastTs) / 1000))
      lastTs = nowTs
      elapsed += dt

      const orb = orbitRef.current
      const ptr = pointerStateRef.current
      const cur = latestRef.current

      // Gentle auto-orbit when idle
      if (!cur.orbitPaused && !ptr.hovering && !ptr.dragging && !reducedMotionRef.current) {
        orb.targetTheta += dt * 0.14
      }

      // Smooth damped interpolation
      const damp = reducedMotionRef.current ? 1 : 1 - Math.exp(-dt * 8.5)
      orb.theta += (orb.targetTheta - orb.theta) * damp
      orb.phi += (orb.targetPhi - orb.phi) * damp
      orb.radius += (orb.targetRadius - orb.radius) * damp
      orb.lookAt.x += (orb.targetLookAt.x - orb.lookAt.x) * damp
      orb.lookAt.y += (orb.targetLookAt.y - orb.lookAt.y) * damp
      orb.lookAt.z += (orb.targetLookAt.z - orb.lookAt.z) * damp

      camera.position.set(
        orb.lookAt.x + orb.radius * Math.sin(orb.phi) * Math.cos(orb.theta),
        orb.lookAt.y + orb.radius * Math.cos(orb.phi),
        orb.lookAt.z + orb.radius * Math.sin(orb.phi) * Math.sin(orb.theta),
      )
      lookVec.set(orb.lookAt.x, orb.lookAt.y, orb.lookAt.z)
      camera.lookAt(lookVec)

      // Subtle core rotation & breathing halos
      if (!reducedMotionRef.current) {
        coreMesh.rotation.y = elapsed * 0.45
        coreMesh.rotation.x = Math.sin(elapsed * 0.35) * 0.25
        starPoints.rotation.y = elapsed * 0.015
      }

      // Update gliding micro-photons along active curves
      if (photonPoints && photonTrails.length > 0) {
        const attr = photonPoints.geometry.getAttribute('position')
        for (let i = 0; i < photonTrails.length; i += 1) {
          const tr = photonTrails[i]
          const t = reducedMotionRef.current ? 0.5 : (elapsed * tr.speed + tr.phase) % 1
          tr.curve.getPoint(t, tmpVec)
          attr.setXYZ(i, tmpVec.x, tmpVec.y, tmpVec.z)
        }
        attr.needsUpdate = true
      }

      // Raycast hover detection
      let nextHovered = null
      if (ptr.hovering && !ptr.dragging && ptr.pointerNdcX >= -1 && ptr.pointerNdcX <= 1) {
        pointerVec.set(ptr.pointerNdcX, ptr.pointerNdcY)
        raycaster.setFromCamera(pointerVec, camera)
        const hits = raycaster.intersectObjects(pickables, false)
        if (hits.length > 0) {
          nextHovered = hits[0].object?.userData?.node ?? null
        }
      }

      const nextHoverId = nextHovered?.paneId ?? null
      if (nextHoverId !== hoveredNodeIdRef.current) {
        hoveredNodeIdRef.current = nextHoverId
        renderer.domElement.style.cursor = nextHovered ? 'pointer' : (ptr.dragging ? 'grabbing' : 'grab')
        cur.onHoverPane?.(nextHovered?.pane ?? null)
        setHoveredInfo(nextHovered ? { node: nextHovered, x: ptr.localX, y: ptr.localY } : null)
      } else if (nextHovered) {
        setHoveredInfo((prev) =>
          prev && (Math.abs(prev.x - ptr.localX) > 3 || Math.abs(prev.y - ptr.localY) > 3)
            ? { node: nextHovered, x: ptr.localX, y: ptr.localY }
            : prev,
        )
      }

      // Animate halos + highlight hovered/selected orbs
      for (const item of animatedHalos) {
        const isSel = cur.selectedId === item.node.paneId
        const isHov = nextHoverId === item.node.paneId
        const mesh = nodeMeshByPaneId.get(item.node.paneId)
        if (mesh) {
          const targetScale = isHov ? 1.24 : isSel ? 1.16 : 1
          mesh.scale.lerp(tmpVec.set(targetScale, targetScale, targetScale), 0.16)
        }
        if (item.node.pulse && !reducedMotionRef.current) {
          const wave = 1 + Math.sin(elapsed * 2.6 + item.phase) * 0.12
          item.halo.scale.setScalar(isSel || isHov ? wave * 1.18 : wave)
          item.halo.rotation.z = elapsed * 0.5 + item.phase
          item.mat.opacity = isSel || isHov ? 0.92 : 0.45 + Math.sin(elapsed * 2.6 + item.phase) * 0.22
        } else {
          item.halo.scale.setScalar(isSel || isHov ? 1.24 : 1)
          item.mat.opacity = isSel || isHov ? 0.88 : 0.22
        }
      }

      renderer.render(scene, camera)
    }

    rafId = globalThis.requestAnimationFrame(tick)

    return () => {
      if (rafId !== null) globalThis.cancelAnimationFrame(rafId)
      ro?.disconnect()
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost)
      renderer.domElement.removeEventListener('click', onClick)
      renderer.domElement.removeEventListener('dblclick', onDblClick)
      for (const d of disposables) {
        try { d.dispose?.() } catch { /* ignore */ }
      }
      try { renderer.dispose() } catch { /* ignore */ }
      if (host) host.innerHTML = ''
    }
  }, [engineMode, graph, isDark, palette, effectiveHeight])

  /* -------------------------------------------------------------------------
   * Graceful Interactive 2.5D Isometric HTML5 Canvas Constellation Fallback
   * ------------------------------------------------------------------------- */
  useEffect(() => {
    if (engineMode !== 'canvas25d') return undefined
    const canvas = fallbackCanvasRef.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined

    let rafId = null
    let lastTs = globalThis.performance?.now?.() ?? Date.now()
    let elapsed = 0

    const syncSize = () => {
      const dpr = Math.min(globalThis.window?.devicePixelRatio || 1, 2)
      const w = Math.max(240, canvas.clientWidth || 480)
      const h = Math.max(180, canvas.clientHeight || effectiveHeight)
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      return { w, h, dpr }
    }

    const hitTest25D = (lx, ly) => {
      const hits = projectedNodesRef.current
      for (let i = hits.length - 1; i >= 0; i -= 1) {
        const item = hits[i]
        const dx = lx - item.sx
        const dy = ly - item.sy
        const r = Math.max(12, item.sr + 6)
        if (dx * dx + dy * dy <= r * r) return item.node
      }
      return null
    }

    const onClick = (ev) => {
      if (pointerStateRef.current.movedDist > 6) return
      const rect = canvas.getBoundingClientRect()
      const hitNode = hitTest25D(ev.clientX - rect.left, ev.clientY - rect.top)
      if (!hitNode) return
      const orb = orbitRef.current
      orb.targetLookAt = { x: hitNode.x * 0.72, y: hitNode.y * 0.72, z: hitNode.z * 0.72 }
      orb.targetRadius = clamp(orb.targetRadius, 5.6, 9.2)
      latestRef.current.onInspectPane?.(hitNode.pane)
    }

    const onDblClick = (ev) => {
      const rect = canvas.getBoundingClientRect()
      const hitNode = hitTest25D(ev.clientX - rect.left, ev.clientY - rect.top)
      if (!hitNode) return
      latestRef.current.onOpenPane?.(hitNode.paneId)
    }

    canvas.addEventListener('click', onClick)
    canvas.addEventListener('dblclick', onDblClick)

    const drawFrame = (nowTs) => {
      rafId = globalThis.requestAnimationFrame(drawFrame)
      const dt = Math.min(0.05, Math.max(0.001, (nowTs - lastTs) / 1000))
      lastTs = nowTs
      elapsed += dt

      const { w, h, dpr } = syncSize()
      const orb = orbitRef.current
      const ptr = pointerStateRef.current
      const cur = latestRef.current
      const pal = cur.palette

      if (!cur.orbitPaused && !ptr.hovering && !ptr.dragging && !reducedMotionRef.current) {
        orb.targetTheta += dt * 0.14
      }
      const damp = reducedMotionRef.current ? 1 : 1 - Math.exp(-dt * 8.5)
      orb.theta += (orb.targetTheta - orb.theta) * damp
      orb.phi += (orb.targetPhi - orb.phi) * damp
      orb.radius += (orb.targetRadius - orb.radius) * damp
      orb.lookAt.x += (orb.targetLookAt.x - orb.lookAt.x) * damp
      orb.lookAt.y += (orb.targetLookAt.y - orb.lookAt.y) * damp
      orb.lookAt.z += (orb.targetLookAt.z - orb.lookAt.z) * damp

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, w, h)

      // Ambient starfield dust
      for (const st of STARFIELD_SEEDS) {
        const pr = projectPoint3D(st, orb, w, h)
        if (!pr) continue
        ctx.fillStyle = hexToRgba(pal.starColor, cur.isDark ? st.alpha * 0.55 : st.alpha * 0.22)
        ctx.beginPath()
        ctx.arc(pr.sx, pr.sy, st.size, 0, Math.PI * 2)
        ctx.fill()
      }

      // Host orbital glass rings
      for (const hostItem of cur.graph.hosts) {
        const col = cur.isDark ? hostItem.colorDark : hostItem.colorLight
        ctx.beginPath()
        let started = false
        const segs = 64
        for (let i = 0; i <= segs; i += 1) {
          const ang = (i / segs) * Math.PI * 2
          const rx = Math.cos(ang) * hostItem.radius
          const rz = Math.sin(ang) * hostItem.radius
          const ry = hostItem.y + rz * Math.sin(hostItem.tiltX) + rx * Math.sin(hostItem.tiltZ)
          const pr = projectPoint3D({ x: rx, y: ry, z: rz }, orb, w, h)
          if (!pr) {
            started = false
            continue
          }
          if (!started) {
            ctx.moveTo(pr.sx, pr.sy)
            started = true
          } else {
            ctx.lineTo(pr.sx, pr.sy)
          }
        }
        ctx.strokeStyle = hexToRgba(col, cur.isDark ? 0.34 : 0.28)
        ctx.lineWidth = hostItem.isLocal ? 1.6 : 1.15
        ctx.stroke()
      }

      // Curved Bezier edges + gliding micro-photons
      cur.graph.edges.forEach((edge, idx) => {
        const p0 = projectPoint3D(edge.from, orb, w, h)
        const midWorld = {
          x: (edge.from.x + edge.to.x) / 2,
          y: (edge.from.y + edge.to.y) / 2 + (edge.kind === 'swarm' ? 0.9 : 0.34),
          z: (edge.from.z + edge.to.z) / 2,
        }
        const pm = projectPoint3D(midWorld, orb, w, h)
        const p2 = projectPoint3D(edge.to, orb, w, h)
        if (!p0 || !pm || !p2) return

        const col = edge.kind === 'swarm' ? pal.violet : edge.active ? pal.blue : pal.ringColor
        ctx.beginPath()
        ctx.moveTo(p0.sx, p0.sy)
        ctx.quadraticCurveTo(pm.sx, pm.sy, p2.sx, p2.sy)
        ctx.strokeStyle = hexToRgba(col, edge.kind === 'swarm' ? 0.62 : edge.active ? 0.48 : 0.2)
        ctx.lineWidth = edge.kind === 'swarm' ? 1.6 : edge.active ? 1.3 : 0.9
        ctx.stroke()

        if (edge.active || edge.kind === 'swarm') {
          const t = reducedMotionRef.current ? 0.5 : (elapsed * 0.36 + idx * 0.27) % 1
          const omt = 1 - t
          const px = omt * omt * p0.sx + 2 * omt * t * pm.sx + t * t * p2.sx
          const py = omt * omt * p0.sy + 2 * omt * t * pm.sy + t * t * p2.sy
          ctx.fillStyle = pal.cyan
          ctx.beginPath()
          ctx.arc(px, py, 2.4, 0, Math.PI * 2)
          ctx.fill()
        }
      })

      // Depth-sorted (far -> near) jewel orbs
      const projected = cur.graph.nodes
        .map((node) => {
          const pr = projectPoint3D(node, orb, w, h)
          if (!pr) return null
          return { node, sx: pr.sx, sy: pr.sy, depth: pr.depth, sr: clamp(node.radius * pr.scale, 6, 30) }
        })
        .filter(Boolean)
        .sort((a, b) => b.depth - a.depth)

      projectedNodesRef.current = projected

      // Hover hit test
      const hoveredNode = ptr.hovering && !ptr.dragging ? hitTest25D(ptr.localX, ptr.localY) : null
      const nextHoverId = hoveredNode?.paneId ?? null
      if (nextHoverId !== hoveredNodeIdRef.current) {
        hoveredNodeIdRef.current = nextHoverId
        canvas.style.cursor = hoveredNode ? 'pointer' : (ptr.dragging ? 'grabbing' : 'grab')
        cur.onHoverPane?.(hoveredNode?.pane ?? null)
        setHoveredInfo(hoveredNode ? { node: hoveredNode, x: ptr.localX, y: ptr.localY } : null)
      } else if (hoveredNode) {
        setHoveredInfo((prev) =>
          prev && (Math.abs(prev.x - ptr.localX) > 3 || Math.abs(prev.y - ptr.localY) > 3)
            ? { node: hoveredNode, x: ptr.localX, y: ptr.localY }
            : prev,
        )
      }

      for (const item of projected) {
        const { node, sx, sy, sr } = item
        const col = cur.isDark ? node.colorDark : node.colorLight
        const isSel = cur.selectedId === node.paneId
        const isHov = nextHoverId === node.paneId
        const drawR = isHov ? sr * 1.2 : isSel ? sr * 1.12 : sr

        // Breathing outer halo
        const pulseScale = node.pulse && !reducedMotionRef.current
          ? 1.48 + Math.sin(elapsed * 2.6 + node.x) * 0.16
          : 1.38
        ctx.beginPath()
        ctx.arc(sx, sy, drawR * pulseScale, 0, Math.PI * 2)
        ctx.strokeStyle = hexToRgba(col, isSel || isHov ? 0.85 : node.pulse ? 0.45 : 0.2)
        ctx.lineWidth = isSel || isHov ? 2 : 1.2
        ctx.stroke()

        // Specular 3D jewel sphere gradient
        const grad = ctx.createRadialGradient(
          sx - drawR * 0.34,
          sy - drawR * 0.36,
          drawR * 0.1,
          sx,
          sy,
          drawR,
        )
        grad.addColorStop(0, '#FFFFFF')
        grad.addColorStop(0.28, col)
        grad.addColorStop(1, hexToRgba(col, cur.isDark ? 0.78 : 0.88))

        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(sx, sy, drawR, 0, Math.PI * 2)
        ctx.fill()
      }

      ctx.restore()
    }

    rafId = globalThis.requestAnimationFrame(drawFrame)
    return () => {
      if (rafId !== null) globalThis.cancelAnimationFrame(rafId)
      canvas.removeEventListener('click', onClick)
      canvas.removeEventListener('dblclick', onDblClick)
    }
  }, [engineMode, effectiveHeight])

  /* -------------------------------------------------------------------------
   * Shared Pointer Orbit & Zoom Handlers
   * ------------------------------------------------------------------------- */
  const handlePointerDown = (e) => {
    if (e.button !== 0) return
    const ptr = pointerStateRef.current
    ptr.dragging = true
    ptr.startX = e.clientX
    ptr.startY = e.clientY
    ptr.lastX = e.clientX
    ptr.lastY = e.clientY
    ptr.movedDist = 0
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
  }

  const handlePointerMove = (e) => {
    const rect = containerRef.current?.getBoundingClientRect()
    const ptr = pointerStateRef.current
    if (rect && rect.width > 0 && rect.height > 0) {
      ptr.localX = e.clientX - rect.left
      ptr.localY = e.clientY - rect.top
      ptr.pointerNdcX = (ptr.localX / rect.width) * 2 - 1
      ptr.pointerNdcY = -(ptr.localY / rect.height) * 2 + 1
    }
    if (!ptr.dragging) return
    const dx = e.clientX - ptr.lastX
    const dy = e.clientY - ptr.lastY
    ptr.lastX = e.clientX
    ptr.lastY = e.clientY
    ptr.movedDist += Math.hypot(dx, dy)

    const orb = orbitRef.current
    orb.targetTheta += dx * 0.0085
    orb.targetPhi = clamp(orb.targetPhi - dy * 0.007, 0.26, Math.PI / 2 - 0.06)
  }

  const handlePointerUp = (e) => {
    pointerStateRef.current.dragging = false
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* ignore */ }
  }

  const handlePointerEnter = () => {
    pointerStateRef.current.hovering = true
  }

  const handlePointerLeave = () => {
    const ptr = pointerStateRef.current
    ptr.hovering = false
    ptr.dragging = false
    ptr.pointerNdcX = -99
    ptr.pointerNdcY = -99
    hoveredNodeIdRef.current = null
    setHoveredInfo(null)
    onHoverPane?.(null)
  }

  // Non-passive wheel listener so preventDefault() never triggers passive-event console warnings
  useEffect(() => {
    const el = containerRef.current
    if (!el) return undefined
    const onWheel = (e) => {
      if (Math.abs(e.deltaY) < 1) return
      e.preventDefault()
      const factor = e.deltaY > 0 ? 1.09 : 0.92
      orbitRef.current.targetRadius = clamp(orbitRef.current.targetRadius * factor, 4.4, 24)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const hasSelectedInScene = Boolean(selectedId && graph.nodes.some((n) => n.paneId === selectedId))

  return (
    <div
      ref={containerRef}
      className={`dsh-fleet-three-scene ${isDark ? 'dsh-fleet-three-scene--dark' : 'dsh-fleet-three-scene--light'} ${mode === 'topology' ? 'dsh-fleet-three-scene--topology' : ''}`}
      data-three-engine={engineMode}
      data-three-nodes={graph.stats.nodeCount}
      style={{
        position: 'relative',
        overflow: 'hidden',
        height: effectiveHeight,
        background: `radial-gradient(ellipse at 50% 42%, ${palette.spaceBg} 0%, ${palette.spaceBgEdge} 100%)`,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      {/* Rendering Surface: Three.js WebGL or 2.5D Canvas Constellation */}
      {engineMode === 'webgl' ? (
        <div
          ref={canvasHostRef}
          className="dsh-fleet-three-canvas"
          role="img"
          aria-label={`3D 舰队态势星图：${graph.stats.nodeCount} 个节点，${graph.stats.hostCount} 台主机`}
        />
      ) : (
        <canvas
          ref={fallbackCanvasRef}
          className="dsh-fleet-three-canvas"
          role="img"
          aria-label={`2.5D 舰队态势星图：${graph.stats.nodeCount} 个节点，${graph.stats.hostCount} 台主机`}
        />
      )}

      {/* Top Floating macOS Glass Status & Controls Bar (single flex-wrap row prevents HUD collision) */}
      <div className="dsh-fleet-three-topbar">
        <div className="dsh-fleet-three-hud-group dsh-fleet-three-hud-group--left">
          <span className="dsh-fleet-three-badge">
            <IconCube3D size={12} />
            <span>{engineMode === 'webgl' ? 'WebGL 3D' : '2.5D 星图'}</span>
          </span>
          <span className="dsh-fleet-three-badge dsh-fleet-num">
            <IconServer size={11} />
            <span>
              {graph.stats.nodeCount} 节点 · {graph.stats.hostCount} 主机
            </span>
          </span>
          {graph.stats.workingCount > 0 && (
            <span className="dsh-fleet-three-badge dsh-fleet-num" style={{ color: palette.blue }}>
              <span className="dsh-fleet-three-dot" style={{ background: palette.blue }} />
              <span>{graph.stats.workingCount} 运行</span>
            </span>
          )}
          {graph.stats.blockedCount > 0 && (
            <span className="dsh-fleet-three-badge dsh-fleet-num" style={{ color: palette.amber }}>
              <span className="dsh-fleet-three-dot" style={{ background: palette.amber }} />
              <span>{graph.stats.blockedCount} 待审</span>
            </span>
          )}
        </div>

        <div
          className="dsh-fleet-three-hud-group dsh-fleet-three-hud-group--right"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="dsh-fleet-three-hud-btn"
            onClick={handleResetView}
            title="重置 3D 视角"
            aria-label="重置视角"
          >
            <IconCompass size={12} />
            <span>{mode === 'monitor' ? '重置' : '重置视角'}</span>
          </button>
          <button
            type="button"
            className={`dsh-fleet-three-hud-btn ${orbitPaused ? 'dsh-fleet-three-hud-btn--active' : ''}`}
            onClick={() => setOrbitPaused((p) => !p)}
            title={orbitPaused ? '继续自动旋转' : '暂停自动旋转'}
            aria-pressed={orbitPaused}
          >
            <IconOrbit size={12} />
            <span>{mode === 'monitor' ? (orbitPaused ? '继续' : '暂停') : (orbitPaused ? '继续旋转' : '暂停旋转')}</span>
          </button>
          <button
            type="button"
            className="dsh-fleet-three-hud-btn dsh-fleet-three-hud-btn--icon"
            onClick={() => handleZoom(1.18)}
            title="缩小"
            aria-label="缩小视角"
          >
            <IconZoomOut size={12} />
          </button>
          <button
            type="button"
            className="dsh-fleet-three-hud-btn dsh-fleet-three-hud-btn--icon"
            onClick={() => handleZoom(0.84)}
            title="放大"
            aria-label="放大视角"
          >
            <IconZoomIn size={12} />
          </button>
          {hasSelectedInScene && (
            <button
              type="button"
              className="dsh-fleet-three-hud-btn dsh-fleet-three-hud-btn--icon"
              onClick={handleFocusSelected}
              title="聚焦已选节点"
              aria-label="聚焦已选节点"
            >
              <IconTarget size={12} />
            </button>
          )}
          {mode === 'monitor' && (
            <button
              type="button"
              className={`dsh-fleet-three-hud-btn dsh-fleet-three-hud-btn--icon ${expanded ? 'dsh-fleet-three-hud-btn--active' : ''}`}
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? '收起星图高度' : '展开星图高度'}
              aria-label={expanded ? '收起星图高度' : '展开星图高度'}
            >
              <IconMaximize size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Empty State Overlay */}
      {graph.stats.nodeCount === 0 && (
        <div className="dsh-fleet-three-empty" role="status">
          <IconOrbit size={22} />
          <span>当前视角暂无在线 Agent 节点</span>
        </div>
      )}

      {/* Floating Frosted macOS Tooltip on Raycast Hover */}
      {hoveredInfo && hoveredInfo.node && (
        <div
          className="dsh-fleet-three-tooltip"
          role="status"
          style={{
            left: Math.min(Math.max(12, hoveredInfo.x + 14), Math.max(16, (containerRef.current?.clientWidth || 440) - 248)),
            top: Math.min(Math.max(44, hoveredInfo.y - 12), Math.max(44, effectiveHeight - 108)),
          }}
        >
          <div className="dsh-fleet-three-tooltip-head">
            <AgentGlyph
              kind={hoveredInfo.node.agentKind}
              isBot={hoveredInfo.node.isBot}
              isRemote={hoveredInfo.node.isRemote}
              size={14}
            />
            <strong className="dsh-fleet-three-tooltip-title">{hoveredInfo.node.title}</strong>
          </div>
          <div className="dsh-fleet-three-tooltip-meta dsh-fleet-num">
            <span
              className="dsh-fleet-three-dot"
              style={{ background: isDark ? hoveredInfo.node.colorDark : hoveredInfo.node.colorLight }}
            />
            <span>{STATUS_LABELS[hoveredInfo.node.status] || hoveredInfo.node.status}</span>
            <span>·</span>
            <span>{hoveredInfo.node.hostLabel}</span>
            {hoveredInfo.node.tokens > 0 && (
              <>
                <span>·</span>
                <span>{formatCompactTokens(hoveredInfo.node.tokens)} tok</span>
              </>
            )}
          </div>
          {hoveredInfo.node.brief && (
            <div className="dsh-fleet-three-tooltip-brief">
              {hoveredInfo.node.brief.slice(0, 68)}{hoveredInfo.node.brief.length > 68 ? '…' : ''}
            </div>
          )}
          <div className="dsh-fleet-three-tooltip-hint">
            单击查看详情 · 双击进入工作台
          </div>
        </div>
      )}

      {/* Bottom Subtle Legend & Interaction Hint */}
      <div className="dsh-fleet-three-hud dsh-fleet-three-hud--bl">
        {[
          { key: 'working', label: '运行', color: palette.blue },
          { key: 'blocked', label: '待审', color: palette.amber },
          { key: 'done', label: '完成', color: palette.emerald },
          { key: 'stalled', label: '停滞', color: palette.coral },
          { key: 'idle', label: '空闲', color: palette.slate },
        ].map((item) => (
          <span key={item.key} className="dsh-fleet-three-legend-item">
            <span className="dsh-fleet-three-dot" style={{ background: item.color }} />
            <span>{item.label}</span>
          </span>
        ))}
      </div>

      <div className="dsh-fleet-three-hud dsh-fleet-three-hud--br">
        <span className="dsh-fleet-three-hint">拖拽旋转 · 滚轮缩放 · 单击详情 · 双击进入</span>
      </div>
    </div>
  )
}
