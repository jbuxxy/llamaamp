// Versions of one book (narrations, editions) stacked on the shelf: the front cover with the others peeking out behind
// it. Tapping the stack lifts every cover out of it: they float up and bob in the air, each with its narrator under
// it. Tap one to open it; tap anywhere else and they settle back into the stack. The front is the copy opened or
// listened to last (server/versions.ts), so the one you open is in front next time.
import { Check, Layers } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { Book } from '@/shared/types'
import { useIdleClose } from '../lib/hooks'
import { type Box, FLOAT_LABEL, type FloatLayout, floatLayout, type ShelfEntry } from '../lib/stacks'
import { BookCover, bookPct } from './Books'
import { cx } from './ui'

/** What tells this copy apart: its label or narrator. */
export const versionName = (b: Book) => b.version ?? b.narrator ?? 'Unknown Narrator'

function progressText(b: Book): string {
  if (b.progress?.finished) return 'Finished'
  const pct = bookPct(b)
  return pct > 0 ? `${Math.max(1, Math.round(pct * 100))}% Listened` : 'Not Started'
}

/** The covers peeking out behind a stack's front cover (up and to the right, the farthest first). Put it before the
 *  front cover, inside the same positioned box. */
export function StackPeek({ entry, w = 280, className }: { entry: ShelfEntry; w?: number; className?: string }) {
  const behind = entry.books.filter((b) => b !== entry.front).slice(0, 2)
  return (
    <>
      {[...behind].reverse().map((b) => {
        const i = behind.indexOf(b) + 1
        return (
          <div key={b.id} aria-hidden className="absolute inset-0" style={{ transform: `translate(${i * 5}%, ${-i * 5}%) rotate(${i * 3}deg)` }}>
            <BookCover book={b} w={w} spine={false} className={cx('h-full w-full brightness-[0.6]', className)} />
          </div>
        )
      })}
    </>
  )
}

/** "3" with a stack icon, for a stack's front cover */
export function StackBadge({ n, className }: { n: number; className?: string }) {
  return (
    <span className={cx('absolute bottom-2.5 right-1.5 z-10 flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-xs text-white', className)}>
      <Layers className="h-3.5 w-3.5" />
      {n}
    </span>
  )
}

/** A stack on the bookshelf (shelves, authors and series views alike). */
export function ShelfStack({ entry }: { entry: ShelfEntry }) {
  const { front, books } = entry
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const nav = useNavigate()
  const pct = bookPct(front)
  const finished = front.progress?.finished
  return (
    <div className="shelf-item w-[94px] sm:w-[128px]" style={{ boxSizing: 'content-box' }}>
      <button
        ref={ref}
        type="button"
        onClick={() => setOpen(true)}
        // No aspect-square here: WebKit makes a square button 19px taller than its square cover, dropping the plank
        className={cx('lift relative mb-0 block w-full text-left transition-opacity', open && 'opacity-0')}
        title={`${front.title} — ${books.length} Versions`}
        aria-haspopup="dialog"
        aria-label={`${front.title}, ${books.length} Versions`}
      >
        <StackPeek entry={entry} />
        <div className="relative">
          <BookCover book={front} w={280} className="w-full" />
          {finished && (
            <span className="absolute right-1.5 top-1.5 z-10 grid h-6 w-6 place-items-center rounded-full bg-brand text-black shadow">
              <Check className="h-4 w-4" />
            </span>
          )}
          {front.series?.sequence && (
            <span className="font-display absolute left-2.5 top-1.5 z-10 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white">#{front.series.sequence}</span>
          )}
          <StackBadge n={books.length} />
          {pct > 0 && !finished && (
            <div className="absolute inset-x-0 bottom-0 z-10 h-1.5 bg-black/50">
              <div className="h-full bg-brand" style={{ width: `${pct * 100}%` }} />
            </div>
          )}
        </div>
      </button>
      <div className="plank" />
      <div className="mt-2 min-w-0">
        <div className="truncate text-[13px] font-medium leading-tight">{front.title}</div>
        <div className="truncate text-xs text-fg-3">{books.length} Versions</div>
      </div>
      {open && <FloatingVersions entry={entry} anchor={ref} onClose={() => setOpen(false)} onChoose={(b) => nav(`/books/${b.id}`)} />}
    </div>
  )
}

const boxOf = (el: HTMLElement | null): Box => {
  const r = el?.getBoundingClientRect()
  return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : { left: innerWidth / 2 - 50, top: innerHeight / 2 - 50, width: 100, height: 100 }
}

