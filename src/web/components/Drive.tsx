// Tesla browser while driving: one glance, one tap. Huge art and controls,
import { dismissDrive, useDriving } from '../lib/driving'
import { isTesla } from '../lib/format'
import { Wordmark } from './Wordmark'
// no small text or dense lists; browsing happens in big-tile sheets.
import { Bookmark as BookmarkIcon, BookOpen, ChevronLeft, Library, ListMusic, Monitor, Radio, Sparkles, Shuffle, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Api } from '../lib/api'
import { type MixKind, playMix } from '../lib/mixes'
import { isPhone, useAsync, useIdleClose, useShort } from '../lib/hooks'
import { usePlayer } from '../store/player'
import { canRunRoom, useRoom } from '../store/room'
import { useSettings } from '../store/settings'
import { toast } from '../store/toast'
import { BookControls, BookCover, BookmarkBadge, BookmarkRows, BookmarksPopup, bookPct, BookScrubber, booksInProgress, SleepButton, SpeedButton, useBookBookmarks, VoiceBoostButton } from './Books'
import { fmtTime } from '../lib/format'
import type { Book, BookDetail, RoomState, Track } from '@/shared/types'
import { useBook, useCurrentChapter } from '../store/book'
import { useMe } from './AuthGate'
import { FloatingVersions, StackBadge, StackPeek, versionName } from './BookStack'
import { type ShelfEntry, stackEntries } from '../lib/stacks'
import { AmbientSplit } from './Ambient'
import { DjOverlay, LLAMA_WIDTH, useDriveLlama } from './DjOverlay'
import { PlayerLayout } from './PlayerLayout'
import { QueuePanel, useUpNext } from './QueuePanel'
import { DjPill, RoomPill } from './Room'
import { MuteButton, RoomPanel } from './RoomPlayer'
import { LikeStar } from './LikeStar'
import { SkipVoteButton } from './QueuePanel'
import { Visualizer } from './Visualizer'
import { RoomBody, RoomNowControls, useLivePosition } from '../pages/Rooms'
import { useListen } from '../store/listen'
import { Link } from 'react-router-dom'
import { Controls, Scrubber, TrackLines } from './Transport'
import { Cover, cx, JukeboxIcon, Marquee, Segmented, Spinner } from './ui'
import { JustAsk } from './JustAsk'

function BigButton({ icon, label, onClick, active, className, ariaLabel }: { icon: ReactNode; label: ReactNode; onClick: () => void; active?: boolean; className?: string; ariaLabel?: string }) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className={cx(
        'font-display flex h-[52px] min-w-0 flex-1 items-center justify-center gap-2 rounded-2xl border text-lg transition-[transform,background] active:scale-[0.97] short:h-10 short:gap-1.5 short:rounded-xl short:text-base [&_svg]:h-5 [&_svg]:w-5 [&_svg]:shrink-0',
        active ? 'border-amb/60 bg-amb/15 text-fg' : 'border-line bg-surface/80 text-fg-2',
        className,
      )}
    >
      {icon}
      {label}
    </button>
  )
}

/** Bottom row: the same gaps on every Drive screen */
const BOTTOM_ROW = 'relative flex gap-4 short:gap-2'
const LABEL_BUTTON = 'flex-none px-5 short:px-3'

/** Both Drive llamas sit in the bottom-right corner at this size, and the bottom row stops short of them */
const LLAMA_SPOT = cx('bottom-6 right-6 z-0 short:bottom-3 short:right-4', LLAMA_WIDTH)
const LLAMA_ROOM = 'pr-[calc(min(23vw,265px)*var(--llama-size,1)+0.5rem)] short:pr-[calc(min(17vw,160px)*var(--llama-size,1)+0.25rem)]'
/** The transport is a little smaller here, leaving the height to the equalizer */
const TRANSPORT = '[zoom:0.82]'

/** The bottom row's "Next" tile. When the next song changes, the old one slides up and out like a departure
 *  board, a light sweeps across, and the new one rises in, its cover landing just after the words. Transform and
 *  opacity only, so the car composites it on the GPU. */
