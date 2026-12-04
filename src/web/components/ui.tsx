import { Disc3, Loader2, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { artUrl } from '../lib/format'
import { useIdleClose } from '../lib/hooks'
import { useToasts } from '../store/toast'

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ')
}

export function Cover({
  thumb,
  size = 300,
  room,
  className,
  glow,
  fade,
}: {
  thumb?: string
  size?: number
  room?: string
  className?: string
  /** bass-pulsed ambient halo */ glow?: boolean
  /** crossfade into new art once it has loaded, instead of swapping (Drive's big cover) */ fade?: boolean
}) {
  const src = artUrl(thumb, size, room)
  const art = fade ? <FadeArt src={src} /> : src ? (
    <img src={src} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
  ) : (
    placeholder
  )
  if (!glow) return <div className={cx('relative overflow-hidden bg-elevated shrink-0', className)}>{art}</div>
  // The halo sits outside the clipped art, so the art lives in an inner clip box
  return (
    <div className={cx('bass-fx relative shrink-0', className)}>
      <BassGlow />
      <div className="absolute inset-0 overflow-hidden rounded-[inherit] bg-elevated">{art}</div>
    </div>
  )
}

const placeholder = (
  <div className="absolute inset-0 grid place-items-center text-fg-3">
    <Disc3 className="h-1/3 w-1/3" />
  </div>
)

/** The old art stays put while the new one loads, then the new one fades in over it. Only opacity changes, so the
 *  car's GPU composites it without repainting. A change mid-fade just retargets the incoming layer. */
function FadeArt({ src }: { src?: string }) {
  const [shown, setShown] = useState(src)
  // Ready is tied to the src it was for, so a quick second change can't inherit the first one's "loaded"
  const [readySrc, setReadySrc] = useState<string | undefined | null>(null)
  const ready = readySrc === src && src !== shown
  // Two frames after load, so the browser has painted it at opacity 0 and the change animates
  const arrive = () => {
    const s = src
    requestAnimationFrame(() => requestAnimationFrame(() => setReadySrc(s)))
  }
  useEffect(() => {
    if (src !== shown && !src) arrive()
  }, [src, shown]) // eslint-disable-line react-hooks/exhaustive-deps
  // Swap layers once the fade has run (a timer, not transitionend, which doesn't fire if the car skips a frame)
  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => setShown(src), 750)
    return () => clearTimeout(t)
  }, [ready, src])
  const layer = (s: string | undefined, top: boolean) => {
    const cls = cx('absolute inset-0 h-full w-full', top && 'transition-opacity duration-700 ease-out', top && !ready && 'opacity-0')
    return s ? (
      <img key={s} src={s} alt="" decoding="async" className={cx(cls, 'object-cover')} onLoad={top ? arrive : undefined} onError={top ? arrive : undefined} />
    ) : (
      <div key="none" className={cx(cls, 'bg-elevated')}>
        {placeholder}
      </div>
    )
  }
  return (
    <>
      {layer(shown, false)}
      {src !== shown && layer(src, true)}
    </>
  )
}

/** Ambient-coloured halo that pulses with the bass. Put it first inside a `bass-fx relative` element; the
 *  shadow is drawn once and only its opacity changes per frame (GPU-composited, no repaint). */
export function BassGlow({ className }: { className?: string }) {
  return <span aria-hidden className={cx('bass-glow', className)} />
}

export function IconButton({
  label,
  onClick,
  children,
  active,
  className,
  size = 'md',
  disabled,
}: {
  label: string
  onClick?: () => void
  children: ReactNode
  active?: boolean
  className?: string
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
}) {
  const s = { sm: 'h-8 w-8', md: 'h-10 w-10', lg: 'h-14 w-14' }[size]
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'touch-lg grid shrink-0 place-items-center rounded-full transition-[background,color,transform] duration-150 active:scale-90 disabled:opacity-40',
        active ? 'text-amb' : 'text-fg-2 hover:text-fg',
        'hover:bg-elevated',
        s,
        className,
      )}
    >
      {children}
    </button>
  )
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex items-end justify-between gap-4">
      <h2 className="font-display text-2xl text-fg">{children}</h2>
      {right}
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('h-6 w-6 animate-spin text-brand', className)} />
}

