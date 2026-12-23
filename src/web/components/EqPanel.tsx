// Equalizer: a live response curve you drag directly (Poweramp-style "curve"
// view), the real-time spectrum glowing behind it, grouped presets that fit a
// phone, saveable custom curves, and auto headroom in the engine so boosts
// never clip.
import { Plus, RotateCcw, Star, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { analyse } from '../audio/analysis'
import { eqPeakDb, eqResponse } from '../audio/engine'
import { EQ_BANDS, EQ_PRESET_GROUPS, EQ_PRESETS, type Normalization, useSettings } from '../store/settings'
import { Toggle, cx, Fader, IconButton, Segmented } from './ui'
import { ambientRgb } from './Ambient'

const F_MIN = 20
const F_MAX = 20000
const DB_RANGE = 15 // vertical scale ±15 dB (bands go ±12)
const PAD_X = 14
const PAD_Y = 14
const PAD_BOTTOM = 22 // room for frequency labels
const CURVE_FREQS = new Float32Array(Array.from({ length: 180 }, (_, i) => F_MIN * (F_MAX / F_MIN) ** (i / 179)))
const fmtF = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f))
const fmtDb = (d: number) => `${d > 0 ? '+' : ''}${d.toFixed(1).replace(/\.0$/, '')} dB`

