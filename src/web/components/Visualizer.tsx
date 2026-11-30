import { useEffect, useRef } from 'react'
import { analyse } from '../audio/analysis'
import { useSettings, VIZ_STYLES, type VizStyle } from '../store/settings'
import { toast } from '../store/toast'
import { ambientRgb } from './Ambient'

/**
 * Spectrum in the live ambient colour. Tap it to cycle the look (Bars → Peaks → LED Meter → Wave);
 * the choice is shared by every visualizer and remembered.
 */
export function Visualizer({ className, bars = 32, mirror = false }: { className?: string; bars?: number; mirror?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const style = useRef<VizStyle>(useSettings.getState().vizStyle)
  useEffect(() => useSettings.subscribe((s) => (style.current = s.vizStyle)), [])
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    let raf = 0
    const peaks = new Float32Array(bars)
    const draw = () => {
      raf = requestAnimationFrame(draw)
      // 2× is plenty for bars (a 3× iPhone canvas is 2.25× the pixels to fill every frame); skip while hidden
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const w = Math.round(c.clientWidth * dpr)
      const h = Math.round(c.clientHeight * dpr)
      if (!w || !h) return
      if (c.width !== w || c.height !== h) {
        c.width = w
        c.height = h
      }
      const f = analyse()
      const amb = ambientRgb()
      ctx.clearRect(0, 0, w, h)
      const v = (i: number) => Math.max(0.04, f.bars[Math.floor((i / bars) * f.bars.length)])
      const kind = style.current
      if (kind === 'wave') {
        // Smooth spectrum curve, filled underneath (mirrored around the middle when `mirror`)
        const mid = mirror ? h / 2 : h
        const pts: [number, number][] = []
        for (let i = 0; i <= bars; i++) pts.push([(i / bars) * w, v(Math.min(i, bars - 1)) * (mirror ? h / 2 : h)])
        const path = (sign: number) => {
          ctx.beginPath()
          ctx.moveTo(0, mid)
          ctx.lineTo(pts[0][0], mid - sign * pts[0][1])
          for (let i = 1; i < pts.length; i++) {
            const [x0, y0] = pts[i - 1]
            const [x1, y1] = pts[i]
            const cx = (x0 + x1) / 2
            ctx.bezierCurveTo(cx, mid - sign * y0, cx, mid - sign * y1, x1, mid - sign * y1)
          }
          ctx.lineTo(w, mid)
          ctx.closePath()
        }
        const grad = ctx.createLinearGradient(0, 0, 0, h)
        grad.addColorStop(0, `rgb(${amb} / 0.85)`)
        grad.addColorStop(0.5, `rgb(${amb} / 0.55)`)
        grad.addColorStop(1, `rgb(${amb} / 0.85)`)
        ctx.fillStyle = grad
        path(1)
        ctx.fill()
        if (mirror) {
          path(-1)
          ctx.fill()
        }
        return
      }
      const gap = Math.max(1, w / bars / (kind === 'peaks' ? 2.2 : 4))
      const bw = w / bars - gap
      for (let i = 0; i < bars; i++) {
        const val = v(i)
        const x = i * (bw + gap)
        const full = mirror ? h / 2 : h
        if (kind === 'led') {
          // Stacked blocks, brighter toward the top like a hardware meter
          const seg = Math.max(3 * dpr, full / 8)
          const lit = Math.round((val * full) / seg)
          for (let s = 0; s < lit; s++) {
            ctx.fillStyle = `rgb(${amb} / ${0.35 + (s / 8) * 0.65})`
            const y = s * seg
            const bh = seg * 0.72
            if (mirror) {
              ctx.fillRect(x, h / 2 - y - bh, bw, bh)
              ctx.fillRect(x, h / 2 + y, bw, bh)
            } else ctx.fillRect(x, h - y - bh, bw, bh)
          }
          continue
        }
        const bh = val * full
        ctx.fillStyle = `rgb(${amb} / ${0.45 + val * 0.55})`
        if (mirror) ctx.fillRect(x, h / 2 - bh, bw, bh * 2)
        else ctx.fillRect(x, h - bh, bw, bh)
        if (kind === 'peaks') {
          // Peak caps that hang, then fall
          peaks[i] = Math.max(val, peaks[i] - 0.012)
          const py = peaks[i] * full
          ctx.fillStyle = `rgb(${amb})`
          const cap = Math.max(2 * dpr, bw * 0.35)
          if (mirror) {
            ctx.fillRect(x, h / 2 - py - cap, bw, cap)
            ctx.fillRect(x, h / 2 + py, bw, cap)
          } else ctx.fillRect(x, h - py - cap, bw, cap)
        }
      }
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [bars, mirror])
  const cycle = () => {
    const i = VIZ_STYLES.findIndex((s) => s.key === useSettings.getState().vizStyle)
    const next = VIZ_STYLES[(i + 1) % VIZ_STYLES.length]
    useSettings.getState().set({ vizStyle: next.key })
    toast(`Visualizer: ${next.label}`, 'info')
  }
  return <canvas ref={ref} className={className} onClick={cycle} role="button" aria-label="Change visualizer style" title="Tap to change style" style={{ cursor: 'pointer' }} />
}