/** A few sparks thrown out of the stack as it opens */
function Sparks({ origin }: { origin: Box }) {
  const sparks = useMemo(
    () =>
      Array.from({ length: 14 }, (_, i) => {
        const a = (i / 14) * Math.PI * 2 + Math.random() * 0.5
        const d = 50 + Math.random() * 90
        return { dx: Math.cos(a) * d, dy: Math.sin(a) * d - 30, s: 3 + Math.random() * 4, delay: Math.random() * 0.15 }
      }),
    [],
  )
  const x = origin.left + origin.width / 2
  const y = origin.top + origin.height / 2
  return (
    <>
      {sparks.map((p, i) => (
        <motion.span
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set
          key={i}
          aria-hidden
          className="pointer-events-none absolute rounded-full"
          style={{ left: x, top: y, width: p.s, height: p.s, background: 'var(--color-brand-glow)', boxShadow: '0 0 10px 2px var(--color-brand-glow)' }}
          initial={{ x: 0, y: 0, opacity: 0, scale: 0.4 }}
          animate={{ x: p.dx, y: p.dy, opacity: [0, 1, 0], scale: [0.4, 1, 0.2] }}
          transition={{ duration: 0.9, delay: p.delay, ease: 'easeOut' }}
        />
      ))}
    </>
  )
}