function EqCurve({ gains, enabled, onChange }: { gains: number[]; enabled: boolean; onChange: (g: number[]) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 320, h: 150 })
  const [drag, setDrag] = useState<number | null>(null)
  const [local, setLocal] = useState(gains)
  const lastTap = useRef<{ band: number; t: number }>({ band: -1, t: 0 })
  const pending = useRef<number[] | null>(null)

  useEffect(() => {
    if (drag === null) setLocal(gains)
  }, [gains, drag])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { w, h } = size
  const plotH = h - PAD_Y - PAD_BOTTOM
  const xOf = (f: number) => PAD_X + ((Math.log(f) - Math.log(F_MIN)) / (Math.log(F_MAX) - Math.log(F_MIN))) * (w - PAD_X * 2)
  const yOf = (db: number) => PAD_Y + plotH / 2 - (db / DB_RANGE) * (plotH / 2)
  const dbOf = (y: number) => Math.max(-12, Math.min(12, Math.round((((PAD_Y + plotH / 2 - y) / (plotH / 2)) * DB_RANGE) * 2) / 2))

  const curve = useMemo(() => {
    const r = eqResponse(local, CURVE_FREQS)
    let d = ''
    CURVE_FREQS.forEach((f, i) => {
      d += `${i ? 'L' : 'M'}${xOf(f).toFixed(1)},${yOf(Math.max(-DB_RANGE, Math.min(DB_RANGE, r[i]))).toFixed(1)}`
    })
    return d
    // biome-ignore lint/correctness/useExhaustiveDependencies: depends on size via xOf/yOf
  }, [local, w, h])

  // Live spectrum behind the curve
  useEffect(() => {
    const c = canvas.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const dpr = window.devicePixelRatio || 1
      if (c.width !== Math.round(w * dpr)) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const amb = ambientRgb()
      const { bars } = analyse()
      const n = bars.length
      const base = h - PAD_BOTTOM
      for (let i = 0; i < n; i++) {
        const x0 = xOf(30 * (16000 / 30) ** (i / n))
        const x1 = xOf(30 * (16000 / 30) ** ((i + 1) / n))
        const bh = bars[i] * plotH * 0.9
        ctx.fillStyle = `rgb(${amb} / ${0.08 + bars[i] * 0.18})`
        ctx.fillRect(x0, base - bh, Math.max(1, x1 - x0 - 1), bh)
      }
    }
    draw()
    return () => cancelAnimationFrame(raf)
    // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on size
  }, [w, h])

  const commit = (next: number[]) => {
    setLocal(next)
    // Batch store/engine writes to one per frame (dragging stays smooth)
    if (!pending.current) requestAnimationFrame(() => {
      if (pending.current) onChange(pending.current)
      pending.current = null
    })
    pending.current = next
  }

  const bandAt = (x: number) => {
    let best = 0
    EQ_BANDS.forEach((f, i) => {
      if (Math.abs(xOf(f) - x) < Math.abs(xOf(EQ_BANDS[best]) - x)) best = i
    })
    return best
  }

  const point = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  return (
    <div
      ref={box}
      className={cx('relative h-[170px] w-full touch-none select-none overflow-hidden rounded-xl border border-line bg-canvas sm:h-[200px]', !enabled && 'opacity-60')}
      onPointerDown={(e) => {
        const { x, y } = point(e)
        const band = bandAt(x)
        const now = Date.now()
        if (lastTap.current.band === band && now - lastTap.current.t < 320) {
          const next = [...local]
          next[band] = 0
          commit(next)
          lastTap.current = { band: -1, t: 0 }
          return
        }
        lastTap.current = { band, t: now }
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        setDrag(band)
        const next = [...local]
        next[band] = dbOf(y)
        commit(next)
      }}
      onPointerMove={(e) => {
        if (drag === null) return
        const next = [...local]
        next[drag] = dbOf(point(e).y)
        if (next[drag] !== local[drag]) commit(next)
      }}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" aria-hidden />
      <svg width={w} height={h} className="absolute inset-0" role="group" aria-label="Equalizer curve — drag a point up or down, double-tap to reset it">
        <defs>
          <linearGradient id="eqfill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgb(var(--amb))" stopOpacity="0.35" />
            <stop offset="1" stopColor="rgb(var(--amb))" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[12, 6, 0, -6, -12].map((db) => (
          <g key={db}>
            <line x1={PAD_X} x2={w - PAD_X} y1={yOf(db)} y2={yOf(db)} stroke="var(--color-border-subtle)" strokeDasharray={db === 0 ? undefined : '3 5'} strokeWidth={db === 0 ? 1.2 : 1} />
            <text x={PAD_X + 2} y={yOf(db) - 3} fontSize="9" fill="var(--color-text-muted)">{db > 0 ? `+${db}` : db}</text>
          </g>
        ))}
        <path d={`${curve}L${xOf(F_MAX)},${yOf(0)}L${xOf(F_MIN)},${yOf(0)}Z`} fill="url(#eqfill)" />
        <path d={curve} fill="none" stroke="rgb(var(--amb))" strokeWidth="2.5" strokeLinejoin="round" style={{ filter: 'drop-shadow(0 0 6px rgb(var(--amb) / 0.6))' }} />
        {EQ_BANDS.map((f, i) => {
          const cx0 = xOf(f)
          const cy0 = yOf(local[i])
          const active = drag === i
          return (
            <g
              key={f}
              tabIndex={0}
              role="slider"
              aria-label={`${fmtF(f)} Hz`}
              aria-valuemin={-12}
              aria-valuemax={12}
              aria-valuenow={local[i]}
              aria-valuetext={fmtDb(local[i])}
              className="outline-none [&:focus-visible>circle:last-child]:stroke-[3]"
              onKeyDown={(e) => {
                const step = e.key === 'ArrowUp' ? 0.5 : e.key === 'ArrowDown' ? -0.5 : 0
                if (!step && e.key !== '0') return
                e.preventDefault()
                const next = [...local]
                next[i] = e.key === '0' ? 0 : Math.max(-12, Math.min(12, next[i] + step))
                commit(next)
              }}
            >
              <line x1={cx0} x2={cx0} y1={yOf(0)} y2={cy0} stroke="rgb(var(--amb) / 0.35)" strokeWidth="1" />
              <circle cx={cx0} cy={cy0} r={active ? 9 : 6.5} fill={active ? 'rgb(var(--amb))' : 'var(--color-bg-elevated)'} stroke="rgb(var(--amb))" strokeWidth="2" />
              <text x={cx0} y={h - 7} fontSize="10" textAnchor="middle" fill={active ? 'rgb(var(--amb))' : 'var(--color-text-muted)'}>
                {fmtF(f)}
              </text>
            </g>
          )
        })}
      </svg>
      {drag !== null && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-lg bg-fg px-2 py-1 text-xs font-semibold tabular-nums text-canvas shadow-lg"
          style={{ left: Math.max(44, Math.min(w - 44, xOf(EQ_BANDS[drag]))), top: Math.max(2, yOf(local[drag]) - 34) }}
        >
          {fmtDb(local[drag])} · {fmtF(EQ_BANDS[drag])}Hz
        </div>
      )}
    </div>
  )
}

