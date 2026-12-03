import { Check, ChevronDown, Flame, Pencil, Wand2, Headphones, Library as LibraryIcon, ListOrdered, Play, RefreshCw, RotateCcw, Trophy } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { Book, BookDetail } from '@/shared/types'
import { useMe } from '../components/AuthGate'
import { BookControls, BookCover, BookmarkButton, BookmarkRows, BookScrubber, bookPct, booksInProgress, LibraryPicker, SleepButton, SpeedButton, useBookBookmarks, VoiceBoostButton } from '../components/Books'
import { AmbientSplit } from '../components/Ambient'
import { PlayerLayout } from '../components/PlayerLayout'
import { cx, ErrorNote, IconButton, Loading, Marquee, Modal, Segmented, Spinner } from '../components/ui'
import { ReadingLlama } from '../components/ReadingLlama'
import { ShelfStack } from '../components/BookStack'
import { type ShelfEntry, stackEntries } from '../lib/stacks'
import { DownloadButton, OnDeviceShelf } from '../components/Downloads'
import { loadBook, useDownloads } from '../offline/downloads'
import { Api } from '../lib/api'
import { fmtTime, fmtHours } from '../lib/format'
import { useAsync, useLayout, useOpenPlayer, useSessionState } from '../lib/hooks'
import { chapterAt, useBook, useCurrentChapter } from '../store/book'
import { usePlayer } from '../store/player'
import { toast } from '../store/toast'

// ---------- shelf pieces ----------

function ShelfBook({ b }: { b: Book }) {
  const pct = bookPct(b)
  const finished = b.progress?.finished
  return (
    <div className="shelf-item w-[94px] sm:w-[128px]" style={{ boxSizing: 'content-box' }}>
      <Link to={`/books/${b.id}`} className="lift relative mb-0 block" title={`${b.title} — ${b.author}`}>
        <BookCover book={b} w={280} className="w-full" />
        {finished && (
          <span className="absolute right-1.5 top-1.5 z-10 grid h-6 w-6 place-items-center rounded-full bg-brand text-black shadow">
            <Check className="h-4 w-4" />
          </span>
        )}
        {b.series?.sequence && (
          <span className="font-display absolute left-2.5 top-1.5 z-10 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white">#{b.series.sequence}</span>
        )}
        {pct > 0 && !finished && (
          <div className="absolute inset-x-0 bottom-0 z-10 h-1.5 bg-black/50">
            <div className="h-full bg-brand" style={{ width: `${pct * 100}%` }} />
          </div>
        )}
      </Link>
      <div className="plank" />
      <div className="mt-2 min-w-0">
        <div className="truncate text-[13px] font-medium leading-tight">{b.title}</div>
        <div className="truncate text-xs text-fg-3">{b.author}</div>
      </div>
    </div>
  )
}

function Shelf({ entries }: { entries: ShelfEntry[] }) {
  return (
    <div className="shelf-row">
      {entries.map((e) => (e.books.length > 1 ? <ShelfStack key={e.key} entry={e} /> : <ShelfBook key={e.key} b={e.front} />))}
    </div>
  )
}

