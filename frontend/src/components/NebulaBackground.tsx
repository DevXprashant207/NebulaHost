import { useEffect, useRef, useState } from "react"
import * as THREE from "three"

function createParticleTexture(): THREE.CanvasTexture | null {
  const canvas = document.createElement("canvas")
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext("2d")
  if (!ctx) return null

  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  gradient.addColorStop(0, "rgba(255, 255, 255, 1)")
  gradient.addColorStop(0.28, "rgba(255, 255, 255, 0.85)")
  gradient.addColorStop(0.65, "rgba(255, 255, 255, 0.22)")
  gradient.addColorStop(1, "rgba(255, 255, 255, 0)")

  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 64, 64)

  const texture = new THREE.CanvasTexture(canvas)
  texture.needsUpdate = true
  return texture
}

export default function NebulaBackground() {
  const containerRef = useRef<HTMLDivElement>(null)
  const [webglSupported, setWebglSupported] = useState(true)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let renderer: THREE.WebGLRenderer | null = null
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      })
    } catch {
      setWebglSupported(false)
      return
    }

    const isLowPower =
      window.innerWidth < 768 || (navigator.hardwareConcurrency && navigator.hardwareConcurrency < 4)

    const width = window.innerWidth
    const height = window.innerHeight

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
    renderer.setSize(width, height)
    renderer.setClearColor(0x08090d, 1)
    renderer.domElement.style.display = "block"
    renderer.domElement.style.width = "100%"
    renderer.domElement.style.height = "100%"
    container.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    scene.fog = new THREE.FogExp2(0x08090d, 0.022)

    const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 120)
    camera.position.set(0, 3.8, 17)

    const particleTexture = createParticleTexture()

    const colorPurple = new THREE.Color(0x8b5cf6)
    const colorIndigo = new THREE.Color(0x6366f1)
    const colorBlue = new THREE.Color(0x38bdf8)

    // Layer 1: Primary flowing 3D particle wave
    const cols1 = isLowPower ? 48 : 66
    const rows1 = isLowPower ? 26 : 36
    const count1 = cols1 * rows1
    const pos1 = new Float32Array(count1 * 3)
    const col1 = new Float32Array(count1 * 3)
    const base1: { x: number; z: number }[] = []

    let i1 = 0
    for (let x = 0; x < cols1; x++) {
      for (let z = 0; z < rows1; z++) {
        const px = (x - cols1 / 2) * 0.78
        const pz = (z - rows1 / 2) * 0.72 - 3
        pos1[i1 * 3] = px
        pos1[i1 * 3 + 1] = -2.4
        pos1[i1 * 3 + 2] = pz
        base1.push({ x: px, z: pz })

        const t = x / cols1
        const c =
          t < 0.5
            ? colorIndigo.clone().lerp(colorPurple, t * 2)
            : colorPurple.clone().lerp(colorBlue, (t - 0.5) * 2)
        col1[i1 * 3] = c.r
        col1[i1 * 3 + 1] = c.g
        col1[i1 * 3 + 2] = c.b
        i1++
      }
    }

    const geo1 = new THREE.BufferGeometry()
    geo1.setAttribute("position", new THREE.BufferAttribute(pos1, 3))
    geo1.setAttribute("color", new THREE.BufferAttribute(col1, 3))

    const mat1 = new THREE.PointsMaterial({
      size: 0.26,
      map: particleTexture || undefined,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })

    const wave1 = new THREE.Points(geo1, mat1)
    scene.add(wave1)

    // Layer 2: Secondary deep counter-flowing wave
    const cols2 = isLowPower ? 34 : 48
    const rows2 = isLowPower ? 20 : 28
    const count2 = cols2 * rows2
    const pos2 = new Float32Array(count2 * 3)
    const col2 = new Float32Array(count2 * 3)
    const base2: { x: number; z: number }[] = []

    let i2 = 0
    for (let x = 0; x < cols2; x++) {
      for (let z = 0; z < rows2; z++) {
        const px = (x - cols2 / 2) * 1.05
        const pz = (z - rows2 / 2) * 0.95 - 6
        pos2[i2 * 3] = px
        pos2[i2 * 3 + 1] = -0.6
        pos2[i2 * 3 + 2] = pz
        base2.push({ x: px, z: pz })

        const t = z / rows2
        const c = colorBlue.clone().lerp(colorPurple, t)
        col2[i2 * 3] = c.r
        col2[i2 * 3 + 1] = c.g
        col2[i2 * 3 + 2] = c.b
        i2++
      }
    }

    const geo2 = new THREE.BufferGeometry()
    geo2.setAttribute("position", new THREE.BufferAttribute(pos2, 3))
    geo2.setAttribute("color", new THREE.BufferAttribute(col2, 3))

    const mat2 = new THREE.PointsMaterial({
      size: 0.3,
      map: particleTexture || undefined,
      vertexColors: true,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })

    const wave2 = new THREE.Points(geo2, mat2)
    scene.add(wave2)

    // Layer 3: Subtle floating ambient particles across the viewport
    const floatCount = isLowPower ? 220 : 420
    const floatPos = new Float32Array(floatCount * 3)
    const floatCol = new Float32Array(floatCount * 3)
    const floatSpeeds = new Float32Array(floatCount)

    for (let i = 0; i < floatCount; i++) {
      floatPos[i * 3] = (Math.random() - 0.5) * 42
      floatPos[i * 3 + 1] = (Math.random() - 0.35) * 18
      floatPos[i * 3 + 2] = (Math.random() - 0.5) * 24 - 2
      floatSpeeds[i] = 0.25 + Math.random() * 0.45

      const c = i % 3 === 0 ? colorBlue : i % 2 === 0 ? colorPurple : colorIndigo
      floatCol[i * 3] = c.r
      floatCol[i * 3 + 1] = c.g
      floatCol[i * 3 + 2] = c.b
    }

    const floatGeo = new THREE.BufferGeometry()
    floatGeo.setAttribute("position", new THREE.BufferAttribute(floatPos, 3))
    floatGeo.setAttribute("color", new THREE.BufferAttribute(floatCol, 3))

    const floatMat = new THREE.PointsMaterial({
      size: 0.2,
      map: particleTexture || undefined,
      vertexColors: true,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })

    const floatPoints = new THREE.Points(floatGeo, floatMat)
    scene.add(floatPoints)

    // Abstract nebula orbital geometry on left and right flanks
    const leftOrbit = new THREE.Group()
    leftOrbit.position.set(-10.5, 2.8, -6)
    const leftRingGeo = new THREE.TorusGeometry(3.6, 0.035, 12, 96)
    const leftRingMat = new THREE.MeshBasicMaterial({
      color: 0x6366f1,
      transparent: true,
      opacity: 0.24,
    })
    const leftRing = new THREE.Mesh(leftRingGeo, leftRingMat)
    leftRing.rotation.x = Math.PI * 0.35
    leftOrbit.add(leftRing)

    const leftIcoGeo = new THREE.IcosahedronGeometry(1.75, 1)
    const leftIcoMat = new THREE.MeshBasicMaterial({
      color: 0x8b5cf6,
      wireframe: true,
      transparent: true,
      opacity: 0.14,
    })
    const leftIco = new THREE.Mesh(leftIcoGeo, leftIcoMat)
    leftOrbit.add(leftIco)
    scene.add(leftOrbit)

    const rightOrbit = new THREE.Group()
    rightOrbit.position.set(11, 1.4, -8)
    const rightRingGeo = new THREE.TorusGeometry(4.4, 0.035, 12, 110)
    const rightRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.2,
    })
    const rightRing = new THREE.Mesh(rightRingGeo, rightRingMat)
    rightRing.rotation.x = -Math.PI * 0.3
    rightRing.rotation.y = Math.PI * 0.2
    rightOrbit.add(rightRing)

    const rightIcoGeo = new THREE.IcosahedronGeometry(2.1, 1)
    const rightIcoMat = new THREE.MeshBasicMaterial({
      color: 0x6366f1,
      wireframe: true,
      transparent: true,
      opacity: 0.12,
    })
    const rightIco = new THREE.Mesh(rightIcoGeo, rightIcoMat)
    rightOrbit.add(rightIco)
    scene.add(rightOrbit)

    // Mouse parallax
    const targetMouse = { x: 0, y: 0 }
    const currentMouse = { x: 0, y: 0 }

    const handlePointerMove = (e: PointerEvent) => {
      targetMouse.x = (e.clientX / window.innerWidth - 0.5) * 2
      targetMouse.y = (e.clientY / window.innerHeight - 0.5) * 2
    }

    const handleResize = () => {
      if (!renderer) return
      const w = window.innerWidth
      const h = window.innerHeight
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }

    window.addEventListener("pointermove", handlePointerMove, { passive: true })
    window.addEventListener("resize", handleResize)

    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let animationFrameId = 0
    let isPaused = document.hidden
    let elapsed = 0
    let lastTime = performance.now()

    const renderFrame = (time: number) => {
      const delta = Math.min((time - lastTime) / 1000, 0.05)
      lastTime = time
      if (!isPaused) {
        elapsed += delta
      }

      currentMouse.x += (targetMouse.x - currentMouse.x) * 0.04
      currentMouse.y += (targetMouse.y - currentMouse.y) * 0.04

      camera.position.x = currentMouse.x * 1.3
      camera.position.y = 3.8 - currentMouse.y * 0.8
      camera.lookAt(0, 0.2, -3)

      // Animate primary wave
      const attr1 = geo1.getAttribute("position") as THREE.BufferAttribute
      for (let i = 0; i < count1; i++) {
        const { x, z } = base1[i]
        const y =
          Math.sin(x * 0.22 + elapsed * 0.85) * 0.85 +
          Math.cos(z * 0.28 + elapsed * 0.65) * 0.7 -
          2.2
        attr1.setY(i, y)
      }
      attr1.needsUpdate = true

      // Animate secondary wave
      const attr2 = geo2.getAttribute("position") as THREE.BufferAttribute
      for (let i = 0; i < count2; i++) {
        const { x, z } = base2[i]
        const y =
          Math.cos(x * 0.18 - elapsed * 0.6) * 0.75 +
          Math.sin(z * 0.24 + elapsed * 0.5) * 0.65 -
          0.6
        attr2.setY(i, y)
      }
      attr2.needsUpdate = true

      // Gentle drift for ambient particles
      const attrFloat = floatGeo.getAttribute("position") as THREE.BufferAttribute
      for (let i = 0; i < floatCount; i++) {
        let fy = attrFloat.getY(i) + floatSpeeds[i] * delta * 0.45
        if (fy > 10) fy = -6
        attrFloat.setY(i, fy)
      }
      attrFloat.needsUpdate = true

      leftOrbit.rotation.y = elapsed * 0.09
      leftIco.rotation.x = elapsed * 0.07
      rightOrbit.rotation.y = -elapsed * 0.07
      rightIco.rotation.z = elapsed * 0.06

      renderer?.render(scene, camera)

      if (!prefersReducedMotion && !isPaused) {
        animationFrameId = requestAnimationFrame(renderFrame)
      }
    }

    const handleVisibilityChange = () => {
      isPaused = document.hidden
      if (!isPaused && !prefersReducedMotion) {
        lastTime = performance.now()
        cancelAnimationFrame(animationFrameId)
        animationFrameId = requestAnimationFrame(renderFrame)
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)
    animationFrameId = requestAnimationFrame(renderFrame)

    return () => {
      cancelAnimationFrame(animationFrameId)
      window.removeEventListener("pointermove", handlePointerMove)
      window.removeEventListener("resize", handleResize)
      document.removeEventListener("visibilitychange", handleVisibilityChange)

      geo1.dispose()
      mat1.dispose()
      geo2.dispose()
      mat2.dispose()
      floatGeo.dispose()
      floatMat.dispose()
      leftRingGeo.dispose()
      leftRingMat.dispose()
      leftIcoGeo.dispose()
      leftIcoMat.dispose()
      rightRingGeo.dispose()
      rightRingMat.dispose()
      rightIcoGeo.dispose()
      rightIcoMat.dispose()
      particleTexture?.dispose()

      if (renderer) {
        renderer.dispose()
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement)
        }
      }
    }
  }, [])

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden"
      style={
        !webglSupported
          ? {
              background:
                "radial-gradient(ellipse 70% 50% at 50% 25%, rgba(99, 102, 241, 0.22), rgba(139, 92, 246, 0.1) 45%, #08090d 100%)",
            }
          : undefined
      }
    >
      {/* Subtle edge vignette so text stays crisp without hiding the 3D waves */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(ellipse 80% 70% at 50% 45%, rgba(8, 9, 13, 0.15) 0%, rgba(8, 9, 13, 0.58) 100%)",
        }}
      />
    </div>
  )
}