function NextTile({ track, by, room, empty, emptyIcon, onClick }: { track: Track | null; by?: string | null; room?: string; empty: string; emptyIcon?: ReactNode; onClick: () => void }) {
  const key = track ? `${track.id}:${by ?? ''}` : 'none'
  const spring = { type: 'spring', stiffness: 320, damping: 28 } as const
  return (
    <BigButton
      icon={null}
      label={
        <span className="relative flex min-w-0 flex-1 self-stretch overflow-hidden">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={key}
              className={cx('flex min-w-0 flex-1 items-center gap-3 short:gap-2', !track && 'justify-center gap-2')}
              initial={{ y: '110%', opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: '-110%', opacity: 0, transition: { duration: 0.28, ease: 'easeIn' } }}
              transition={spring}
            >
              {track ? (
                <>
                  <motion.span
                    className="relative shrink-0"
                    initial={{ scale: 0.4, rotate: -14 }}
                    animate={{ scale: 1, rotate: 0 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 16, delay: 0.08 }}
                  >
                    <Cover thumb={track.thumb} size={96} room={room} className="h-9 w-9 rounded-lg shadow-md short:h-7 short:w-7" />
                    {by && (
                      // Jukebox request: a small badge on the cover
                      <span className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-brand text-black shadow ring-2 ring-surface [&_svg]:!h-3 [&_svg]:!w-3">
                        <JukeboxIcon />
                      </span>
                    )}
                  </motion.span>
                  {/* Cover + "Next" title + artist, so you know what's coming at a glance */}
                  <span className="flex min-w-0 flex-1 flex-col items-start text-left leading-tight">
                    <span className="w-full text-base leading-5 short:text-sm short:leading-4">
                      <Marquee key={track.id}>
                        <span className="text-fg-3">Next · </span>
                        {track.title}
                      </Marquee>
                    </span>
                    <span className="w-full font-sans text-xs font-medium normal-case leading-4 tracking-normal text-fg-2 short:text-[11px] short:leading-3">
                      <Marquee key={track.id}>
                        {by && <span className="font-semibold text-brand">{by} · </span>}
                        {track.artist}
                      </Marquee>
                    </span>
                  </span>
                </>
              ) : (
                <>
                  {emptyIcon ?? <ListMusic className="h-7 w-7" />}
                  {empty}
                </>
              )}
            </motion.span>
          </AnimatePresence>
          {/* The sweep: a soft band of light crosses the tile once per change */}
          <AnimatePresence initial={false}>
            <motion.span
              key={key}
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-amb/25 to-transparent"
              initial={{ x: '-100%' }}
              animate={{ x: '300%' }}
              exit={{ opacity: 0, transition: { duration: 0 } }}
              transition={{ duration: 0.7, ease: 'easeInOut', delay: 0.05 }}
            />
          </AnimatePresence>
        </span>
      }
      onClick={onClick}
      className={track ? 'justify-start overflow-hidden px-3 short:px-2' : 'overflow-hidden'}
    />
  )
}

const sheetMotion = {
  hidden: { y: '100%' },
  shown: { y: 0, opacity: 1 },
  gone: (faded: boolean) => (faded ? { opacity: 0, transition: { duration: 0.6 } } : { y: '100%' }),
}