/** The versions floating out of a stack (anchor): over the page, bobbing, until one is chosen or the stack closes. */
export function FloatingVersions({
  entry,
  anchor,
  onClose,
  onChoose,
  maxSize = 170,
}: {
  entry: ShelfEntry
  anchor: RefObject<HTMLElement | null>
  onClose: () => void
  onChoose: (b: Book) => void
  /** largest cover, px (Drive asks for bigger) */
  maxSize?: number
}) {
  const { front } = entry
  // The front first, the rest as they sit in the stack
  const [order] = useState(() => [front, ...entry.books.filter((b) => b !== front)])
  const reduce = useReducedMotion()
  const [origin, setOrigin] = useState<Box>(() => boxOf(anchor.current))
  const [view, setView] = useState(() => ({ width: innerWidth, height: innerHeight }))
  const [closing, setClosing] = useState(false)
  const first = useRef<HTMLButtonElement>(null)
  const layout: FloatLayout = floatLayout(order.length, origin, view, maxSize)

  // Follow the window (a phone turned sideways, a resized window): the stack moves, and so does where they float
  useLayoutEffect(() => {
    const onResize = () => {
      setView({ width: innerWidth, height: innerHeight })
      setOrigin(boxOf(anchor.current))
    }
    addEventListener('resize', onResize)
    return () => removeEventListener('resize', onResize)
  }, [anchor])

  const close = () => {
    if (closing) return
    if (reduce) return onClose()
    setClosing(true)
    setTimeout(onClose, 520)
  }
  const choose = (b: Book) => {
    onClose()
    onChoose(b)
  }

  // Escape closes; the page under it stays put
  const closeRef = useRef(close)
  closeRef.current = close
  // In Drive, left alone they settle back into the stack
  useIdleClose(true, () => closeRef.current())
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current()
    addEventListener('keydown', h)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    first.current?.focus({ preventScroll: true })
    return () => {
      removeEventListener('keydown', h)
      document.body.style.overflow = overflow
    }
  }, [])

  const { size } = layout
  const headW = Math.min(view.width - 32, 440)
  const headX = Math.min(Math.max(layout.headX, headW / 2 + 16), view.width - headW / 2 - 16)
  const ox = origin.left + origin.width / 2
  const oy = origin.top + origin.height / 2

  return createPortal(
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={`Versions of ${front.title}`}
      className="fixed inset-0 z-[90] overflow-hidden"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
    >
      {/* The page dims a little and blurs: the covers float over it */}
      <motion.div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-black/55 backdrop-blur-[3px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: closing ? 0 : 1 }}
        transition={{ duration: reduce ? 0 : 0.35, delay: closing ? 0.15 : 0 }}
      />
      {!reduce && !closing && <Sparks origin={origin} />}
      <div className="pointer-events-none absolute -translate-y-full text-center text-white" style={{ left: headX - headW / 2, top: layout.headY, width: headW }}>
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: closing ? 0 : 1, y: 0 }} transition={{ duration: 0.3, delay: closing || reduce ? 0 : 0.25 }}>
          <div className="font-display line-clamp-2 text-2xl leading-tight drop-shadow sm:text-3xl">{front.title}</div>
          <div className="truncate text-sm text-white/75">
            {front.author} · {order.length} Versions
          </div>
        </motion.div>
      </div>
      {order.map((b, i) => {
        const slot = layout.slots[i]
        // Out of the stack as it sits on the shelf: the front flat, the ones behind turned the way they peek out
        const inStack = { x: ox - slot.x, y: oy - slot.y, scale: origin.width / size, rotate: i ? Math.min(i, 2) * 3 : 0, opacity: i > 2 ? 0 : 1 }
        const aloft = { x: 0, y: 0, scale: 1, rotate: slot.rotate, opacity: 1 }
        const bob = 2.6 + ((i * 0.37) % 1.1) // each at its own pace, so they never move as one
        const arrive = 0.75 + i * 0.08
        const pct = bookPct(b)
        return (
          <motion.div
            key={b.id}
            className="absolute"
            style={{ left: slot.x - size / 2, top: slot.y - size / 2, width: size, zIndex: order.length - i }}
            initial={reduce ? aloft : inStack}
            animate={closing ? { ...inStack, opacity: i > 2 ? 0 : 1 } : aloft}
            transition={
              reduce
                ? { duration: 0 }
                : closing
                  ? { type: 'spring', stiffness: 260, damping: 30, delay: (order.length - 1 - i) * 0.04 }
                  : { type: 'spring', stiffness: 110, damping: 13, mass: 0.9, delay: i * 0.08 }
            }
          >
            {/* Bobbing in the air, with a little sway */}
            <motion.div
              animate={reduce || closing ? { y: 0, rotate: 0 } : { y: [0, -11, 0], rotate: [-1.2, 1.2, -1.2] }}
              transition={reduce || closing ? { duration: 0.2 } : { duration: bob, repeat: Infinity, ease: 'easeInOut', delay: arrive }}
            >
              <button
                ref={i === 0 ? first : undefined}
                type="button"
                onClick={() => choose(b)}
                aria-label={`${versionName(b)}: ${progressText(b)}`}
                className="group relative block w-full rounded-[6px] outline-none transition-transform duration-200 hover:scale-[1.04] focus-visible:ring-4 focus-visible:ring-brand/50 active:scale-95"
                style={{ height: size }}
              >
                <span aria-hidden className="absolute -inset-3 rounded-2xl opacity-20 blur-2xl transition-opacity group-hover:opacity-40 group-focus-visible:opacity-40" style={{ background: 'var(--color-brand-glow)' }} />
                <BookCover book={b} w={400} className="relative h-full w-full shadow-[0_24px_40px_-12px_rgba(0,0,0,0.75)]" />
                {b.progress?.finished && (
                  <span className="absolute right-2 top-2 z-10 grid h-7 w-7 place-items-center rounded-full bg-brand text-black shadow">
                    <Check className="h-4 w-4" />
                  </span>
                )}
                {pct > 0 && !b.progress?.finished && (
                  <span className="absolute inset-x-0 bottom-0 z-10 block h-1.5 bg-black/50">
                    <span className="block h-full bg-brand" style={{ width: `${pct * 100}%` }} />
                  </span>
                )}
              </button>
            </motion.div>
            {/* Its shadow on the "floor": smaller as the cover rises */}
            <motion.div
              aria-hidden
              className="mx-auto mt-3 h-2.5 w-3/4 rounded-[50%] bg-black/60 blur-[5px]"
              animate={reduce || closing ? { scaleX: 1, opacity: closing ? 0 : 0.8 } : { scaleX: [1, 0.78, 1], opacity: [0.8, 0.45, 0.8] }}
              transition={reduce || closing ? { duration: 0.2 } : { duration: bob, repeat: Infinity, ease: 'easeInOut', delay: arrive }}
            />
            <motion.div
              className="pointer-events-none mt-1.5 text-center text-white"
              style={{ height: FLOAT_LABEL - 24 }}
              initial={{ opacity: 0 }}
              animate={{ opacity: closing ? 0 : 1 }}
              transition={{ duration: 0.25, delay: closing || reduce ? 0 : 0.45 + i * 0.08 }}
            >
              <div className="truncate text-sm font-medium drop-shadow">{versionName(b)}</div>
              <div className="truncate text-xs text-white/70">{progressText(b)}</div>
            </motion.div>
          </motion.div>
        )
      })}
    </motion.div>,
    document.body,
  )
}