export function Loading() {
  return (
    <div className="grid place-items-center py-24">
      <Spinner />
    </div>
  )
}

export function ErrorNote({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="mx-auto my-16 max-w-md rounded-2xl border border-line bg-surface p-6 text-center">
      <p className="text-fg-2">{message}</p>
      {retry && (
        <button type="button" onClick={retry} className="mt-4 rounded-full bg-brand px-5 py-2 font-medium text-black">
          Try Again
        </button>
      )}
    </div>
  )
}

export function Toasts() {
  const { toasts, dismiss } = useToasts()
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[100] flex flex-col items-center gap-2 px-4 safe-t">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: -16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 420, damping: 30 }}
            className={cx(
              'pointer-events-auto flex max-w-md items-center gap-3 rounded-xl border bg-elevated px-4 py-3 text-sm shadow-2xl',
              t.kind === 'error' ? 'border-red-500/50' : t.kind === 'success' ? 'border-brand/50' : 'border-line',
            )}
          >
            <span className="flex-1">{t.message}</span>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  t.action?.run()
                  dismiss(t.id)
                }}
                className="font-display shrink-0 rounded-full bg-brand px-3 py-1 text-black"
              >
                {t.action.label}
              </button>
            )}
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="text-fg-3 hover:text-fg">
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}

export function Segmented<T extends string>({ value, options, onChange, className }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; className?: string }) {
  return (
    // Phones: options split the full width evenly; wider screens size to content
    <div className={cx('flex w-full rounded-xl border border-line bg-canvas p-1 sm:inline-flex sm:w-auto', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx(
            'touch-lg flex min-w-0 flex-1 basis-0 items-center justify-center rounded-lg px-3 py-1.5 text-sm font-medium transition-colors sm:flex-none sm:basis-auto',
            value === o.value ? 'bg-elevated text-fg shadow' : 'text-fg-3 hover:text-fg-2',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="relative inline-flex shrink-0 cursor-pointer items-center" aria-label={label} title={label}>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="h-7 w-12 rounded-full bg-line transition-colors peer-checked:bg-brand" />
      <span className="absolute left-1 top-1 h-5 w-5 rounded-full bg-white transition-transform peer-checked:translate-x-5" />
    </label>
  )
}

export function Fader({ value, onChange, min = 0, max = 1, step = 0.01, label, className }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; label: string; className?: string }) {
  const fill = ((value - min) / (max - min)) * 100
  return (
    <input
      type="range"
      aria-label={label}
      className={cx('fader w-full', className)}
      min={min}
      max={max}
      step={step}
      value={value}
      style={{ '--fill': `${fill}%` } as React.CSSProperties}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  )
}

export function Modal({ open, onClose, children, className }: { open: boolean; onClose: () => void; children: ReactNode; className?: string }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  useIdleClose(open, onClose)
  // Portal to <body>: a parent with backdrop-filter (the frosted settings cards)
  // would otherwise become the containing block and trap the modal under later cards.
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[90] grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onPointerDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            className={cx('relative max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-3xl border border-line bg-surface p-6 shadow-2xl', className)}
          >
            <IconButton label="Close" onClick={onClose} className="absolute right-3 top-3" size="sm">
              <X className="h-5 w-5" />
            </IconButton>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}

/**
 * A menu floating over the page next to its button. Opens below when it fits, flips above when it
 * doesn't, and is always fully on screen (never clipped by a scroll container). Closes on outside tap or scroll.
 */
export function FloatingMenu({ anchor, onClose, className, children }: { anchor: HTMLElement | null; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  useLayoutEffect(() => {
    const a = anchor?.getBoundingClientRect()
    const m = ref.current
    if (!a || !m) return
    const pad = 8
    const vh = window.visualViewport?.height ?? innerHeight
    const h = m.offsetHeight
    let top = a.bottom + 4
    if (top + h > vh - pad) top = a.top - 4 - h >= pad ? a.top - 4 - h : Math.max(pad, vh - pad - h)
    setPos({ top, right: Math.max(pad, innerWidth - a.right) })
  }, [anchor])
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !anchor?.contains(t)) onClose()
    }
    const scrolled = (e: Event) => !ref.current?.contains(e.target as Node) && onClose()
    const t = setTimeout(() => document.addEventListener('pointerdown', outside), 0)
    document.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', onClose)
    return () => {
      clearTimeout(t)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', onClose)
    }
  }, [anchor, onClose])
  return createPortal(
    <div
      ref={ref}
      style={pos ? { top: pos.top, right: pos.right } : { top: 0, right: 0, visibility: 'hidden' }}
      className={cx('fixed z-[60] rounded-xl border border-line bg-elevated p-1.5 shadow-2xl', className)}
    >
      {children}
    </div>,
    document.body,
  )
}