function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  // Left alone, it fades away (Drive is a player: useIdleClose); closed with X it slides down
  const [faded, setFaded] = useState(false)
  useEffect(() => {
    if (open) setFaded(false)
  }, [open])
  useIdleClose(open, () => {
    setFaded(true)
    onClose()
  })
  return (
    <AnimatePresence custom={faded}>
      {open && (
        <motion.div
          className="safe-x absolute inset-0 z-30 flex flex-col bg-canvas/95 py-6 backdrop-blur-xl [--pad-x:1.5rem] short:py-3 short:[--pad-x:0.75rem]"
          custom={faded}
          variants={sheetMotion}
          initial="hidden"
          animate="shown"
          exit="gone"
          transition={{ type: 'spring', stiffness: 300, damping: 34 }}
        >
          <div className="mb-4 flex items-center justify-between short:mb-2">
            <h2 className="font-display text-4xl short:text-2xl">{title}</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-16 w-16 place-items-center rounded-full bg-elevated short:h-11 short:w-11">
              <X className="h-8 w-8 short:h-6 short:w-6" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function QuickPicks({ done }: { done: () => void }) {
  const { data, loading } = useAsync(() => Api.playlists(), [])
  const playList = usePlayer((s) => s.playList)
  const [busy, setBusy] = useState<string | null>(null)
  const mix = async (kind: MixKind) => {
    setBusy(kind)
    if (await playMix(kind, { playlists: data })) done()
    setBusy(null)
  }
  const play = async (id: string, title: string) => {
    setBusy(id)
    try {
      const p = await Api.playlist(id)
      playList(p.tracks, 0, title, { playlistId: id })
      done()
    } finally {
      setBusy(null)
    }
  }
  const tile = 'font-display relative flex h-36 items-end overflow-hidden rounded-3xl border border-line p-5 text-left text-3xl active:scale-[0.98] short:h-24 short:rounded-2xl short:p-3 short:text-xl'
  return (
    <div className="space-y-6 pb-4 short:space-y-3">
      {/* Say it out loud — no typing while driving — or tap a station */}
      <JustAsk car onPlayed={done} />
      <section>
        <h3 className="font-display mb-2 text-2xl text-fg-2 short:text-lg">Quick Picks</h3>
        <div className="grid grid-cols-3 gap-4 short:gap-2">
          {(
            [
              ['daily', 'Daily Mix', Shuffle],
              ['sonic', 'Sonic Flow', Sparkles],
              ['dj', 'DJ Llama', Radio],
            ] as const
          ).map(([k, label, Icon]) => (
            <button key={k} type="button" onClick={() => mix(k)} className={cx(tile, 'bg-gradient-to-br from-brand-muted to-surface')}>
              <Icon className="absolute right-5 top-5 h-9 w-9 text-brand" />
              {busy === k ? <Spinner /> : label}
            </button>
          ))}
          {loading && <Spinner />}
          {data?.map((p) => (
            <button key={p.id} type="button" onClick={() => play(p.id, p.title)} className={cx(tile, 'bg-surface')}>
              <Cover thumb={p.thumb} size={300} className="absolute inset-0 opacity-35" />
              {/* line-height 1 would let line-clamp's overflow cut emoji (the ❤️ in "❤️ Tracks") */}
              <span className="relative line-clamp-2 leading-[1.2]">{busy === p.id ? <Spinner /> : p.title}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

const BOOK_GRID = 'grid grid-cols-3 gap-4 sm:grid-cols-4 short:gap-3 lg:grid-cols-5'

/** A book as a big tile: cover, title and author, with room for a badge on the cover and a line under it. */
function BookTile({ b, busy, playing, onPick, className, badge, children }: { b: Book; busy: boolean; playing: boolean; onPick: () => void; className?: string; badge?: ReactNode; children?: ReactNode }) {
  return (
    <button type="button" onClick={onPick} className={cx('min-w-0 self-start text-left active:scale-[0.98]', className)}>
      <span className="relative block">
        <BookCover book={b} w={400} spine={false} className="aspect-square w-full rounded-xl" />
        {busy && <span className="absolute inset-0 grid place-items-center rounded-xl bg-black/60"><Spinner /></span>}
        {playing && <span className="font-display absolute left-2 top-2 rounded-full bg-brand px-2.5 py-0.5 text-sm text-black">Playing</span>}
        {badge}
      </span>
      {children}
      <span className="font-display mt-1.5 line-clamp-2 text-lg leading-tight text-fg short:text-sm">{b.title}</span>
      <span className="block truncate text-sm text-fg-3 short:text-xs">{b.author}</span>
    </button>
  )
}

/** Versions of one book as one big tile: tap it and they float out; pick one to play it. */
function StackTile({ entry, busy, playingId, onPick }: { entry: ShelfEntry; busy: string | null; playingId?: string; onPick: (id: string) => void }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const b = entry.front
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cx('min-w-0 self-start text-left transition-opacity active:scale-[0.98]', open && 'opacity-0')}
        aria-haspopup="dialog"
        aria-label={`${b.title}, ${entry.books.length} Versions`}
      >
        <span ref={ref} className="relative block aspect-square">
          <StackPeek entry={entry} w={400} className="rounded-xl" />
          <BookCover book={b} w={400} spine={false} className="relative aspect-square w-full rounded-xl" />
          {entry.books.some((x) => x.id === busy) && <span className="absolute inset-0 grid place-items-center rounded-xl bg-black/60"><Spinner /></span>}
          {entry.books.some((x) => x.id === playingId) && <span className="font-display absolute left-2 top-2 rounded-full bg-brand px-2.5 py-0.5 text-sm text-black">Playing</span>}
          <StackBadge n={entry.books.length} className="bottom-2 right-2 text-sm" />
        </span>
        <span className="font-display mt-1.5 line-clamp-2 text-lg leading-tight text-fg short:text-sm">{b.title}</span>
        <span className="block truncate text-sm text-fg-3 short:text-xs">{entry.books.length} Versions</span>
      </button>
      {open && <FloatingVersions entry={entry} anchor={ref} maxSize={230} onClose={() => setOpen(false)} onChoose={(x) => onPick(x.id)} />}
    </>
  )
}

/** Every audiobook as a big tile: what you're in the middle of first, finished ones last. */
function BookPicks({ done }: { done: () => void }) {
  const { data, loading } = useAsync(() => Api.books('titleSort'), [])
  const playingId = usePlayer((s) => s.book?.book.id)
  const [busy, setBusy] = useState<string | null>(null)
  const items = data?.items ?? []
  const started = booksInProgress(items)
  const rest = [...items.filter((b) => !b.progress || (!b.progress.finished && !b.progress.position)), ...items.filter((b) => b.progress?.finished)]
  const pick = async (id: string) => {
    if (id === playingId) return done()
    setBusy(id)
    try {
      useBook.getState().open(await Api.book(id))
      done()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }
  const tile = (b: Book) => {
    const pct = bookPct(b)
    return (
      <BookTile
        key={b.id}
        // A version: say which one where the author goes
        b={b.stack ? { ...b, author: versionName(b) } : b}
        busy={busy === b.id}
        playing={b.id === playingId}
        onPick={() => void pick(b.id)}
        className={b.progress?.finished ? 'opacity-60' : undefined}
        badge={b.progress?.finished && <span className="font-display absolute left-2 top-2 rounded-full bg-elevated px-2.5 py-0.5 text-sm text-fg-2">Finished</span>}
      >
        {pct > 0 && !b.progress?.finished && (
          <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-line">
            <span className="block h-full bg-brand" style={{ width: `${pct * 100}%` }} />
          </span>
        )}
      </BookTile>
    )
  }
  if (loading) return <Spinner className="mx-auto mt-8" />
  if (!items.length) return <p className="mt-8 text-center text-xl text-fg-2">No audiobooks in this library yet.</p>
  return (
    <div className="space-y-6 pb-4 short:space-y-3">
      {!!started.length && (
        <section>
          <h3 className="font-display mb-2 text-2xl text-fg-2 short:text-lg">Keep Listening</h3>
          <div className={BOOK_GRID}>{started.map(tile)}</div>
        </section>
      )}
      {!!rest.length && (
        <section>
          {!!started.length && <h3 className="font-display mb-2 text-2xl text-fg-2 short:text-lg">All Books</h3>}
          <div className={BOOK_GRID}>
            {stackEntries(rest).map((e) =>
              e.books.length > 1 ? <StackTile key={e.key} entry={e} busy={busy} playingId={playingId} onPick={(id) => void pick(id)} /> : tile(e.front),
            )}
          </div>
        </section>
      )}
    </div>
  )
}

/** The book that's playing: big rows, one tap to jump. Chapters aren't reachable anywhere else in Drive. */
function ChapterPicks({ done }: { done: () => void }) {
  const book = usePlayer((s) => s.book)
  const chapter = useCurrentChapter()
  const seekBook = usePlayer((s) => s.seekBook)
  // Opens on the chapter you're in, not at the top of a long book
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'center' })
  }, [])
  return (
    <div className="space-y-2 pb-4">
      {book?.chapters.map((c) => (
        <button
          key={c.index}
          ref={c.index === chapter?.index ? current : undefined}
          type="button"
          onClick={() => {
            seekBook(c.bookStart)
            done()
          }}
          className={cx('flex min-h-14 w-full items-center gap-4 rounded-2xl border px-4 py-2 text-left active:scale-[0.99] short:min-h-11', c.index === chapter?.index ? 'border-amb/60 bg-amb/15' : 'border-line bg-surface/80')}
        >
          <span className="w-8 shrink-0 text-right tabular-nums text-fg-3">{c.index + 1}</span>
          <span className="min-w-0 flex-1 truncate text-xl short:text-base">{c.title}</span>
          <span className="shrink-0 tabular-nums text-fg-3">{fmtTime(c.duration)}</span>
        </button>
      ))}
    </div>
  )
}

/** One book's bookmarks, reached from the covers below. */
function OneBookBookmarks({ detail, leave, done, onDeleted }: { detail: BookDetail; leave: () => void; done: () => void; onDeleted: (bookId: string) => void }) {
  const { list, playing, jump, remove, note } = useBookBookmarks(detail)
  return (
    <div className="pb-4">
      <button type="button" onClick={leave} className="font-display mb-3 flex items-center gap-2 text-xl text-fg-2 short:mb-1 short:text-base">
        <ChevronLeft className="h-6 w-6" /> All Bookmarks
      </button>
      <h3 className="font-display mb-3 truncate text-3xl short:mb-1 short:text-xl">{detail.book.title}</h3>
      <BookmarkRows
        bookmarks={list}
        chapters={detail.chapters}
        onJump={(b) => {
          jump(b)
          done()
        }}
        onDelete={(b) => {
          remove(b)
          if (!playing) onDeleted(detail.book.id)
          if (list.length === 1) leave()
        }}
        onNote={note}
      />
    </div>
  )
}

/** Every book with bookmarks, as covers with a count; tap one for its bookmarks. The playing book comes first. */
function BookmarkPicks({ done }: { done: () => void }) {
  const { data: counts, loading: l1 } = useAsync(() => Api.bookmarkCounts(), [])
  const { data: books, loading: l2 } = useAsync(() => Api.books('titleSort'), [])
  const playingId = usePlayer((s) => s.book?.book.id)
  const [open, setOpen] = useState<BookDetail | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [deleted, setDeleted] = useState<Record<string, number>>({})
  const live = useBook((s) => s.bookmarks)
  const count = (id: string) => (id === playingId ? live.length : (counts?.[id] ?? 0) - (deleted[id] ?? 0))
  if (open) return <OneBookBookmarks detail={open} leave={() => setOpen(null)} done={done} onDeleted={(id) => setDeleted((d) => ({ ...d, [id]: (d[id] ?? 0) + 1 }))} />
  if (l1 || l2) return <Spinner className="mx-auto mt-8" />
  const items = (books?.items ?? []).filter((b) => count(b.id) > 0).sort((a, b) => Number(b.id === playingId) - Number(a.id === playingId))
  if (!items.length) return <p className="mt-8 text-center text-xl text-fg-2">No bookmarks yet. Tap Bookmark, then +, to save your spot.</p>
  const pick = async (id: string) => {
    setBusy(id)
    try {
      setOpen(await Api.book(id))
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className={cx(BOOK_GRID, 'pb-4')}>
      {items.map((b) => (
        <BookTile
          key={b.id}
          b={b}
          busy={busy === b.id}
          playing={b.id === playingId}
          onPick={() => void pick(b.id)}
          badge={
            <span aria-label={`Bookmarks: ${count(b.id)}`} className="font-display absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/80 px-2.5 py-1 text-base tabular-nums text-white">
              <BookmarkIcon className="h-4 w-4" /> {count(b.id)}
            </span>
          }
        />
      ))}
    </div>
  )
}

/** Drive's Library button on the audiobook screens. */
function BookSheetBody({ done }: { done: () => void }) {
  const hasBook = usePlayer((s) => !!s.book)
  const [tab, setTab] = useState<'books' | 'chapters' | 'bookmarks'>('books')
  return (
    <>
      <Segmented<'books' | 'chapters' | 'bookmarks'>
        value={tab}
        onChange={setTab}
        className="mb-4 short:mb-2"
        options={[
          { value: 'books', label: 'All Books' },
          ...(hasBook ? [{ value: 'chapters' as const, label: 'Chapters' }] : []),
          { value: 'bookmarks', label: 'Bookmarks' },
        ]}
      />
      {hasBook && tab === 'chapters' ? <ChapterPicks done={done} /> : tab === 'bookmarks' ? <BookmarkPicks done={done} /> : <BookPicks done={done} />}
    </>
  )
}

function BookDrive({ onMusic, sheetOpen }: { onMusic: () => void; sheetOpen: boolean }) {
  const short = useShort()
  const book = usePlayer((s) => s.book)
  const llama = useDriveLlama()
  const bookmarkCount = useBook((s) => s.bookmarks.length)
  const [bookmarks, setBookmarks] = useState(false)
  if (!book) return null
  return (
    <>
      <PlayerLayout
        title={<Marquee key={book.book.id}>{book.book.title}</Marquee>}
        cover={<BookCover book={book.book} w={800} className="aspect-square w-full rounded-xl" glow />}
      >
        <div className="truncate text-2xl font-medium text-fg short:text-base">{book.book.author}</div>
        <BookScrubber big={!short} />
        <div className={TRANSPORT}>
          <BookControls size="lg" />
        </div>
      </PlayerLayout>
      {/* With the llama on, the row stops short of the bottom-right corner, where he sits */}
      <div
        className={cx(
          BOTTOM_ROW,
          // Speed and Sleep are pills everywhere else: here they take the shape of the buttons beside them
          'items-center [&>[data-popover]]:min-w-0 [&>[data-popover]]:flex-1 [&>[data-popover]>button]:w-full [&>[data-popover]>button]:justify-center [&>[data-popover]>button]:rounded-2xl [&>[data-popover]>button]:bg-surface/80 [&>[data-popover]>button]:font-display [&>[data-popover]>button]:text-lg short:[&>[data-popover]>button]:rounded-xl short:[&>[data-popover]>button]:text-base [&_svg]:h-5 [&_svg]:w-5 [&>[data-popover]>button]:h-[52px] [&>[data-popover]>button]:min-h-0 short:[&>[data-popover]>button]:h-10',
          llama && LLAMA_ROOM,
        )}
      >
        <BigButton icon={<BookOpen className="h-7 w-7" />} label="Library" onClick={onMusic} className="flex-[1.5]" />
        <SpeedButton icon />
        <SleepButton icon />
        <BigButton
          icon={<BookmarkIcon className="h-7 w-7" />}
          label={<>Bookmark<BookmarkBadge /></>}
          ariaLabel={`Bookmarks (${bookmarkCount})`}
          onClick={() => setBookmarks(true)}
          className="relative flex-[1.8]"
        />
        <BookmarksPopup open={bookmarks} onClose={() => setBookmarks(false)} />
      </div>
      {!sheetOpen && <DjOverlay kind="reading" className={LLAMA_SPOT} />}
    </>
  )
}

/** Leave Drive. Phones on Auto: Drive follows the orientation (sideways = Drive, turn it upright to leave), so no
 *  exit. The car can always leave: while driving you get the browsing screens with just the compact player bar (no
 *  full player until you park); tapping the bar brings Drive back. */
function ExitDriveButton() {
  const { layout, set } = useSettings()
  if (layout !== 'drive' && !isTesla()) return null
  return (
    <button
      type="button"
      onClick={() => {
        if (isTesla()) {
          // "Full" (Auto would land straight back in Drive in the car's split-screen window)
          set({ layout: 'desktop' })
          dismissDrive()
        } else set({ layout: isPhone() && innerWidth > innerHeight ? 'desktop' : 'auto' })
      }}
      className="touch-lg font-display flex items-center gap-2 rounded-full border border-fg/30 bg-surface/90 px-4 py-2 text-base text-fg active:scale-95"
    >
      <Monitor className="h-5 w-5" /> Exit Drive
    </button>
  )
}

/** Drive for a guest in someone's room: the room's song, big, with your skip vote (a co-host gets the host's
 *  controls), and the room's queue in a sheet. Nothing here runs your own music. */
export function GuestDriveView({ room }: { room: RoomState }) {
  const [sheet, setSheet] = useState(false)
  const mod = useRoom(canRunRoom)
  const nameGuest = useRoom((s) => !!s.guest)
  const listening = useListen((s) => s.on)
  const driving = useDriving()
  const llama = useDriveLlama()
  const edgeGlow = useSettings((st) => st.ambientStyle === 'edge')
  const np = room.nowPlaying
  const pos = useLivePosition(room.position, room.updatedAt, room.paused, np?.duration ?? 0)
  const nextReq = room.requests[0]
  const nextUp = nextReq?.track ?? room.upcoming[0] ?? null
  return (
    <div className="safe-x relative z-10 flex h-dvh flex-col gap-5 overflow-hidden py-6 [--pad-x:1.5rem] short:gap-2 short:py-3 short:[--pad-x:1rem]">
      {edgeGlow && (
        <div className="drive-glow">
          <div className="drive-glow-pulse bass-fx" />
        </div>
      )}
      <div className="relative flex items-center gap-4 short:gap-2">
        <Wordmark className="text-3xl short:text-2xl" />
        <div className="ml-auto flex items-stretch gap-3 short:gap-2">
          <AmbientSplit className="!h-auto" />
          <Link to={`/room/${room.code}`} className="touch-lg font-display flex items-center gap-2 rounded-full border border-brand/50 px-4 py-2 text-base text-brand">
            <JukeboxIcon className="h-4 w-4" /> In {room.name}
          </Link>
          <ExitDriveButton />
        </div>
      </div>
      <PlayerLayout
        title={np ? <Marquee key={np.id}>{np.title}</Marquee> : <span className="text-fg-2">Waiting for the First Song</span>}
        cover={
          <button type="button" onClick={() => setSheet(true)} className="block w-full">
            <Cover thumb={np?.thumb} size={800} room={room.code} className="aspect-square w-full rounded-[2rem] short:rounded-2xl" glow fade />
          </button>
        }
      >
        {np && (
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-3 text-2xl font-medium text-fg short:text-base">
              <div className="min-w-0 flex-1">
                <Marquee key={np.id}>
                  {np.artist}
                  {np.album && <span className="font-normal text-fg-3"> · {np.album}</span>}
                </Marquee>
              </div>
              {!nameGuest && <LikeStar trackId={np.id} size="lg" className="short:[&_svg]:h-6 short:[&_svg]:w-6" />}
            </div>
            {np.requestedBy && <div className="truncate pt-1 text-base font-medium text-brand short:text-xs">Requested by {np.requestedBy.username}</div>}
          </div>
        )}
        {np && (
          <div className="flex items-center gap-3 text-sm tabular-nums text-fg-3">
            {fmtTime(pos)}
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
              <div className="h-full bg-amb transition-[width] duration-1000 ease-linear" style={{ width: `${np.duration ? (pos / np.duration) * 100 : 0}%` }} />
            </div>
            {fmtTime(np.duration)}
          </div>
        )}
        <div className="flex items-center justify-center gap-4">
          <MuteButton />
          {np && (mod ? <RoomNowControls st={room} /> : <SkipVoteButton target={`now:${np.id}`} big />)}
        </div>
        {listening && <Visualizer className="h-0 min-h-0 w-full flex-1" bars={40} mirror />}
      </PlayerLayout>
      {!sheet && <DjOverlay className={LLAMA_SPOT} />}
      <div className={cx(BOTTOM_ROW, llama && LLAMA_ROOM)}>
        <NextTile track={nextUp} by={nextReq?.requestedBy.username} room={room.code} empty="Room Queue" emptyIcon={<JukeboxIcon className="h-7 w-7" />} onClick={() => setSheet(true)} />
      </div>
      <Sheet open={sheet} onClose={() => setSheet(false)} title={room.name}>
        {/* No typing while the car is moving */}
        <RoomBody st={room} code={room.code} live hosting={false} mod={mod} nameGuest={nameGuest} compact search={!driving} />
      </Sheet>
    </div>
  )
}

export function DriveView({ openRoom }: { openRoom: () => void }) {
  const { me } = useMe()
  const hasMusic = !!me.sectionId
  const isBook = usePlayer((s) => !!s.book)
  const inRoom = useRoom((s) => !!s.room)
  const hosting = useRoom((s) => s.role === 'host' && !!s.room)
  const cur = usePlayer((s) => s.current)
  const llama = useDriveLlama()
  const { layout, set } = useSettings()
  const [sheet, setSheet] = useState<'picks' | 'queue' | null>(null)
  const { requests, upcoming } = useUpNext(1)
  const nextUp = requests[0]?.track ?? upcoming[0] ?? null
  /** who asked for the next song, when it's a jukebox request (your own Play Next picks don't count) */
  const myName = useRoom((st) => st.me?.username)
  const nextReq = requests[0]
  const edgeGlow = useSettings((st) => st.ambientStyle === 'edge')
  const nextBy = nextReq && (nextReq.requestedBy.guest || (myName && nextReq.requestedBy.username !== myName)) ? nextReq.requestedBy.username : null


  return (
    <div className="safe-x relative z-10 flex h-dvh flex-col gap-5 overflow-hidden py-6 [--pad-x:1.5rem] short:gap-2 short:py-3 short:[--pad-x:1rem]">
      {edgeGlow && (
        <div className="drive-glow">
          <div className="drive-glow-pulse bass-fx" />
        </div>
      )}
      <div className="relative flex items-center gap-4 short:gap-2">
        <Wordmark className="text-3xl short:text-2xl" />
        <div className="ml-auto flex items-stretch gap-3 short:gap-2">
          {isBook ? <VoiceBoostButton pill /> : <DjPill />}
          <AmbientSplit className="!h-auto" />
          {/* Jukebox is music-only (kept on the book screen only while a room is live) */}
          {/* Hosting, the room opens as a slide-out over Drive; otherwise this starts one */}
          {hasMusic && (!isBook || inRoom) && <RoomPill onClick={hosting ? () => setSheet('queue') : openRoom} />}
          {/* Phones on Auto: Drive follows the orientation (sideways = Drive, turn it upright to leave), so no exit.
              The car can always leave: while driving you get the browsing screens with just the compact player bar
              (no full player until you park); tapping the bar brings Drive back. */}
          <ExitDriveButton />
        </div>
      </div>

      {isBook ? (
        <BookDrive onMusic={() => setSheet('picks')} sheetOpen={!!sheet} />
      ) : (
      <>
      <PlayerLayout
        title={cur ? <Marquee key={cur.id}>{cur.title}</Marquee> : <span className="text-fg-2">Tap the Cover to Pick Music</span>}
        cover={
          <button type="button" onClick={() => setSheet('picks')} className="block w-full">
            <Cover thumb={cur?.thumb} size={800} className="aspect-square w-full rounded-[2rem] short:rounded-2xl" glow fade />
          </button>
        }
      >
        <TrackLines />
        <Scrubber big />
        <div className={TRANSPORT}>
          <Controls size="lg" />
        </div>
        {/* Takes whatever height is left, so it scales with the window and can't run into the buttons */}
        <Visualizer className="h-0 min-h-0 w-full flex-1" bars={40} mirror />
      </PlayerLayout>

      {!sheet && <DjOverlay className={LLAMA_SPOT} />}
      <div className={cx(BOTTOM_ROW, llama && LLAMA_ROOM)}>
        {/* Queue/Next stretches; the other three are just wide enough for their label */}
        <BigButton icon={<Library className="h-7 w-7" />} label="Music" onClick={() => setSheet('picks')} className={LABEL_BUTTON} />
        <NextTile track={nextUp} by={nextBy} empty="Queue" onClick={() => setSheet('queue')} />
      </div>
      </>
      )}

      {/* Music mode browses music only; audiobooks have their own Drive screen (and its Library sheet) */}
      <Sheet open={sheet === 'picks'} onClose={() => setSheet(null)} title={isBook || !hasMusic ? 'Audiobooks' : 'Music'}>
        {isBook || !hasMusic ? (
          <BookSheetBody done={() => setSheet(null)} />
        ) : (
          <QuickPicks done={() => setSheet(null)} />
        )}
      </Sheet>
      <Sheet open={sheet === 'queue'} onClose={() => setSheet(null)} title={hosting ? 'Jukebox Room' : 'Queue'}>
        {hosting ? <RoomPanel big /> : <QueuePanel limit={40} big />}
      </Sheet>
    </div>
  )
}
