import { useEffect, useRef, useState } from 'react'
import { WandSparkles } from 'lucide-react'

const forms = [
  ['FORM-01 // ORBITAL FIELD', '量子轨道场', '独立网络中的多重环形轨道'],
  ['FORM-02 // DOUBLE HELIX', '双螺旋链', '两组交错旋转的粒子轨迹'],
  ['FORM-03 // COMPUTE SPHERE', '隔离算力球', '私人分组中的球形计算节点'],
] as const

function position(i: number, shape: number, t: number) {
  const ratio = i / 540
  const phase = ratio * Math.PI * 4.2 + t + (i % 2) * Math.PI
  if (shape === 1) {
    const radius = i % 3 === 0 ? 0.22 + 0.7 * Math.sin(i * 18) : 1
    return [
      Math.cos(phase) * radius * 0.73,
      (ratio - 0.5) * 2 + Math.sin(phase) * 0.12,
      Math.sin(phase) * radius,
    ]
  }
  if (shape === 2) {
    const y = 2 * ratio - 1
    const r = Math.sqrt(1 - y * y)
    const u = i * 2.4 + t
    return [r * Math.cos(u), y, r * Math.sin(u)]
  }
  const a = ((i % 3) * Math.PI) / 3 + t * 0.2
  const x = Math.cos(phase),
    y = Math.sin(phase) * 0.35
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), Math.sin(phase)]
}

export function Particles() {
  const ref = useRef<HTMLCanvasElement>(null)
  const [shape, setShape] = useState(1)
  const [seconds, setSeconds] = useState(45)
  const [reduced, setReduced] = useState(
    () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  function change() {
    setShape((s) => (s + 1 + Math.floor(Math.random() * 2)) % forms.length)
    setSeconds(45)
  }
  useEffect(() => {
    const m = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(m.matches)
    m.addEventListener('change', update)
    return () => m.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    if (reduced) return
    if (!seconds) {
      change()
      return
    }
    const timer = setTimeout(() => setSeconds((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [seconds, reduced])
  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const pointer = { x: -1000, y: -1000 }
    const onMove = (e: PointerEvent) => {
      pointer.x = e.clientX
      pointer.y = e.clientY
    }
    const stars = Array.from({ length: 250 }, () => [
      Math.random(),
      Math.random(),
      Math.random() * 1.4 + 0.3,
    ])
    let frame = 0
    let last = -100
    let width = 0,
      height = 0
    function render(now: number) {
      if (!reduced) frame = requestAnimationFrame(render)
      if (now - last < 30 && !reduced) return
      last = now
      const t = reduced ? 0 : now / 2700
      ctx.clearRect(0, 0, width, height)
      const small = width < 940
      const cx = width * (small ? 0.5 : 0.295),
        cy = height * 0.52
      const scale = Math.min(width * (small ? 0.57 : 0.199), height * 0.315)
      ctx.fillStyle = '#0284c7'
      ctx.globalAlpha = 0.35
      stars.forEach(([x, y, r]) => {
        ctx.beginPath()
        ctx.arc(x * width, y * height + Math.sin(x * 100 + t) * 8, r, 0, Math.PI * 2)
        ctx.fill()
      })
      ctx.strokeStyle = '#10b981'
      ctx.globalAlpha = 0.17
      for (const r of [1.08, 1.23]) {
        ctx.beginPath()
        ctx.setLineDash(r === 1.08 ? [] : [4, 10])
        ctx.arc(cx, cy, scale * r, t, t + Math.PI * (r === 1.08 ? 2 : 1.84))
        ctx.stroke()
      }
      const colors = ['#059669', '#0284c7', '#4f46e5']
      for (let i = 0; i < 540; i++) {
        const [x, y, z] = position(i, shape, t)
        let px = cx + (x + 0.13 * y) * scale,
          py = cy + y * scale
        const dx = pointer.x - px,
          dy = pointer.y - py
        const distance = Math.hypot(dx, dy)
        const pull = Math.max(0, 1 - distance / 190) ** 2
        px += dx * pull
        py += dy * pull
        ctx.fillStyle = colors[i % 3 === 0 ? 2 : i % 2]
        ctx.globalAlpha = (z + 1) * 0.35 + 0.28
        ctx.beginPath()
        ctx.arc(px, py, 1.65 + z * 0.84 + pull * 1.8, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    function resize() {
      const ratio = Math.min(window.devicePixelRatio, 2)
      width = window.innerWidth
      height = window.innerHeight
      canvas.width = width * ratio
      canvas.height = height * ratio
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      if (reduced) render(0)
    }
    resize()
    if (!reduced) frame = requestAnimationFrame(render)
    window.addEventListener('resize', resize)
    window.addEventListener('pointermove', onMove)
    return () => {
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointermove', onMove)
      cancelAnimationFrame(frame)
    }
  }, [shape, reduced])
  const [id, name, description] = forms[shape]
  return (
    <>
      <canvas className="particles" ref={ref} aria-hidden="true" />
      <div className="particle-info">
        <div className="row between">
          <b>{id}</b>
          <button onClick={change}>
            <WandSparkles />
            随机重构
          </button>
        </div>
        <div>
          {name}
          <span>{description}</span>
        </div>
        {!reduced && (
          <>
            <progress max={45} value={45 - seconds} />
            <small>{seconds}s 后自动随机变换形态 · 移动鼠标牵引粒子流</small>
          </>
        )}
      </div>
    </>
  )
}
