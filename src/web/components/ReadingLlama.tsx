// Looping green-screen mascots: the reading llama (audiobooks) and DJ Llama (sign-in + music overlay).
//
// Assets (public/media) were keyed from a green-screen clip with ffmpeg:
//   reading-llama.webm       VP9 with real alpha — Chrome, Edge, Firefox, Android, Tesla
//   reading-llama-green.mp4  H.264 with the green kept — Safari/iOS can't play VP9 alpha,
//                            so it's keyed live on a canvas below by a WebGL shader (same key + despill)
//   reading-llama.png        transparent still for reduced motion
//   reading-llama-alpha.h264 Tesla: H.264 with the alpha matte stacked under the picture (+ .json frame index),
//                            decoded with WebCodecs onto a canvas at the full 24 fps (the car pauses <video>
//                            elements out of Park, not canvases — same as FSP; see audio/canvasClip.ts)
import { useEffect, useRef, useState } from 'react'
import { canvasClipSupported, playCanvasClip, videoKeyer } from '../audio/canvasClip'
import { diag } from '../lib/driving'
import { isTesla } from '../lib/format'
import { cx } from './ui'

const isSafari = () => {
  const ua = navigator.userAgent
  return /iPhone|iPad|iPod/.test(ua) || (/Safari\//.test(ua) && !/Chrome|Chromium|Edg\/|Android/.test(ua))
}
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Green-screen key for the Safari path: alpha from how much green dominates, plus despill. */
function key(px: Uint8ClampedArray) {
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]
    const g = px[i + 1]
    const b = px[i + 2]
    const m = r > b ? r : b
    const k = g - m // ~158 on the #18D436 backdrop, ≤ 0 on the llama
    if (k > 28) {
      const a = 1 - (k - 28) / 60
      px[i + 3] = a <= 0 ? 0 : a * 255
    }
    if (g > m) px[i + 1] = m + (g - m) * 0.25 // despill green fringes
  }
}

/** bump when the clips are re-encoded (they're cached for a day) */
const V = '?v=wc2'

const CLIPS = {
  reading: { base: '/media/reading-llama', aspect: 'aspect-[640/496]', label: 'A llama reading a book' },
  dj: { base: '/media/dj-llama', aspect: 'aspect-[720/442]', label: 'DJ Llama spinning records' },
} as const

export function ReadingLlama(props: { playing?: boolean; className?: string; label?: string }) {
  return <LlamaClip clip="reading" {...props} />
}

export function DjLlama(props: { playing?: boolean; className?: string; label?: string }) {
  return <LlamaClip clip="dj" {...props} />
}

function LlamaClip({ clip, playing = true, className, label }: { clip: keyof typeof CLIPS; playing?: boolean; className?: string; label?: string }) {
  const c = CLIPS[clip]
  const wrap = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(true)
  const [still] = useState(reducedMotion)
  const [safari] = useState(isSafari)
  // Tesla: sprite-sheet canvas (Drive-proof); if it can't load, the still picture
  const [tesla] = useState(isTesla)
  const [teslaFailed, setTeslaFailed] = useState(false)
  const [drawn, setDrawn] = useState(false)
  // Safari/iPhone: the still picture until the first keyed frame (Low Power Mode blocks autoplay, and the canvas
  // would stay empty)
  const [keyed, setKeyed] = useState(false)
  const teslaCanvas = useRef<HTMLCanvasElement>(null)
  const on = useRef(false)
  on.current = playing && visible
  // Tesla: WebCodecs canvas; if the car can't, the still picture (reported to the server log)
  useEffect(() => {
    const cv = teslaCanvas.current
    if (!tesla || still || !cv) return
    const failed = (why: string) => {
      diag('llama', { clip, ok: false, why })
      setTeslaFailed(true)
    }
    if (!canvasClipSupported()) return failed('no webcodecs')
    return playCanvasClip(cv, c.base, V, () => on.current, failed, () => setDrawn(true))
  }, [tesla, still, c.base, clip])

  // Only animate while on screen
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.05 })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    const v = video.current
    if (!v || tesla) return
    if (playing && visible) void v.play().catch(() => {})
    else v.pause()
  }, [playing, visible, tesla])

  // Safari: key each decoded frame onto the canvas
  useEffect(() => {
    if (!safari || still || tesla) return
    const v = video.current
    const c = canvas.current
    if (!v || !c) return
    // GPU shader when possible; the per-pixel 2D loop is only a fallback (it's heavy on the main thread)
    const gpu = videoKeyer(c)
    const ctx = gpu ? null : c.getContext('2d', { willReadFrequently: true })
    if (!gpu && !ctx) return
    let stop = false
    let shown = false
    const render = () => {
      if (stop) return
      if (!shown && v.readyState >= 2 && !v.paused) { shown = true; setKeyed(true) }
      if (v.readyState >= 2 && gpu) gpu(v)
      else if (v.readyState >= 2 && ctx) {
        if (c.width !== v.videoWidth) {
          c.width = v.videoWidth
          c.height = v.videoHeight
        }
        ctx.drawImage(v, 0, 0)
        const img = ctx.getImageData(0, 0, c.width, c.height)
        key(img.data)
        ctx.putImageData(img, 0, 0)
      }
    }
    // ONE frame loop. (A looping video fires 'seeked' on every wrap; that handler used to start another loop each
    // time, so after a few minutes dozens of loops were keying every frame — the slowdown on iPhones.)
    const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback
    const loop = () => {
      if (stop) return
      render()
      if (rvfc) rvfc.call(v, loop)
      else requestAnimationFrame(loop)
    }
    loop()
    // Paused + seeked: repaint that one frame only
    v.addEventListener('seeked', render)
    return () => {
      stop = true
      v.removeEventListener('seeked', render)
    }
  }, [safari, still, tesla])

  return (
    <div ref={wrap} role="img" aria-label={label ?? c.label} className={cx('pointer-events-none relative select-none', c.aspect, className)}>
      {still ? (
        <img src={`${c.base}.png${V}`} alt="" className="h-full w-full object-contain" />
      ) : tesla ? (
        <>
          {(!drawn || teslaFailed) && <img src={`${c.base}.png${V}`} alt="" className="absolute inset-0 h-full w-full object-contain" />}
          {!teslaFailed && <canvas ref={teslaCanvas} className="h-full w-full object-contain" />}
        </>
      ) : safari ? (
        <>
          <video ref={video} src={`${c.base}-green.mp4${V}`} muted loop playsInline preload="auto" className="absolute h-px w-px opacity-0" />
          {!keyed && <img src={`${c.base}.png${V}`} alt="" className="absolute inset-0 h-full w-full object-contain" />}
          <canvas ref={canvas} className={cx("h-full w-full object-contain", !keyed && "opacity-0")} />
        </>
      ) : (
        <video ref={video} src={`${c.base}.webm${V}`} poster={`${c.base}.png${V}`} muted loop playsInline autoPlay preload="auto" className="h-full w-full object-contain" />
      )}
    </div>
  )
}
