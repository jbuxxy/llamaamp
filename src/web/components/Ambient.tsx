// Ambient glow:
//  1. art — colours pulled from the album art, glow pulsed by <120 Hz energy
//  2. car — locked to the car's interior ambient strip colour
//  Turned off, there's no glow, but the app's accents still follow the color source.
// Three styles draw it: Edge Glow (CSS), and Lava Lamp and Aurora (a small canvas, see audio/glowScene.ts).
import { Lamp, Minus, Palette, Plus, Power, Sparkles, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { analyse } from '../audio/analysis'
import { extractColors, hue } from '../audio/color'
import { glowRunner, type GlowStyle, type GlowUpdate } from '../audio/glowScene'
import { PulseDelay } from '../audio/pulseDelay'
import { diag } from '../lib/driving'
import { artUrl } from '../lib/format'
import { usePlayer } from '../store/player'
import { type AmbientStyle, CAR_PRESETS, hexToRgb, useSettings } from '../store/settings'
import { cx, Fader, Modal, Toggle } from './ui'

type RGB = [number, number, number]
let liveRgbCss = '34 197 94'
/** Current ambient colour as "r g b" — for canvases, without a per-frame getComputedStyle. */
export const ambientRgb = () => liveRgbCss

// The colour blends to each new song's over BLEND_MS. CSS can't animate these "r g b" custom properties, so it's
// stepped here (and only while a blend is running, so nothing restyles the page between songs).
const BLEND_MS = 1500
let shown: [RGB, RGB] | null = null
let blendRaf = 0
/** Set while a Lava Lamp or Aurora canvas is showing */
let sendToCanvas: ((u: GlowUpdate) => void) | null = null

function applyColours(a: RGB, b: RGB) {
  const root = document.documentElement.style
  liveRgbCss = a.map(Math.round).join(' ')
  root.setProperty('--amb', liveRgbCss)
  root.setProperty('--amb2', b.map(Math.round).join(' '))
  shown = [a, b]
  sendToCanvas?.({ colors: shown })
}

function blendTo(a: RGB, b: RGB) {
  cancelAnimationFrame(blendRaf)
  // First colour, hidden page (rAF is paused) or reduced motion: no blend
  if (!shown || document.visibilityState !== 'visible' || matchMedia('(prefers-reduced-motion: reduce)').matches) return applyColours(a, b)
  const [fromA, fromB] = shown // starts from whatever's on screen, even mid-blend
  const mix = (x: RGB, y: RGB, k: number) => x.map((v, i) => v + (y[i] - v) * k) as RGB
  const t0 = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / BLEND_MS)
    const k = t * t * (3 - 2 * t) // ease in and out
    applyColours(mix(fromA, a, k), mix(fromB, b, k))
    if (t < 1) blendRaf = requestAnimationFrame(step)
  }
  blendRaf = requestAnimationFrame(step)
}