/**
 * One line of text that, when it doesn't fit, glides slowly to show the rest, pauses, and glides back
 * (ping-pong, ~30 px/s, soft-faded edges). Fits → plain text, no motion. Give it `key` = the item's id so a
 * new song starts from the beginning.
 */
export function Marquee({ children, className }: { children: ReactNode; className?: string }) {
  const outer = useRef<HTMLSpanElement>(null)
  const inner = useRef<HTMLSpanElement>(null)
  const [over, setOver] = useState(false)
  useLayoutEffect(() => {
    const o = outer.current
    const i = inner.current
    if (!o || !i) return
    let anim: Animation | null = null
    const run = () => {
      anim?.cancel()
      anim = null
      const dist = Math.ceil(i.scrollWidth - o.clientWidth)
      setOver(dist > 1)
      if (dist <= 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const move = Math.max(1500, (dist / 30) * 1000)
      const pause = 2000
      const total = 2 * (move + pause)
      const at = (x: number, t: number): Keyframe => ({ transform: `translateX(${x}px)`, offset: t / total, easing: 'ease-in-out' })
      anim = i.animate([at(0, 0), at(0, pause), at(-dist, pause + move), at(-dist, 2 * pause + move), at(0, total)], { duration: total, iterations: Infinity })
    }
    run()
    const ro = new ResizeObserver(run)
    ro.observe(o)
    ro.observe(i)
    return () => {
      ro.disconnect()
      anim?.cancel()
    }
  }, [])
  return (
    <span
      ref={outer}
      className={cx('block overflow-hidden whitespace-nowrap', over && '[mask-image:linear-gradient(90deg,transparent,#000_10px,#000_calc(100%-10px),transparent)]', className)}
    >
      <span ref={inner} className="inline-block px-[2px]">
        {children}
      </span>
    </span>
  )
}

/** Round × at the end of a text field; shown only while it has text. Keeps focus in the field. */
export function ClearButton({ show, onClear, className }: { show: boolean; onClear: () => void; className?: string }) {
  if (!show) return null
  return (
    <button
      type="button"
      aria-label="Clear"
      onPointerDown={(e) => e.preventDefault()}
      onClick={onClear}
      className={cx('absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-fg-3 hover:bg-elevated hover:text-fg', className)}
    >
      <span className="grid h-5 w-5 place-items-center rounded-full bg-fg-3/25">
        <X className="h-3.5 w-3.5" strokeWidth={2.5} />
      </span>
    </button>
  )
}

/** Jukebox (lucide has none): arched cabinet, record window, speaker grille. Sized/coloured like a lucide icon. */
export function JukeboxIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M4 22V10a8 8 0 0 1 16 0v12Z" />
      <path d="M4 22h16" />
      <circle cx="12" cy="10" r="3" />
      <circle cx="12" cy="10" r="0.5" fill="currentColor" />
      <path d="M8 16.5h8M8 19.5h8" />
    </svg>
  )
}
