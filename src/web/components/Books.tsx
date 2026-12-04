import { Bookmark as BookmarkIcon, Check, Gauge, Mic, Moon, Pause, Play, Plus, RotateCcw, RotateCw, SkipBack, SkipForward, StickyNote, Trash2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { useIdleClose, useScrub } from '../lib/hooks'
import type { Book, BookDetail, Bookmark, Chapter, Me } from '@/shared/types'
import { Api } from '../lib/api'
import { bookCoverUrl, fmtTime, fmtHours } from '../lib/format'
import { inProgress } from '../lib/bookProgress'
import { offlineCover } from '../offline/downloads'
import { bookPosition, chapterAt, currentChapter, sendBookmarkDelete, sendBookmarkNote, SPEEDS, useBook } from '../store/book'
import { usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import { toast } from '../store/toast'
import { BassGlow, cx, Fader, IconButton, Modal, Segmented, Spinner } from './ui'

/** The rounded buttons beside the audiobook player */
const PILL = 'touch-lg font-display flex items-center justify-center gap-1.5 rounded-full border px-3 py-1.5'

export function BookCover({
  book,
  w = 400,
  className,
  spine = true,
  glow,
}: { book: Pick<Book, 'id' | 'title' | 'coverV'>; w?: number; className?: string; spine?: boolean; glow?: boolean }) {
  const [ok, setOk] = useState(true)
  const art = ok ? (
    <img src={offlineCover(book.id) ?? bookCoverUrl(book.id, w, book.coverV)} alt={book.title} loading="lazy" decoding="async" onError={() => setOk(false)} className="absolute inset-0 h-full w-full object-cover" />
  ) : (
    <div className="font-display absolute inset-0 grid place-items-center bg-gradient-to-br from-brand-muted to-elevated p-3 text-center text-xl text-fg">{book.title}</div>
  )
  if (!glow) return <div className={cx('relative aspect-square overflow-hidden bg-elevated', spine && 'book-spine', className)}>{art}</div>
  return (
    <div className={cx('bass-fx relative aspect-square', className)}>
      <BassGlow />
      {/* h-full w-full too: .book-spine sets position: relative, which overrides absolute inset-0 */}
      <div className={cx('absolute inset-0 h-full w-full overflow-hidden rounded-[inherit] bg-elevated', spine && 'book-spine')}>{art}</div>
    </div>
  )
}

/** 0..1 through the book */
export const bookPct = (b: Book) => (b.progress ? (b.progress.finished ? 1 : b.progress.duration ? b.progress.position / b.progress.duration : 0) : 0)

/** Books you're in the middle of, most recent first. */
/** Books under way, the latest first (see lib/bookProgress) */
export const booksInProgress = inProgress

/** "12 min left": whole minutes, rounded up so it never promises less than there is */
const minutesLeft = (ms: number) => {
  const m = Math.ceil(ms / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m} min left`
}

/** Ticks for the chapter-aware UI (position updates come from the player store). */
function useBookClock() {
  usePlayer((s) => s.position)
  const book = usePlayer((s) => s.book)
  const speed = useBook((s) => s.speed)
  const chapter = currentChapter()
  const pos = bookPosition()
  const total = book?.duration ?? 0
  const chPos = chapter ? pos - chapter.bookStart : 0
  return { book, chapter, pos, total, chPos, chDur: chapter?.duration ?? 0, speed, leftReal: (total - pos) / speed }
}

/** The whole book's time left, at the current speed ("18h 55m left") */
export function BookTimeLeft() {
  const { leftReal } = useBookClock()
  return <>{fmtHours(leftReal)} left</>
}

/** compact: the chapter's slider alone (the player bar, which shows the rest beside it) */
export function BookScrubber({ big = false, compact = false }: { big?: boolean; compact?: boolean }) {
  const { book, chapter, chPos, chDur, pos, total, leftReal, speed } = useBookClock()
  const seekBook = usePlayer((s) => s.seekBook)
  const { drag, setDrag, ref } = useScrub((v) => chapter && seekBook(chapter.bookStart + v))
  if (!book || !chapter) return null
  const shown = drag ?? chPos
  return (
    <div className="w-full space-y-2">
      <div className={cx('flex items-center gap-3 tabular-nums text-fg-3', big ? 'text-base' : 'text-xs')}>
        <span className={big ? 'w-16 text-right' : 'w-12 text-right'}>{fmtTime(shown)}</span>
        <input
          ref={ref}
          type="range"
          aria-label="Seek in chapter"
          className="fader flex-1"
          min={0}
          max={Math.max(1, chDur)}
          step={1000}
          value={Math.min(shown, chDur)}
          style={{ '--fill': `${chDur ? (shown / chDur) * 100 : 0}%` } as React.CSSProperties}
          onChange={(e) => setDrag(Number(e.target.value))}
        />
        <span className={big ? 'w-16' : 'w-12'}>-{fmtTime(chDur - shown)}</span>
      </div>
      {!compact && <div className={cx('flex items-center gap-3 text-fg-3', big ? 'text-sm' : 'text-[11px]')}>
        <span className="min-w-0 flex-1 truncate">
          Ch {chapter.index + 1} of {book.chapters.length} · {minutesLeft((chDur - shown) / speed)}
        </span>
        <div className="h-1 w-1/5 shrink-0 overflow-hidden rounded-full bg-line">
          <div className="h-full bg-brand" style={{ width: `${total ? (pos / total) * 100 : 0}%` }} />
        </div>
        <span className="tabular-nums">
          {fmtHours(leftReal)} left{speed !== 1 ? ` at ${speed}×` : ''}
        </span>
      </div>}
    </div>
  )
}

type ControlSize = 'md' | 'lg'

/** The big round play button, shared by the music and audiobook controls. */
export function PlayPauseButton({ size, icon, glow }: { size: ControlSize; icon: string; glow: string }) {
  const playing = usePlayer((s) => s.playing)
  const buffering = usePlayer((s) => s.buffering)
  const toggle = usePlayer((s) => s.toggle)
  return (
    <button
      type="button"
      aria-label={playing ? 'Pause' : 'Play'}
      onClick={toggle}
      className={cx('bass-fx touch-lg relative grid shrink-0 place-items-center rounded-full bg-fg text-canvas transition-transform duration-150 hover:scale-105 active:scale-95', size === 'lg' ? 'h-16 w-16' : 'h-11 w-11')}
    >
      <BassGlow className={glow} />
      {buffering ? <Spinner className="text-canvas" /> : playing ? <Pause className={cx(icon, 'fill-current')} /> : <Play className={cx(icon, 'ml-0.5 fill-current')} />}
    </button>
  )
}

function SkipButton({ seconds, back, size, icon }: { seconds: number; back?: boolean; size: ControlSize; icon: string }) {
  const skipBy = usePlayer((s) => s.skipBy)
  return (
    <IconButton label={back ? `Back ${seconds} seconds` : `Forward ${seconds} seconds`} onClick={() => skipBy(back ? -seconds : seconds)} size={size} className="relative text-fg">
      {back ? <RotateCcw className={icon} /> : <RotateCw className={icon} />}
      <span className={cx('absolute font-bold tabular-nums', size === 'md' ? 'text-[8px]' : 'text-[10px]')}>{seconds}</span>
    </IconButton>
  )
}

export function BookControls({ size = 'md' }: { size?: ControlSize }) {
  const prevChapter = useBook((s) => s.prevChapter)
  const nextChapter = useBook((s) => s.nextChapter)
  const skipBack = useSettings((s) => s.skipBack)
  const skipForward = useSettings((s) => s.skipForward)
  const icon = size === 'lg' ? 'h-8 w-8' : 'h-5 w-5'
  return (
    <div className={cx('flex items-center justify-center', size === 'lg' ? 'gap-2 sm:gap-4' : 'gap-1')}>
      <IconButton label="Previous Chapter" onClick={prevChapter} size={size}>
        <SkipBack className={cx(size === 'md' ? 'h-4 w-4' : 'h-6 w-6', 'fill-current')} />
      </IconButton>
      <SkipButton seconds={skipBack} back size={size} icon={icon} />
      <PlayPauseButton size={size} icon={icon} glow="[--glow-r:34px] [--glow-s:0px] [--glow-a:0.45]" />
      <SkipButton seconds={skipForward} size={size} icon={icon} />
      <IconButton label="Next Chapter" onClick={nextChapter} size={size}>
        <SkipForward className={cx(size === 'md' ? 'h-4 w-4' : 'h-6 w-6', 'fill-current')} />
      </IconButton>
    </div>
  )
}

function Popover({ open, onClose, children, className }: { open: boolean; onClose: () => void; children: React.ReactNode; className?: string }) {
  useEffect(() => {
    if (!open) return
    const h = (e: PointerEvent) => !(e.target as HTMLElement).closest('[data-popover]') && onClose()
    setTimeout(() => document.addEventListener('pointerdown', h), 0)
    return () => document.removeEventListener('pointerdown', h)
  }, [open, onClose])
  useIdleClose(open, onClose)
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          data-popover
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.5 } }}
          transition={{ duration: 0.15 }}
          className={cx('absolute bottom-full z-50 mb-2 rounded-2xl border border-line bg-elevated p-3 shadow-2xl', className)}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Voice Boost, one tap: `pill` has a label (Drive's top row), otherwise just the icon like the buttons beside it. */
export function VoiceBoostButton({ pill = false }: { pill?: boolean }) {
  const on = useSettings((s) => s.voiceBoost)
  const set = useSettings((s) => s.set)
  return (
    <button
      type="button"
      aria-label="Voice Boost"
      aria-pressed={on}
      title="Voice Boost: evens out narration and lifts it over road noise"
      onClick={() => {
        set({ voiceBoost: !on })
        toast(on ? 'Voice Boost off' : 'Voice Boost on', 'info')
      }}
      className={cx('touch-lg font-display flex items-center justify-center gap-2 rounded-full border transition-colors', on ? 'border-brand/60 bg-brand-surface text-brand' : 'border-line text-fg-2', pill ? 'px-4 py-2 text-base' : 'px-3 py-1.5 text-base')}
    >
      <Mic className="h-4 w-4" />
      {pill && 'Voice'}
    </button>
  )
}

export function SpeedButton({ big = false, icon = false }: { big?: boolean; icon?: boolean }) {
  const speed = useBook((s) => s.speed)
  const setSpeed = useBook((s) => s.setSpeed)
  const [open, setOpen] = useState(false)
  return (
    <div className="relative" data-popover>
      <button
        type="button"
        aria-label={`Speed ${speed}×`}
        onClick={() => setOpen(!open)}
        className={cx(PILL, 'tabular-nums', speed !== 1 ? 'border-brand/60 text-brand' : 'border-line text-fg-2', big ? 'text-2xl' : 'text-base')}
      >
        {!icon && <Gauge className={big ? 'h-6 w-6' : 'h-4 w-4'} />} {speed}×
      </button>
      <Popover open={open} onClose={() => setOpen(false)} className="left-1/2 w-72 -translate-x-1/2">
        <div className="font-display mb-2 text-center text-3xl tabular-nums">{speed.toFixed(2)}×</div>
        <Fader label="Speed" className="w-full" min={0.5} max={3} step={0.05} value={speed} onChange={setSpeed} />
        <div className="mt-3 grid grid-cols-5 gap-1.5">
          {SPEEDS.filter((s) => s !== 0.9 && s !== 1.35 && s !== 2.25).map((s) => (
            <button key={s} type="button" onClick={() => setSpeed(s)} className={cx('rounded-lg py-1.5 text-sm tabular-nums', s === speed ? 'bg-brand text-black' : 'bg-canvas text-fg-2 hover:text-fg')}>
              {s}
            </button>
          ))}
        </div>
        <p className="mt-2 text-center text-[11px] text-fg-3">Remembered for this book · pitch preserved</p>
      </Popover>
    </div>
  )
}

export function SleepButton({ big = false, icon = false }: { big?: boolean; icon?: boolean }) {
  const sleep = useBook((s) => s.sleep)
  const setSleep = useBook((s) => s.setSleep)
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => {
    if (sleep.kind !== 'time') return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [sleep.kind])
  const label = sleep.kind === 'time' ? fmtTime(sleep.until - Date.now()) : sleep.kind === 'chapter' ? 'End of ch.' : 'Sleep'
  return (
    <div className="relative" data-popover>
      <button
        type="button"
        aria-label="Sleep Timer"
        onClick={() => setOpen(!open)}
        className={cx(PILL, 'tabular-nums', sleep.kind !== 'off' ? 'border-brand/60 text-brand' : 'border-line text-fg-2', big ? 'text-2xl' : 'text-base')}
      >
        <Moon className={big ? 'h-6 w-6' : 'h-4 w-4'} /> {(!icon || sleep.kind === 'time') && label}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} className="left-1/2 w-60 -translate-x-1/2">
        <div className="grid grid-cols-3 gap-1.5">
          {[5, 10, 15, 30, 45, 60].map((m) => (
            <button key={m} type="button" onClick={() => { setSleep(m); setOpen(false) }} className="rounded-lg bg-canvas py-2 text-sm text-fg-2 hover:text-fg">
              {m} min
            </button>
          ))}
        </div>
        <button type="button" onClick={() => { setSleep('chapter'); setOpen(false) }} className="mt-1.5 w-full rounded-lg bg-canvas py-2 text-sm text-fg-2 hover:text-fg">
          End of Chapter
        </button>
        {sleep.kind !== 'off' && (
          <button type="button" onClick={() => { setSleep('off'); setOpen(false) }} className="mt-1.5 w-full rounded-lg py-2 text-sm text-red-400 hover:bg-red-500/10">
            Turn Off
          </button>
        )}
        <p className="mt-2 text-center text-[11px] text-fg-3">Fades out gently, then pauses</p>
      </Popover>
    </div>
  )
}

/** Big rows: tap to jump there, add a note, or delete. Used wherever bookmarks are listed in a player. */
export function BookmarkRows({ bookmarks, chapters, onJump, onDelete, onNote, compact = false }: { bookmarks: Bookmark[]; chapters: Chapter[]; onJump: (b: Bookmark) => void; onDelete: (b: Bookmark) => void; onNote: (b: Bookmark, note: string) => void; compact?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null)
  const [text, setText] = useState('')
  const side = cx('grid w-11 shrink-0 place-items-center rounded-2xl border border-line bg-surface/80 active:scale-95 short:w-11', !compact && 'sm:w-14')
  return (
    <div className="space-y-2">
      {bookmarks.map((b) => (
        <div key={b.id}>
          <div className="flex items-stretch gap-2">
            <button
              type="button"
              onClick={() => onJump(b)}
              className={cx('flex min-w-0 flex-1 items-center gap-3 rounded-2xl border border-line bg-surface/80 px-3 py-2 text-left active:scale-[0.99] sm:gap-4 sm:px-4 short:min-h-11', compact ? 'min-h-11' : 'min-h-14')}
            >
              <BookmarkIcon className="hidden h-5 w-5 shrink-0 text-brand sm:block" />
              <span className="min-w-0 flex-1">
                <span className={cx('line-clamp-2 leading-tight', compact ? 'text-sm font-medium' : 'text-base sm:text-xl short:text-base')}>{chapterAt(chapters, b.position)?.title || 'Bookmark'}</span>
                {b.note && editing !== b.id && <span className="mt-0.5 block break-words text-sm text-fg-3">{b.note}</span>}
              </span>
              <span className="shrink-0 tabular-nums text-fg-3">{fmtTime(b.position)}</span>
            </button>
            <button
              type="button"
              aria-label={`${b.note ? 'Edit note' : 'Add note'} at ${fmtTime(b.position)}`}
              aria-expanded={editing === b.id}
              onClick={() => {
                setEditing(editing === b.id ? null : b.id)
                setText(b.note)
              }}
              className={cx(side, b.note || editing === b.id ? 'text-brand' : 'text-fg-2')}
            >
              <StickyNote className="h-5 w-5" />
            </button>
            <button type="button" aria-label={`Delete bookmark at ${fmtTime(b.position)}`} onClick={() => onDelete(b)} className={cx(side, 'text-fg-2')}>
              <Trash2 className="h-5 w-5" />
            </button>
          </div>
          <AnimatePresence initial={false}>
            {editing === b.id && (
              <motion.form
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.18 }}
                className="overflow-hidden"
                onSubmit={(e) => {
                  e.preventDefault()
                  onNote(b, text.trim())
                  setEditing(null)
                }}
              >
                <div className="flex items-stretch gap-2 pt-2">
                  <input
                    autoFocus
                    value={text}
                    maxLength={500}
                    onChange={(e) => setText(e.target.value)}
                    aria-label="Note"
                    placeholder="Add a note"
                    className="min-h-12 min-w-0 flex-1 rounded-2xl border border-line bg-canvas px-4 text-lg outline-none focus:border-brand short:min-h-10 short:text-base"
                  />
                  <button type="submit" aria-label="Save note" className="grid w-14 shrink-0 place-items-center rounded-2xl bg-brand text-black active:scale-95 short:w-11">
                    <Check className="h-6 w-6" />
                  </button>
                </div>
              </motion.form>
            )}
          </AnimatePresence>
        </div>
      ))}
    </div>
  )
}

/** One book's bookmarks, playing or not: the playing book's live in the player's store, any other's only here. */
export function useBookBookmarks(detail: BookDetail) {
  const playing = usePlayer((s) => s.book?.book.id === detail.book.id)
  const live = useBook((s) => s.bookmarks)
  const [own, setOwn] = useState(detail.bookmarks)
  useEffect(() => setOwn(detail.bookmarks), [detail])
  return {
    list: playing ? live : own,
    playing,
    jump: (b: Bookmark) => (playing ? useBook.getState().jumpToBookmark(b) : useBook.getState().openAt(detail, b.position)),
    remove: (b: Bookmark) => {
      if (playing) return useBook.getState().removeBookmark(b.id)
      sendBookmarkDelete(b.id)
      setOwn((list) => list.filter((x) => x.id !== b.id))
    },
    note: (b: Bookmark, note: string) => {
      if (playing) return useBook.getState().editBookmark(b.id, note)
      sendBookmarkNote(b.id, note)
      setOwn((list) => list.map((x) => (x.id === b.id ? { ...x, note } : x)))
    },
  }
}

/** The playing book's bookmarks: add with +, tap a row to jump there, or delete. */
export function BookmarksPopup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const bookmarks = useBook((s) => s.bookmarks)
  const add = useBook((s) => s.addBookmark)
  const remove = useBook((s) => s.removeBookmark)
  const edit = useBook((s) => s.editBookmark)
  const jump = useBook((s) => s.jumpToBookmark)
  const chapters = usePlayer((s) => s.book?.chapters ?? [])
  return (
    <Modal open={open} onClose={onClose} className="max-w-xl p-4 sm:p-6">
      <div className="mb-4 mr-12 flex items-center gap-3">
        <h2 className="font-display min-w-0 flex-1 truncate text-3xl">Bookmarks</h2>
        <button
          type="button"
          aria-label="Add Bookmark"
          onClick={() => void add().then((b) => b && toast(`Bookmarked at ${fmtTime(b.position)}`, 'success'))}
          className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-brand text-black active:scale-95"
        >
          <Plus className="h-7 w-7" />
        </button>
      </div>
      {bookmarks.length ? (
        <div className="max-h-[60vh] overflow-y-auto">
          <BookmarkRows
            bookmarks={bookmarks}
            chapters={chapters}
            onJump={(b) => {
              jump(b)
              onClose()
            }}
            onDelete={(b) => remove(b.id)}
            onNote={(b, note) => edit(b.id, note)}
          />
        </div>
      ) : (
        <p className="py-6 text-center text-lg text-fg-2">No bookmarks yet. Tap + to save your spot.</p>
      )}
    </Modal>
  )
}

/** A count in the corner of a Bookmark button. Sits inside a `relative` button. */
export function BookmarkBadge() {
  const count = useBook((s) => s.bookmarks.length)
  if (!count) return null
  return <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1 text-xs font-bold tabular-nums text-black">{count}</span>
}

export function BookmarkButton({ big = false, icon = false }: { big?: boolean; icon?: boolean }) {
  const [open, setOpen] = useState(false)
  const count = useBook((s) => s.bookmarks.length)
  return (
    <div data-popover>
      <button
        type="button"
        aria-label={`Bookmarks (${count})`}
        onClick={() => setOpen(true)}
        className={cx(PILL, 'relative border-line text-fg-2 hover:text-fg', big ? 'text-2xl' : 'text-base')}
      >
        <BookmarkIcon className={big ? 'h-6 w-6' : 'h-4 w-4'} /> {!icon && 'Bookmark'}
        <BookmarkBadge />
      </button>
      <BookmarksPopup open={open} onClose={() => setOpen(false)} />
    </div>
  )
}

/** Assign each Plex "artist" library: Music, Audiobooks, or Off. */
export function LibraryPicker({ me, open, onClose, onSaved }: { me: Me; open: boolean; onClose: () => void; onSaved: () => void }) {
  type Role = 'music' | 'books' | 'off'
  const [roles, setRoles] = useState<Record<string, Role>>({})
  const [busy, setBusy] = useState(false)
  const [counts, setCounts] = useState<Record<string, number>>({})
  useEffect(() => {
    if (open) void Api.libraryCounts().then(setCounts).catch(() => {})
  }, [open])
  useEffect(() => {
    setRoles(Object.fromEntries(me.sections.map((s) => [s.id, s.id === me.sectionId ? 'music' : s.id === me.bookSectionId ? 'books' : 'off'])))
  }, [me])
  const setRole = (id: string, r: Role) =>
    setRoles((cur) => {
      const next = { ...cur }
      // Only one library per role
      if (r !== 'off') for (const k of Object.keys(next)) if (next[k] === r) next[k] = 'off'
      next[id] = r
      return next
    })
  const music = Object.keys(roles).find((k) => roles[k] === 'music') ?? null
  const books = Object.keys(roles).find((k) => roles[k] === 'books') ?? null
  return (
    <Modal open={open} onClose={onClose}>
      <div className="space-y-5">
        <div>
          <h2 className="font-display text-3xl">Your Libraries</h2>
          <p className="mt-1 text-sm text-fg-2">Plex shows music and audiobook libraries the same way — tell LlamaAmp which is which.</p>
        </div>
        <div className="space-y-3">
          {me.sections.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-canvas p-3">
              <div className="min-w-0">
                <div className="font-semibold">{s.title}</div>
                {!!counts[s.id] && (
                  <div className="text-xs text-fg-3">
                    {counts[s.id].toLocaleString()} {roles[s.id] === 'books' ? 'books' : roles[s.id] === 'music' ? 'albums' : 'albums / books'}
                  </div>
                )}
              </div>
              <Segmented<Role>
                value={roles[s.id] ?? 'off'}
                onChange={(r) => setRole(s.id, r)}
                options={[
                  { value: 'music', label: 'Music' },
                  { value: 'books', label: 'Audiobooks' },
                  { value: 'off', label: 'Off' },
                ]}
              />
            </div>
          ))}
        </div>
        <button
          type="button"
          disabled={busy || (!music && !books)}
          onClick={async () => {
            setBusy(true)
            try {
              await Api.setLibraries(music, books)
              onSaved()
            } catch (e) {
              toast((e as Error).message, 'error')
            } finally {
              setBusy(false)
            }
          }}
          className="touch-lg font-display w-full rounded-2xl bg-brand py-3.5 text-2xl text-black disabled:opacity-40"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Modal>
  )
}