export function AmbientDriver() {
  const mode = useSettings((s) => s.ambientMode)
  const carHex = useSettings((s) => s.carHex)
  const on = useSettings((s) => s.ambientOn)
  const thumb = usePlayer((s) => s.current?.thumb)
  const level = useSettings((s) => s.ambientLevel)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.ambient = on ? 'on' : 'off'
    root.style.setProperty('--amb-level', String(level))
  }, [on, level])

  // Colour source
  useEffect(() => {
    const set = blendTo
    if (mode === 'car') {
      const c = hexToRgb(carHex)
      set(c, c)
      return
    }
    const url = artUrl(thumb, 96)
    if (!url) {
      set([34, 197, 94], [74, 222, 128])
      return
    }
    let live = true
    void extractColors(url).then((c) => live && c && set(c.primary, c.secondary))
    return () => {
      live = false
    }
  }, [mode, carHex, thumb])

  // Bass pulse + beat flash, every frame. Written only onto the .bass-fx elements that react to them: setting
  // them on :root would make the browser restyle the entire page every frame (that's what bogged down phones).
  useEffect(() => {
    let raf = 0
    let lastBass = ''
    let lastBeat = ''
    let beat = 0
    const fx = document.getElementsByClassName('bass-fx') // live: picks up elements as they mount
    let lastCount = 0
    const delay = new PulseDelay()
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const live = analyse()
      const now = performance.now()
      delay.push(now, live.bass, live.beat)
      const offset = useSettings.getState().beatOffset
      const f = offset > 0 ? delay.at(now - offset * 1000) : live
      // --beat jumps to 1 on a detected beat and decays over ~300 ms (glow flashes)
      beat = f.beat ? 1 : beat * 0.88
      const bass = f.bass.toFixed(2)
      const b = (beat < 0.01 ? 0 : beat).toFixed(2)
      // Only write when a value moves (a paused player settles and stops touching styles), or new elements appeared
      if (bass === lastBass && b === lastBeat && fx.length === lastCount) return
      lastBass = bass
      lastBeat = b
      lastCount = fx.length
      sendToCanvas?.({ pulse: Math.min(1, f.bass * 0.9 + beat * 0.35) })
      for (let i = 0; i < fx.length; i++) {
        const st = (fx[i] as HTMLElement).style
        st.setProperty('--bass', bass)
        st.setProperty('--beat', b)
      }
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  return null
}

/** The whole-screen glow. Full strength in Drive; everywhere else it stays subtle behind the cover's own halo. */
export function AmbientGlow({ drive = false }: { drive?: boolean }) {
  const style = useSettings((s) => s.ambientStyle)
  if (style === 'edge') return <div className="ambient-glow bass-fx" aria-hidden />
  return <GlowCanvas style={style} drive={drive} />
}

function GlowCanvas({ style, drive }: { style: GlowStyle; drive: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const playing = usePlayer((s) => s.playing)
  const on = useSettings((s) => s.ambientOn)
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')

  // Made here, not in JSX: a canvas can only be handed to a worker once, and effects can run twice
  useEffect(() => {
    const canvas = document.createElement('canvas')
    canvas.className = 'glow-canvas bass-fx'
    canvas.setAttribute('aria-hidden', 'true')
    host.current?.append(canvas)
    const onFps = (fps: number) => diag('ambient-fps', { fps, style: useSettings.getState().ambientStyle })
    let send: (u: GlowUpdate) => void
    let stop: () => void
    if ('transferControlToOffscreen' in canvas) {
      const worker = new Worker(new URL('../audio/glowWorker.ts', import.meta.url), { type: 'module' })
      const offscreen = canvas.transferControlToOffscreen()
      worker.postMessage({ canvas: offscreen }, [offscreen])
      worker.onmessage = (e: MessageEvent<number>) => onFps(e.data)
      worker.onerror = (e) => diag('ambient-worker-error', { message: e.message })
      send = (u) => worker.postMessage(u)
      stop = () => worker.terminate()
    } else {
      const runner = glowRunner(canvas, onFps)
      send = runner.update
      stop = runner.stop
    }
    const size = () => send({ size: [window.innerWidth, window.innerHeight] })
    size()
    if (shown) send({ colors: shown })
    window.addEventListener('resize', size)
    sendToCanvas = send
    return () => {
      window.removeEventListener('resize', size)
      sendToCanvas = null
      stop()
      canvas.remove()
    }
  }, [])

  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  useEffect(() => sendToCanvas?.({ style }), [style])
  // Nothing to animate to while paused, hidden or turned off. Reduced motion keeps one still frame.
  useEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    sendToCanvas?.({ running: playing && on && visible && !still })
  }, [playing, on, visible])

  return <div ref={host} className={drive ? 'contents' : 'contents glow-subtle'} />
}

/** The slider's position for a color */
function hueOf(hex: string) {
  const rgb = hexToRgb(hex)
  if (Math.max(...rgb) === Math.min(...rgb)) return 200 // white: nowhere on the rainbow
  return Math.round(hue(rgb) * 360)
}