function ContinueCard({ b }: { b: Book }) {
  const openPlayer = useOpenPlayer()
  const [busy, setBusy] = useState(false)
  const p = b.progress!
  const left = p.duration - p.position
  return (
    <div className="flex w-[300px] shrink-0 snap-start items-center gap-4 rounded-3xl border border-line bg-surface/80 p-3 backdrop-blur-xl">
      <Link to={`/books/${b.id}`} className="w-24 shrink-0">
        <BookCover book={b} w={240} />
      </Link>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="line-clamp-2 font-semibold leading-tight">{b.title}</div>
        <div className="truncate text-xs text-fg-3">{b.author}</div>
        <div className="h-1 overflow-hidden rounded-full bg-line">
          <div className="h-full bg-brand" style={{ width: `${bookPct(b) * 100}%` }} />
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-fg-2">{fmtHours(left / (p.speed ?? 1))} left</span>
          <button
            type="button"
            aria-label={`Resume ${b.title}`}
            onClick={async () => {
              setBusy(true)
              try {
                const d = await loadBook(b.id)
                useBook.getState().open(d)
                openPlayer()
              } finally {
                setBusy(false)
              }
            }}
            className="touch-lg grid h-10 w-10 place-items-center rounded-full bg-brand text-black active:scale-90"
          >
            {busy ? <Spinner className="h-4 w-4 text-black" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
          </button>
        </div>
      </div>
    </div>
  )
}

function ContinueListeningRow({ books }: { books: Book[] }) {
  const inProgress = booksInProgress(books)
  if (!inProgress.length) return null
  return (
    <section>
      <h2 className="font-display mb-3 flex items-center gap-2 text-2xl">
        <Headphones className="h-5 w-5 text-brand" /> Continue Listening
      </h2>
      <div className="no-scrollbar -mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-2">
        {inProgress.slice(0, 10).map((b) => (
          <ContinueCard key={b.id} b={b} />
        ))}
      </div>
    </section>
  )
}

function StatsStrip() {
  const { data } = useAsync(() => Api.bookStats(), [])
  if (!data) return null
  const max = Math.max(1, ...data.days.map((d) => d.ms))
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className="col-span-2 flex items-end gap-4 rounded-2xl border border-line bg-surface/80 p-4">
        <div>
          <div className="text-xs text-fg-3">This Week</div>
          <div className="font-display text-4xl">{fmtHours(data.weekMs)}</div>
        </div>
        <div className="flex h-12 flex-1 items-end gap-1.5">
          {data.days.map((d) => (
            <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
              <div className="w-full rounded-t bg-brand/80" style={{ height: `${Math.max(4, (d.ms / max) * 40)}px`, opacity: d.ms ? 1 : 0.25 }} />
              <span className="text-[9px] text-fg-3">{new Date(`${d.date}T12:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-2xl border border-line bg-surface/80 p-4">
        <div className="flex items-center gap-1.5 text-xs text-fg-3"><Flame className="h-3.5 w-3.5 text-orange-400" /> Streak</div>
        <div className="font-display text-4xl">{data.streak} <span className="text-xl text-fg-3">{data.streak === 1 ? 'day' : 'days'}</span></div>
      </div>
      <Link to="/books/finished" className="rounded-2xl border border-line bg-surface/80 p-4 transition-colors hover:border-brand/50">
        <div className="flex items-center gap-1.5 text-xs text-fg-3"><Trophy className="h-3.5 w-3.5 text-amber-400" /> Finished</div>
        <div className="font-display text-4xl">{data.finished}</div>
      </Link>
    </div>
  )
}

// ---------- Finished shelf ----------

/** Everything you've finished, newest first, a recap line for each year. The date is the last time its progress was
 *  saved as finished. */
export function FinishedBooksPage() {
  const { data, error, loading, reload } = useAsync(() => Api.books('titleSort'), [])
  const done = useMemo(() => (data?.items ?? []).filter((b) => b.progress?.finished).sort((a, b) => b.progress!.updatedAt - a.progress!.updatedAt), [data])
  if (loading) return <Loading />
  if (error) return <ErrorNote message={error} retry={reload} />
  const hoursOf = (list: Book[]) => fmtHours(list.reduce((sum, b) => sum + (b.progress?.duration ?? 0), 0))
  const years = new Map<number, Book[]>()
  for (const b of done) {
    const y = new Date(b.progress!.updatedAt).getFullYear()
    years.set(y, [...(years.get(y) ?? []), b])
  }
  return (
    <div className="space-y-8 pb-8">
      <div>
        <Link to="/books" className="text-sm text-fg-3 hover:text-fg">Audiobooks</Link>
        <h1 className="font-display flex items-center gap-3 text-5xl"><Trophy className="h-9 w-9 text-amber-400" /> Finished</h1>
        {!!done.length && <p className="mt-1 text-fg-2">{done.length} {done.length === 1 ? 'book' : 'books'} · {hoursOf(done)} listened</p>}
      </div>
      {!done.length && <p className="text-fg-2">Nothing finished yet. Books land here when you reach the end or mark them finished.</p>}
      {[...years].map(([year, list]) => (
        <section key={year}>
          <h2 className="font-display mb-3 flex flex-wrap items-baseline gap-x-3 text-3xl">
            {year} <span className="font-sans text-sm font-normal normal-case tracking-normal text-fg-3">{list.length} {list.length === 1 ? 'book' : 'books'} · {hoursOf(list)}</span>
          </h2>
          <div className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6">
            {list.map((b) => (
              <Link key={b.id} to={`/books/${b.id}`} className="min-w-0">
                <BookCover book={b} w={300} className="w-full rounded-lg" />
                <div className="mt-1.5 line-clamp-2 text-sm font-semibold leading-tight">{b.title}</div>
                <div className="truncate text-xs text-fg-3">{new Date(b.progress!.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</div>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

// ---------- Bookshelf ----------

type Filter = 'all' | 'unstarted' | 'progress' | 'finished'
type View = 'shelves' | 'authors' | 'series'

export function BookshelfPage() {
  const { me, refresh } = useMe()
  const [sort, setSort] = useSessionState('shelf:sort', 'titleSort')
  const [filter, setFilter] = useSessionState<Filter>('shelf:filter', 'all')
  const [view, setView] = useSessionState<View>('shelf:view', 'shelves')
  const [q, setQ] = useSessionState('shelf:q', '')
  const [picker, setPicker] = useState(false)
  const { data, error, loading, reload } = useAsync(() => Api.books(sort), [sort, me.bookSectionId], `books:${me.bookSectionId}:${sort}`)
  const hasDownloads = useDownloads((s) => Object.keys(s.items).length > 0)

  const items = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return (data?.items ?? []).filter((b) => {
      if (ql && !`${b.title} ${b.author} ${b.series?.name ?? ''} ${b.narrator ?? ''}`.toLowerCase().includes(ql)) return false
      if (filter === 'unstarted') return !b.progress
      if (filter === 'progress') return b.progress && !b.progress.finished
      if (filter === 'finished') return b.progress?.finished
      return true
    })
  }, [data, filter, q])

  // Versions of one book share a spot on the shelf, as a stack
  const entries = useMemo(() => stackEntries(items), [items])
  const shelfCount = useMemo(() => stackEntries(data?.items ?? []).length, [data])

  const groups = useMemo(() => {
    if (view === 'shelves') return null
    const m = new Map<string, ShelfEntry[]>()
    for (const e of entries) {
      const b = e.front
      const k = view === 'authors' ? b.author || 'Unknown' : b.series?.name
      if (!k) continue
      m.set(k, [...(m.get(k) ?? []), e])
    }
    const out = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    const seq = (e: ShelfEntry) => Number.parseFloat(e.front.series?.sequence ?? '0')
    if (view === 'series') for (const [, list] of out) list.sort((a, b) => seq(a) - seq(b))
    return out
  }, [entries, view])

  if (data && !data.configured) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <ReadingLlama className="mx-auto mb-2 w-[260px]" />
        <h1 className="font-display text-4xl">Audiobooks</h1>
        <p className="mt-2 text-fg-2">Pick which Plex library holds your audiobooks and they'll show up here on the shelf.</p>
        <button type="button" onClick={() => setPicker(true)} className="touch-lg font-display mt-6 rounded-2xl bg-brand px-8 py-3 text-2xl text-black">Choose Library</button>
        <LibraryPicker me={me} open={picker} onClose={() => setPicker(false)} onSaved={() => { setPicker(false); refresh(); reload() }} />
      </div>
    )
  }

  return (
    <div className="space-y-8 pb-6">
      <div className="relative">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-5xl">Audiobooks</h1>
            <span className="text-sm text-fg-3">{shelfCount} books on the shelf</span>
          </div>
          <ReadingLlama className="-mb-7 w-[150px] shrink-0 drop-shadow-2xl sm:-mb-10 sm:w-[230px]" />
        </div>
        <div className="relative">
          <StatsStrip />
        </div>
      </div>
      <OnDeviceShelf books={data?.items} />
      <ContinueListeningRow books={data?.items ?? []} />
      <div className="space-y-2">
        <div className="flex items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter Books…" className="touch-lg min-w-0 flex-1 rounded-full border border-line bg-surface px-4 py-2.5 text-sm outline-none focus:border-brand" />
        <select value={sort} onChange={(e) => setSort(e.target.value)} className="touch-lg rounded-xl border border-line bg-surface px-3 py-2 text-sm">
          <option value="titleSort">Title</option>
          <option value="artist.titleSort,titleSort">Author</option>
          <option value="addedAt:desc">Recently Added</option>
          <option value="year:desc">Newest</option>
        </select>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Segmented<Filter>
          className="w-full sm:w-auto [&>button]:flex-1"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'unstarted', label: 'New' },
            { value: 'progress', label: 'Listening' },
            { value: 'finished', label: 'Finished' },
          ]}
        />
        <Segmented<View>
          className="w-full sm:w-auto [&>button]:flex-1"
          value={view}
          onChange={setView}
          options={[
            { value: 'shelves', label: <LibraryIcon className="h-4 w-4" /> },
            { value: 'authors', label: 'Authors' },
            { value: 'series', label: 'Series' },
          ]}
        />
        </div>
      </div>
      {loading && <Loading />}
      {error && (hasDownloads ? <p className="text-fg-3">Can't reach the server: the full shelf comes back with signal.</p> : <ErrorNote message={error} retry={reload} />)}
      {!groups && <Shelf entries={entries} />}
      {groups?.map(([name, list]) => (
        <section key={name}>
          <h2 className="font-display mb-3 text-2xl">
            {name} <span className="text-base text-fg-3">· {list.length}</span>
          </h2>
          <Shelf entries={list} />
        </section>
      ))}
      {groups && !groups.length && <p className="text-fg-3">{view === 'series' ? 'No series info yet — connect Audiobookshelf for series metadata.' : 'Nothing here.'}</p>}
      {data && !items.length && !loading && <p className="text-fg-3">No books match.</p>}
    </div>
  )
}

// ---------- Book detail ----------

export function BookPage() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const openPlayer = useOpenPlayer()
  const { data, error, loading, reload } = useAsync(() => loadBook(id), [id])
  const [more, setMore] = useState(false)
  const playingThis = usePlayer((s) => s.book?.book.id === id)
  const [refreshing, setRefreshing] = useState(false)
  const [editSeries, setEditSeries] = useState(false)
  if (loading) return <Loading />
  if (error || !data) return <ErrorNote message={error ?? 'Not found'} retry={reload} />
  const { book, chapters, duration } = data
  const p = book.progress
  const pct = p ? (p.finished ? 1 : p.position / (p.duration || duration)) : 0
  const resumeChapter = p ? chapterAt(chapters, p.position) : undefined
  const start = (detail: BookDetail, fromStart = false) => {
    useBook.getState().open(detail, { fromStart })
    openPlayer()
  }
  const jumpTo = (position: number) => {
    if (playingThis) usePlayer.getState().seekBook(position)
    else useBook.getState().openAt(data, position)
    nav('/now')
  }
  return (
    <div className="relative">
      <div className="pointer-events-none absolute -inset-x-10 -top-10 h-80 overflow-hidden opacity-40 blur-3xl">
        <BookCover book={book} w={200} spine={false} className="h-full w-full" />
      </div>
      <div className="relative flex flex-col gap-8 md:flex-row md:items-start">
        <div className="mx-auto w-56 shrink-0 md:mx-0 md:w-72">
          <BookCover book={book} w={600} className="book3d w-full" />
        </div>
        <div className="min-w-0 flex-1 space-y-4">
          {(book.series || data.canEditSeries) && (
            <div className="font-display flex items-center gap-1.5 text-sm text-brand">
              {book.series ? (
                <span>
                  {book.series.name}
                  {book.series.sequence ? ` · Book ${book.series.sequence}` : ' · No Number'}
                </span>
              ) : (
                <span className="text-fg-3">No Series</span>
              )}
              {data.canEditSeries && (
                <button type="button" title="Edit Series" onClick={() => setEditSeries(true)} className="grid h-7 w-7 place-items-center rounded-full text-fg-3 hover:bg-elevated hover:text-fg">
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
          <SeriesEditor open={editSeries} onClose={() => setEditSeries(false)} book={book} onSaved={reload} />
          <h1 className="font-display text-5xl leading-none sm:text-6xl">{book.title}</h1>
          {book.subtitle && <div className="text-lg text-fg-2">{book.subtitle}</div>}
          <div className="space-y-0.5 text-fg-2">
            <div>by <span className="font-medium text-fg">{book.author}</span></div>
            {book.narrator && <div>Narrated by <span className="text-fg">{book.narrator}</span></div>}
            {book.version && book.version !== book.narrator && <div className="text-sm text-fg-3">Version: {book.version}</div>}
            <div className="text-sm text-fg-3">
              {[fmtHours(duration), `${chapters.length} chapters`, book.year, book.publisher].filter(Boolean).join(' · ')}
            </div>
          </div>
          {!!book.genres?.length && (
            <div className="flex flex-wrap gap-1.5">
              {book.genres.slice(0, 6).map((g) => (
                <span key={g} className="rounded-full border border-line px-2.5 py-0.5 text-xs text-fg-2">{g}</span>
              ))}
            </div>
          )}
          {p && (
            <div className="max-w-md space-y-1">
              <div className="h-1.5 overflow-hidden rounded-full bg-line">
                <div className="h-full bg-brand" style={{ width: `${pct * 100}%` }} />
              </div>
              <div className="text-xs text-fg-3">
                {p.finished ? 'Finished' : `${Math.round(pct * 100)}% · ${fmtHours((p.duration || duration) - p.position)} left${resumeChapter ? ` · ${resumeChapter.title}` : ''}`}
              </div>
            </div>
          )}
          <div className="flex gap-2 pt-1 sm:gap-3 [&>button]:min-w-0 [&>button]:whitespace-nowrap max-sm:[&>button]:px-3.5 max-sm:[&>button]:text-base">
            <button type="button" onClick={() => start(data)} className="touch-lg font-display flex items-center gap-2 rounded-full bg-brand px-7 py-3 text-2xl text-black active:scale-95">
              <Play className="h-5 w-5 fill-current" /> {p && !p.finished && p.position > 0 ? 'Resume' : 'Start Listening'}
            </button>
            {p && p.position > 0 && (
              <button type="button" onClick={() => start(data, true)} className="touch-lg font-display flex items-center gap-2 rounded-full border border-line px-5 py-3 text-xl text-fg-2 hover:text-fg">
                <RotateCcw className="h-5 w-5" /> <span className="max-sm:hidden">Start Over</span><span className="sm:hidden">Restart</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                const done = !p?.finished
                // Finished: at the end. Not finished after all: back to the start, a book not begun (the spot it was
                // at went when it was marked finished), so it isn't "under way" with nothing left
                const last = data.tracks[data.tracks.length - 1]
                await Api.saveProgress(
                  id,
                  done
                    ? { trackId: last.id, offset: last.duration, position: duration, duration, finished: true }
                    : { trackId: data.tracks[0].id, offset: 0, position: 0, duration, finished: false },
                )
                toast(done ? 'Marked as Finished' : 'Marked as Not Finished', 'success')
                reload()
              }}
              className="touch-lg flex items-center gap-2 rounded-full border border-line px-5 py-3 text-sm text-fg-2 hover:text-fg"
            >
              <Check className="h-4 w-4" /> <span className="max-sm:hidden">Mark </span>{p?.finished ? 'Unfinished' : 'Finished'}
            </button>
          </div>
          <DownloadButton detail={data} />
          {book.summary && (
            <div className="max-w-2xl">
              <p className={cx('whitespace-pre-line text-sm leading-relaxed text-fg-2', !more && 'line-clamp-4')} dangerouslySetInnerHTML={{ __html: sanitize(book.summary) }} />
              <button type="button" onClick={() => setMore(!more)} className="mt-1 flex items-center gap-1 text-sm text-fg-3 hover:text-fg">
                {more ? 'Less' : 'More'} <ChevronDown className={cx('h-4 w-4 transition-transform', more && 'rotate-180')} />
              </button>
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-fg-3">
            Metadata: {book.metaSource === 'abs-item' ? 'Audiobookshelf' : book.metaSource === 'abs-lookup' ? 'Audiobookshelf Lookup' : 'Plex'}
            <button
              type="button"
              title="Re-Match With Audiobookshelf"
              onClick={async () => {
                setRefreshing(true)
                const r = await Api.refreshBookMeta(id).catch(() => null)
                setRefreshing(false)
                toast(r?.source ? 'Metadata Refreshed' : 'No Better Match Found', r?.source ? 'success' : 'info')
                reload()
              }}
              className="grid h-7 w-7 place-items-center rounded-full hover:bg-elevated"
            >
              <RefreshCw className={cx('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            </button>
          </div>
        </div>
      </div>

      <BookTabs detail={data} onJump={jumpTo} />
    </div>
  )
}

/** Series name + number for one book, saved to Audiobookshelf. Suggests series already on the shelf, this author's first. */
function SeriesEditor({ open, onClose, book, onSaved }: { open: boolean; onClose: () => void; book: Book; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [sequence, setSequence] = useState('')
  const [shelf, setShelf] = useState<Book[]>([])
  const [busy, setBusy] = useState(false)
  const [matching, setMatching] = useState(false)
  const quickMatch = async () => {
    setBusy(true)
    setMatching(true)
    try {
      const r = await Api.quickMatchBook(book.id)
      if (r.series && (r.series.name !== book.series?.name || r.series.sequence !== book.series?.sequence)) {
        toast(`${r.series.name}${r.series.sequence ? ` · Book ${r.series.sequence}` : ''}`, 'success')
        onClose()
        onSaved()
      } else {
        toast(r.series ? 'Audible agrees with what’s here' : 'Audible doesn’t list a series for this book', 'info')
        if (r.series) {
          setName(r.series.name)
          setSequence(r.series.sequence ?? '')
        }
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Couldn’t match', 'error')
    } finally {
      setBusy(false)
      setMatching(false)
    }
  }
  useEffect(() => {
    if (!open) return
    setName(book.series?.name ?? '')
    setSequence(book.series?.sequence ?? '')
    Api.books('titleSort').then((r) => setShelf(r.items)).catch(() => {})
  }, [open, book])
  const suggestions = useMemo(() => {
    const mine = new Set<string>()
    const all = new Set<string>()
    for (const b of shelf) if (b.series?.name) (b.author === book.author ? mine : all).add(b.series.name)
    return [...mine, ...[...all].filter((n) => !mine.has(n)).sort()]
  }, [shelf, book.author])
  // The books already in the chosen series, so a missing number is easy to see
  const siblings = useMemo(
    () =>
      shelf
        .filter((b) => b.id !== book.id && name.trim() && b.series?.name.toLowerCase() === name.trim().toLowerCase())
        .sort((a, b) => Number.parseFloat(a.series?.sequence ?? '999') - Number.parseFloat(b.series?.sequence ?? '999')),
    [shelf, name, book.id],
  )
  const save = async (clear = false) => {
    setBusy(true)
    try {
      await Api.setBookSeries(book.id, clear ? '' : name.trim(), clear ? '' : sequence.trim())
      toast(clear ? 'Removed from the series' : 'Series saved', 'success')
      onClose()
      onSaved()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Couldn’t save', 'error')
    } finally {
      setBusy(false)
    }
  }
  const field = 'w-full rounded-xl border border-line bg-elevated px-3 py-2.5 text-base text-fg outline-none focus:border-brand'
  return (
    <Modal open={open} onClose={onClose}>
      <h2 className="font-display mb-1 text-2xl">Series</h2>
      <p className="mb-4 text-sm text-fg-3">Saved to Audiobookshelf, so its apps show the same.</p>
      <button
        type="button"
        disabled={busy}
        onClick={quickMatch}
        className="mb-1 flex w-full items-center justify-center gap-2 rounded-full border border-brand/60 px-5 py-2.5 text-sm text-brand hover:bg-brand/10 disabled:opacity-50"
      >
        {matching ? <Spinner className="h-4 w-4" /> : <Wand2 className="h-4 w-4" />} Quick Match From Audible
      </button>
      <p className="mb-4 text-center text-xs text-fg-3">Fills in missing details only. Wrong or missing? Set it below.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) void save()
        }}
        className="space-y-3"
      >
        <label className="block text-sm text-fg-2">
          Series Name
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} list="series-names" autoComplete="off" />
          <datalist id="series-names">
            {suggestions.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </label>
        <label className="block text-sm text-fg-2">
          Book Number
          <input className={field} value={sequence} onChange={(e) => setSequence(e.target.value)} inputMode="decimal" placeholder="e.g. 4" />
        </label>
        {siblings.length > 0 && (
          <div className="rounded-xl border border-line p-3 text-sm">
            <div className="mb-1 text-fg-3">Already in This Series</div>
            {siblings.map((b) => (
              <div key={b.id} className="flex gap-2 text-fg-2">
                <span className="w-8 shrink-0 text-right text-fg-3">{b.series?.sequence ? `#${b.series.sequence}` : '—'}</span>
                <span className="truncate">{b.title}</span>
              </div>
            ))}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <button type="submit" disabled={busy || !name.trim()} className="font-display flex items-center gap-2 rounded-full bg-brand px-6 py-2.5 text-lg text-black disabled:opacity-50">
            {busy && <Spinner className="h-4 w-4" />} Save
          </button>
          {book.series && (
            <button type="button" disabled={busy} onClick={() => save(true)} className="rounded-full border border-line px-5 py-2.5 text-sm text-fg-2 hover:text-fg">
              Remove from Series
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}

function BookTabs({ detail, onJump }: { detail: BookDetail; onJump: (pos: number) => void }) {
  const nav = useNavigate()
  const [tab, setTab] = useState<'chapters' | 'bookmarks'>('chapters')
  const bookmarks = useBookBookmarks(detail)
  return (
    <div className="relative mt-10">
      <Segmented<'chapters' | 'bookmarks'>
        value={tab}
        onChange={setTab}
        options={[
          { value: 'chapters', label: `Chapters (${detail.chapters.length})` },
          { value: 'bookmarks', label: `Bookmarks (${bookmarks.list.length})` },
        ]}
      />
      <div className="mt-4">
        {tab === 'chapters' && <ChapterList detail={detail} onJump={onJump} />}
        {tab === 'bookmarks' &&
          (bookmarks.list.length ? (
            <BookmarkRows
              compact
              bookmarks={bookmarks.list}
              chapters={detail.chapters}
              onJump={(b) => {
                bookmarks.jump(b)
                if (!bookmarks.playing) nav('/now')
              }}
              onDelete={bookmarks.remove}
              onNote={bookmarks.note}
            />
          ) : (
            <p className="rounded-xl border border-dashed border-line p-5 text-sm text-fg-3">No bookmarks yet. Tap Bookmark, then +, while listening to save a moment.</p>
          ))}
      </div>
    </div>
  )
}

/** Plex/ABS descriptions can contain a little HTML: keep only harmless formatting. */
function sanitize(html: string): string {
  return html
    .replace(/<(?!\/?(p|br|b|i|em|strong|ul|ol|li)\b)[^>]*>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
}

function ChapterList({ detail, onJump }: { detail: BookDetail; onJump: (pos: number) => void }) {
  const playingThis = usePlayer((s) => s.book?.book.id === detail.book.id)
  const chapter = useCurrentChapter()
  const cur = playingThis ? chapter : null
  const saved = detail.book.progress?.position ?? 0
  return (
    <div className="flex flex-col">
      {detail.chapters.map((c) => {
        const active = cur?.index === c.index
        const done = (playingThis && cur ? c.index < cur.index : c.bookStart + c.duration <= saved) || detail.book.progress?.finished
        return (
          <button key={c.index} type="button" onClick={() => (playingThis ? useBook.getState().goToChapter(c) : onJump(c.bookStart))} className={cx('flex items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-elevated', active && 'bg-brand-surface')}>
            <span className="w-7 text-right text-sm tabular-nums text-fg-3">{done && !active ? <Check className="ml-auto h-4 w-4 text-brand" /> : c.index + 1}</span>
            <span className={cx('min-w-0 flex-1 truncate', active ? 'font-semibold text-brand' : done ? 'text-fg-3' : 'text-fg')}>{c.title}</span>
            <span className="text-sm tabular-nums text-fg-3">{fmtTime(c.duration)}</span>
          </button>
        )
      })}
    </div>
  )
}

// ---------- Book now playing ----------

/** Chapters in a pop-up, so the player itself always fits the screen. */
function ChaptersButton({ book }: { book: BookDetail }) {
  const [open, setOpen] = useState(false)
  const jump = (p: number) => {
    usePlayer.getState().seekBook(p)
    setOpen(false)
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Chapters"
        className="touch-lg font-display flex items-center justify-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-base text-fg-2 hover:text-fg"
      >
        <ListOrdered className="h-4 w-4" />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} className="max-w-xl p-4 pt-14 sm:p-6 sm:pt-14">
        <ChapterList detail={book} onJump={jump} />
      </Modal>
    </>
  )
}

/**
 * Audiobook player. Fits the screen in every layout with no scrolling: chapters and bookmarks open in pop-ups,
 * the cover is sized to the screen height, and the reading llama takes whatever space is left (or none).
 */
export function BookNowPlaying() {
  const book = usePlayer((s) => s.book)
  const chapter = useCurrentChapter()
  const layout = useLayout()
  const nav = useNavigate()
  if (!book) return null
  const portrait = layout === 'mobile-portrait'
  const byline = `${book.book.author}${book.book.narrator ? ` · read by ${book.book.narrator}` : ''}`
  const actions = (
    <div className="flex items-center justify-between gap-1 [&_button]:!min-h-0 [&_button]:!min-w-[36px] [&_button]:!px-2">
      <SpeedButton icon />
      <SleepButton icon />
      <BookmarkButton icon />
      <ChaptersButton book={book} />
      <VoiceBoostButton />
      {!portrait && <AmbientSplit />}
    </div>
  )
  if (portrait) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-4 overflow-hidden px-5 pb-4">
        <div className="flex items-center justify-between pt-2">
          <IconButton label="Close" onClick={() => nav(-1)}>
            <ChevronDown className="h-7 w-7" />
          </IconButton>
          <Link to={`/books/${book.book.id}`} className="font-display text-sm text-fg-3">Audiobook</Link>
          <AmbientSplit />
        </div>
        {/* Cover takes the height left over (size container) */}
        <div className="grid min-h-0 flex-1 place-items-center [container-type:size]">
          <Link to={`/books/${book.book.id}`} className="cq-hide-short block w-[min(78cqw,100cqh,360px)]">
            <BookCover book={book.book} w={800} className="book3d w-full rounded-md" />
          </Link>
        </div>
        <div className="w-full shrink-0 space-y-4">
          <div className="text-center">
            <div className="font-display truncate text-4xl">{book.book.title}</div>
            <div className="truncate text-fg-2">{byline}</div>
            {chapter && <div className="mt-1 truncate text-sm font-medium text-brand">{chapter.title}</div>}
          </div>
          <BookScrubber />
          <BookControls size="lg" />
          <div className="[&>div]:justify-center [&>div]:gap-3">{actions}</div>
        </div>
      </div>
    )
  }
  return (
    <PlayerLayout
      full
      title={<Marquee key={book.book.id}>{book.book.title}</Marquee>}
      cover={
        <Link to={`/books/${book.book.id}`} className="block">
          <BookCover book={book.book} w={800} className="aspect-square w-full rounded-xl" glow />
        </Link>
      }
    >
      <div className="min-w-0 space-y-0.5 @min-[1200px]:[zoom:1.25]">
        <div className="text-2xl font-medium text-fg short:text-base"><Marquee key={byline}>{byline}</Marquee></div>
        {chapter && <div className="truncate text-xl text-brand short:text-sm">{chapter.title}</div>}
      </div>
      <div className="mt-auto flex flex-col gap-3 pt-3 short:gap-1">
        <BookScrubber big />
        <div className="@min-[1200px]:[zoom:1.35]">
          <BookControls size="lg" />
        </div>
        {actions}
      </div>
    </PlayerLayout>
  )
}