export function EqPanel({ onClose, inline = false }: { onClose?: () => void; inline?: boolean }) {
  const { eq, eqEnabled, eqPreset, crossfade, smartFade, normalization, customEq, set } = useSettings()
  const [naming, setNaming] = useState<string | null>(null)
  const headroom = eqEnabled ? eqPeakDb(eq) : 0
  const apply = (name: string, gains: number[]) => set({ eq: [...gains], eqPreset: name, eqEnabled: true })

  const Chip = ({ name, gains, custom }: { name: string; gains: number[]; custom?: boolean }) => (
    <span className="relative shrink-0">
      <button
        type="button"
        onClick={() => apply(name, gains)}
        className={cx(
          'touch-lg flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors',
          eqEnabled && eqPreset === name ? 'border-brand bg-brand text-black' : 'border-line text-fg-2 hover:border-brand/50 hover:text-fg',
          custom && 'pr-7',
        )}
      >
        {custom && <Star className="h-3 w-3" />}
        {name}
      </button>
      {custom && (
        <button
          type="button"
          aria-label={`Delete preset ${name}`}
          onClick={() => {
            const { [name]: _gone, ...rest } = customEq
            set({ customEq: rest })
          }}
          className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full text-fg-3 hover:text-fg"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  )

  return (
    <div className={cx('w-full space-y-4 rounded-2xl border border-line bg-elevated p-3 sm:p-4', !inline && 'w-[min(94vw,480px)] shadow-2xl')}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-display text-xl leading-none">Equalizer</div>
          <div className="mt-1 truncate text-[11px] text-fg-3">
            {eqEnabled ? `${eqPreset}${headroom > 0.4 ? ` · auto headroom −${headroom.toFixed(1)} dB` : ''}` : 'Off — drag the curve or pick a preset'}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton label="Reset to Flat" size="sm" onClick={() => apply('Flat', EQ_PRESETS.Flat)}>
            <RotateCcw className="h-4 w-4" />
          </IconButton>
          <Toggle label="Equalizer" checked={eqEnabled} onChange={(v) => set({ eqEnabled: v })} />
          {onClose && (
            <IconButton label="Close" size="sm" onClick={onClose}>
              <X className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </div>

      <EqCurve gains={eq} enabled={eqEnabled} onChange={(g) => set({ eq: g, eqPreset: 'Custom', eqEnabled: true })} />
      <p className="-mt-2 text-center text-[11px] text-fg-3">Drag a point up or down · double-tap a point to zero it</p>

      <div className="space-y-2">
        {EQ_PRESET_GROUPS.slice(1).map((g) => (
          <div key={g.group} className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-[10px] font-semibold uppercase tracking-wider text-fg-3">{g.group}</span>
            <div className="no-scrollbar -mr-3 flex min-w-0 flex-1 gap-1.5 overflow-x-auto pr-3">
              {Object.entries(g.presets).map(([name, gains]) => (
                <Chip key={name} name={name} gains={gains} />
              ))}
            </div>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <span className="w-14 shrink-0 text-[10px] font-semibold uppercase tracking-wider text-fg-3">Mine</span>
          <div className="no-scrollbar -mr-3 flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pr-3">
            {Object.entries(customEq).map(([name, gains]) => (
              <Chip key={name} name={name} gains={gains} custom />
            ))}
            {naming === null ? (
              <button
                type="button"
                onClick={() => setNaming('')}
                className="touch-lg flex shrink-0 items-center gap-1 rounded-full border border-dashed border-line px-3 py-1.5 text-xs text-fg-3 hover:text-fg"
              >
                <Plus className="h-3 w-3" /> Save Current
              </button>
            ) : (
              <form
                className="flex shrink-0 items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = naming.trim().slice(0, 24)
                  if (!name) return setNaming(null)
                  set({ customEq: { ...customEq, [name]: [...eq] }, eqPreset: name, eqEnabled: true })
                  setNaming(null)
                }}
              >
                <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} placeholder="Name" className="w-24 rounded-full border border-line bg-canvas px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <button type="submit" className="rounded-full bg-brand px-3 py-1.5 text-xs font-semibold text-black">Save</button>
              </form>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-3 border-t border-line pt-3">
        <div className="space-y-1">
          <div className="flex justify-between text-sm">
            <span className="text-fg-2">Crossfade</span>
            <span className="tabular-nums text-fg-3">{crossfade === 0 ? 'Gapless' : `${crossfade}s`}</span>
          </div>
          <Fader label="Crossfade Seconds" value={crossfade} min={0} max={12} step={1} onChange={(v) => set({ crossfade: v })} />
        </div>
        {crossfade > 0 && (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm text-fg-2">Smart Crossfade</div>
              <div className="text-xs text-fg-3">Fades over each song's own ending and skips silence. Albums play straight through.</div>
            </div>
            <Toggle label="Smart Crossfade" checked={smartFade} onChange={(v) => set({ smartFade: v })} />
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm text-fg-2">Loudness Levelling</div>
            <div className="text-xs text-fg-3">Every song at Spotify's level, so the two sound the same in the car.</div>
          </div>
          <Segmented<Normalization>
            value={normalization}
            onChange={(v) => set({ normalization: v })}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'track', label: 'Track' },
              { value: 'album', label: 'Album' },
            ]}
          />
        </div>
      </div>
    </div>
  )
}