function hueToHex(h: number) {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (0.55 - 0.45 * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

const STYLES: { key: AmbientStyle; label: string; Icon: typeof Square }[] = [
  { key: 'edge', label: 'Edge Glow', Icon: Square },
  { key: 'lava', label: 'Lava Lamp', Icon: Lamp },
  { key: 'aurora', label: 'Aurora', Icon: Sparkles },
]

const OFFSET_MAX = 2
const OFFSET_STEP = 0.05

/** Settings only: moves the pulse later than the music, to line it up with the car's lights. */
function BeatOffset() {
  const offset = useSettings((s) => s.beatOffset)
  const set = useSettings((s) => s.set)
  const change = (v: number) => set({ beatOffset: Math.round(Math.max(0, Math.min(OFFSET_MAX, v)) / OFFSET_STEP) * OFFSET_STEP })
  const step = 'touch-lg grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line text-fg-2 active:scale-95 disabled:opacity-40'
  return (
    <div className="space-y-2 text-sm text-fg-2">
      <div className="flex items-center gap-2">
        <span className="whitespace-nowrap">Beat Offset</span>
        <button type="button" aria-label="Earlier" className={step} disabled={offset <= 0} onClick={() => change(offset - OFFSET_STEP)}>
          <Minus className="h-4 w-4" />
        </button>
        <Fader label="Beat Offset" value={offset} min={0} max={OFFSET_MAX} step={OFFSET_STEP} onChange={change} className="min-w-0 flex-1" />
        <button type="button" aria-label="Later" className={step} disabled={offset >= OFFSET_MAX} onClick={() => change(offset + OFFSET_STEP)}>
          <Plus className="h-4 w-4" />
        </button>
        <button type="button" aria-label="Reset Beat Offset" title="Reset" onClick={() => change(0)} className="touch-lg w-14 shrink-0 text-right tabular-nums text-fg-3">
          {offset.toFixed(2)} s
        </button>
      </div>
      <p className="text-xs text-fg-3">Makes the pulse land later than the music. Raise it if the glow runs ahead of your car's lights.</p>
    </div>
  )
}

/** The ambient button in every player. Left: on/off. Right: pick the style and color. */
export function AmbientSplit({ className }: { className?: string }) {
  const { ambientOn: on, ambientMode: mode, carHex, set } = useSettings()
  const [open, setOpen] = useState(false)
  const name = mode === 'art' ? 'Album Art' : 'Car Color'
  return (
    <div className={cx('flex h-9 shrink-0 divide-x divide-line overflow-hidden rounded-full border border-line', className)}>
      <button
        type="button"
        aria-label={on ? 'Turn Glow Off' : 'Turn Glow On'}
        title={on ? 'Turn Glow Off' : 'Turn Glow On'}
        aria-pressed={on}
        onClick={() => set({ ambientOn: !on })}
        className={cx('grid h-full w-10 place-items-center !rounded-none active:scale-95', on ? 'text-amb' : 'text-fg-3')}
      >
        <Power className="h-5 w-5" />
      </button>
      <button type="button" aria-label={`Glow Color: ${name}`} title={`Glow Color: ${name}`} onClick={() => setOpen(true)} className={cx('grid h-full w-10 place-items-center !rounded-none active:scale-95', on ? 'text-fg-2' : 'text-fg-3')}>
        {mode === 'art' ? <Palette className="h-5 w-5" /> : <span className="h-5 w-5 rounded-full border border-fg/30" style={{ background: carHex }} />}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} className="max-w-md p-5 pt-14">
        <AmbientControls compact />
      </Modal>
    </div>
  )
}

/** Settings, and the popup behind the players' color button. */
export function AmbientControls({ compact = false }: { compact?: boolean }) {
  const { ambientOn, ambientMode, ambientStyle, ambientLevel, carHex, set } = useSettings()
  const [hue, setHue] = useState(() => hueOf(carHex))
  const tile = (active: boolean) => cx('touch-lg flex flex-col items-center gap-1 rounded-xl border p-2 text-[11px] transition-colors', active ? 'border-fg/60 bg-elevated text-fg' : 'border-line text-fg-3 hover:text-fg-2')
  return (
    <div className="space-y-4">
      {!compact && (
        <div className="flex items-center justify-between gap-3 font-medium">
          Ambient Glow
          <Toggle label="Ambient Glow" checked={ambientOn} onChange={(v) => set({ ambientOn: v })} />
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        {STYLES.map(({ key, label, Icon }) => (
          <button key={key} type="button" aria-pressed={ambientStyle === key} onClick={() => set({ ambientStyle: key, ambientOn: true })} className={tile(ambientStyle === key)}>
            <Icon className="h-5 w-5" />
            {label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-2">
        <button type="button" onClick={() => set({ ambientMode: 'art' })} aria-pressed={ambientMode === 'art'} className={tile(ambientMode === 'art')}>
          <Palette className="h-5 w-5" />
          Album Art
        </button>
        {CAR_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={ambientMode === 'car' && carHex === p.hex}
            onClick={() => {
              set({ ambientMode: 'car', carHex: p.hex })
              setHue(hueOf(p.hex))
            }}
            className={tile(ambientMode === 'car' && carHex === p.hex)}
          >
            <span className="h-5 w-5 rounded-full" style={{ background: p.hex, boxShadow: `0 0 12px ${p.hex}` }} />
            {p.label}
          </button>
        ))}
      </div>
      <label className="block space-y-2 text-sm text-fg-2">
        Any Color
        <input
          type="range"
          aria-label="Any Color"
          className="hue-slider touch-lg"
          min={0}
          max={359}
          value={hue}
          onChange={(e) => {
            const h = Number(e.target.value)
            setHue(h)
            set({ ambientMode: 'car', carHex: hueToHex(h) })
          }}
        />
      </label>
      <label className="flex items-center gap-3 text-sm text-fg-2">
        Intensity
        <Fader label="Glow Intensity" value={ambientLevel} min={0.1} max={1} step={0.05} onChange={(v) => set({ ambientLevel: v, ambientOn: true })} className="flex-1" />
        <span className="w-10 text-right tabular-nums text-fg-3">{Math.round(ambientLevel * 100)}%</span>
      </label>
      {!compact && <BeatOffset />}
      {!compact && <p className="text-xs text-fg-3">Album Art follows each cover. Car colors stay put, so you can match your interior lights.</p>}
    </div>
  )
}
