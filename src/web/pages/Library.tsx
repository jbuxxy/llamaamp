import { Disc3, ListMusic, Mic2, Play, Radio, Shuffle, Sparkles, Tags } from 'lucide-react'
import { MusicDownloadButton, OnDeviceMusic } from '../components/Downloads'
import { useDownloads } from '../offline/downloads'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import type { Album, Artist, Genre, Playlist, Track } from '@/shared/types'
import { useMe } from '../components/AuthGate'
import { JustAsk } from '../components/JustAsk'
import { PlaylistActions } from '../components/Playlists'
import { QueuePanel } from '../components/QueuePanel'
import { SearchBox } from '../components/Shell'
import { TrackList } from '../components/TrackList'
import { Cover, cx, ErrorNote, Loading, SectionTitle, Spinner } from '../components/ui'
import { Api } from '../lib/api'
import { djDailyMixes, mixName, mixNo, playMix } from '../lib/mixes'
import { artUrl, fmtDuration } from '../lib/format'
import { useAsync, useDebounced, useLayout } from '../lib/hooks'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { toast } from '../store/toast'

// ---------- shared cards ----------

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4 sm:gap-5">{children}</div>
}

function Row({ children }: { children: ReactNode }) {
  return <div className="no-scrollbar -mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-2 [&>*]:w-[150px] [&>*]:shrink-0 [&>*]:snap-start sm:[&>*]:w-[170px]">{children}</div>
}

function AlbumCard({ a }: { a: Album }) {
  return (
    <Link to={`/albums/${a.id}`} className="group block min-w-0">
      <Cover thumb={a.thumb} size={360} className="aspect-square w-full rounded-xl shadow-lg transition-transform duration-200 group-hover:scale-[1.03]" />
      <div className="mt-2 truncate text-sm font-medium">{a.title}</div>
      <div className="truncate text-xs text-fg-2">{a.artist}{a.year ? ` · ${a.year}` : ''}</div>
    </Link>
  )
}

function ArtistCard({ a }: { a: Artist }) {
  return (
    <Link to={`/artists/${a.id}`} className="group block min-w-0 text-center">
      <Cover thumb={a.thumb} size={360} className="aspect-square w-full rounded-full shadow-lg transition-transform duration-200 group-hover:scale-[1.03]" />
      <div className="mt-2 truncate text-sm font-medium">{a.title}</div>
    </Link>
  )
}

function PlaylistCard({ p }: { p: Playlist }) {
  return (
    <Link to={`/playlists/${p.id}`} className="group block min-w-0">
      <Cover thumb={p.thumb} size={360} className="aspect-square w-full rounded-xl shadow-lg transition-transform duration-200 group-hover:scale-[1.03]" />
      <div className="mt-2 truncate text-sm font-medium">{p.title}</div>
      <div className="truncate text-xs text-fg-2">{p.trackCount} tracks{p.smart ? ' · Smart' : ''}</div>
    </Link>
  )
}

function PlayButtons({ tracks, title, playlistId }: { tracks: Track[]; title: string; playlistId?: string }) {
  const roomGuest = useRoom((s) => s.role === 'guest' && !!s.room)
  const playList = usePlayer((s) => s.playList)
  const startStation = usePlayer((s) => s.startStation)
  // Shuffle is the player's own on/off switch; Play starts the list in whichever order it's set to
  const shuffle = usePlayer((s) => s.shuffle)
  const following = usePlayer((s) => !!s.follow)
  if (roomGuest) return null // in someone's room you add songs one at a time; your own player waits until you leave
  return (
    <div className="flex gap-2 sm:gap-3 [&>button]:min-w-0 [&>button]:justify-center [&>button]:whitespace-nowrap max-sm:[&>button]:px-3.5 max-sm:[&>button]:text-base">
      <button type="button" disabled={!tracks.length} onClick={() => playList(tracks, shuffle ? Math.floor(Math.random() * tracks.length) : 0, title, { shuffle, playlistId })} className="touch-lg font-display flex items-center gap-2 rounded-full bg-brand px-6 py-2.5 text-xl text-black active:scale-95 disabled:opacity-40">
        <Play className="h-5 w-5 fill-current" /> Play
      </button>
      <button
        type="button"
        disabled={!tracks.length || following}
        aria-pressed={shuffle}
        aria-label="Shuffle"
        title="Shuffle"
        onClick={() => usePlayer.getState().toggleShuffle()}
        className={cx(
          'touch-lg grid place-items-center rounded-full border px-4 transition-colors active:scale-95 disabled:opacity-40',
          shuffle ? 'border-brand/50 bg-brand-surface text-brand' : 'border-line text-fg-2 hover:text-fg',
        )}
      >
        <Shuffle className="h-5 w-5" />
      </button>
      {tracks[0] && (
        <button type="button" onClick={() => void startStation(tracks[Math.floor(Math.random() * tracks.length)])} className="touch-lg font-display flex items-center gap-2 rounded-full border border-line px-5 py-2.5 text-xl text-fg-2 hover:text-fg active:scale-95">
          <Radio className="h-5 w-5" /> <span><span className="max-[400px]:hidden">DJ </span>Station</span>
        </button>
      )}
    </div>
  )
}

function DetailHeader({ thumb, round, eyebrow, title, sub, children }: { thumb?: string; round?: boolean; eyebrow: string; title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-col items-center gap-6 text-center sm:flex-row sm:items-end sm:text-left">
      <Cover thumb={thumb} size={500} className={cx('aspect-square w-48 shadow-2xl sm:w-56', round ? 'rounded-full' : 'rounded-2xl')} />
      <div className="min-w-0 space-y-3">
        <div className="font-display text-sm text-brand">{eyebrow}</div>
        <h1 className="font-display text-5xl leading-none sm:text-6xl">{title}</h1>
        {sub && <div className="text-fg-2">{sub}</div>}
        {children}
      </div>
    </div>
  )
}

// ---------- Home ----------

/** Distinct album covers from a mix, in play order. */
function mixCovers(tracks?: Track[]): string[] {
  const out: string[] = []
  for (const t of tracks ?? []) if (t.thumb && !out.includes(t.thumb)) out.push(t.thumb)
  return out.slice(0, 12)
}

/** Steps an index every `every` ms while the page is visible (frozen for reduced motion). */
/** Auto-advancing index; `step(±1)` moves by hand (a swipe) and restarts the timer so it doesn't jump straight on. */
function useRotation(count: number, every = 6000) {
  const [i, setI] = useState(0)
  const [touched, setTouched] = useState(0)
  useEffect(() => {
    if (count < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const id = setInterval(() => document.visibilityState === 'visible' && setI((n) => (n + 1) % count), every)
    return () => clearInterval(id)
  }, [count, every, touched])
  const step = (d: number) => {
    if (count < 2) return
    setI((n) => (((n + d) % count) + count) % count)
    setTouched((t) => t + 1)
  }
  return [count ? i % count : 0, step] as const
}

/** Horizontal swipe on a card: calls onSwipe(+1 next / −1 previous) and swallows the click that follows. */
function useSwipe(onSwipe: (d: number) => void) {
  const start = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)
  return {
    onPointerDown: (e: React.PointerEvent) => {
      start.current = { x: e.clientX, y: e.clientY }
      swiped.current = false
    },
    onPointerUp: (e: React.PointerEvent) => {
      const s = start.current
      start.current = null
      if (!s) return
      const dx = e.clientX - s.x
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) {
        swiped.current = true
        onSwipe(dx < 0 ? 1 : -1)
      }
    },
    onPointerCancel: () => (start.current = null),
    onClickCapture: (e: React.MouseEvent) => {
      if (swiped.current) {
        e.preventDefault()
        e.stopPropagation()
        swiped.current = false
      }
    },
  }
}

/** Cross-fades between covers as `index` changes; preloads the next one. */
function RotatingCover({ thumbs, index, className }: { thumbs: string[]; index: number; className?: string }) {
  useEffect(() => {
    const next = artUrl(thumbs[(index + 1) % thumbs.length], 240)
    if (next) new Image().src = next
  }, [index, thumbs])
  return (
    <div className={cx('relative shrink-0 overflow-hidden bg-elevated', className)}>
      <AnimatePresence initial={false}>
        <motion.img
          key={thumbs[index]}
          src={artUrl(thumbs[index], 240)}
          alt=""
          initial={{ opacity: 0, scale: 1.06 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.9, ease: 'easeOut' }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      </AnimatePresence>
    </div>
  )
}

type Hero = { k: 'daily' | 'sonic' | 'dj'; title: string; sub: string; sub2?: string; icon: typeof Radio; from: string; thumb?: string; thumbs?: string[]; index?: number; dots?: number }

/** Home while you're a guest in someone's room: what it's playing, and the way in. */
function RoomHomeCard() {
  const room = useRoom((s) => (s.role === 'guest' ? s.room : null))
  if (!room) return null
  const np = room.nowPlaying
  return (
    <Link to={`/room/${room.code}`} className="relative flex items-center gap-4 overflow-hidden rounded-3xl border border-brand/40 bg-surface/80 p-4 backdrop-blur-xl transition-colors hover:border-brand">
      <Cover thumb={np?.thumb} size={240} room={room.code} className="h-24 w-24 shrink-0 rounded-2xl shadow-xl" />
      <div className="min-w-0 flex-1">
        <div className="font-display text-sm text-brand">You're in {room.name}</div>
        <div className="font-display truncate text-3xl">{np?.title ?? 'Nothing playing yet'}</div>
        <div className="truncate text-fg-2">{np ? np.artist : 'Find songs below or in Search and add them to the queue.'}</div>
        <div className="mt-1 text-sm text-fg-3">Browse as usual: songs you tap go to the room's queue. Leave the room to play your own music.</div>
      </div>
      <span className="touch-lg font-display hidden shrink-0 items-center rounded-full bg-brand px-5 py-2 text-lg text-black sm:flex">Open Room</span>
    </Link>
  )
}

export function HomePage() {
  const guestRoom = useRoom((s) => s.role === 'guest' && !!s.room)
  const hasMusic = !!useMe().me.sectionId
  const { data, error, loading, reload } = useAsync(() => Api.home(), [], 'home')
  const hasMusicDownloads = useDownloads((s) => Object.values(s.items).some((d) => d.kind !== 'book'))
  // First card cycles: the playlist you were last listening to, then DJ Llama's daily mixes
  // (or LlamaAmp's own daily mix when DJ Llama hasn't made any).
  const lists = useAsync(() => Promise.all([Api.playlists(), Api.playerState().catch(() => null)]), [], 'home:lists')
  const djMixes = lists.data ? djDailyMixes(lists.data[0]) : undefined
  const lastPl = lists.data?.[1]?.playlistId ? lists.data[0].find((p) => p.id === lists.data?.[1]?.playlistId && p.trackCount > 0) : undefined
  const slots: Playlist[] = [...(lastPl ? [lastPl] : []), ...(djMixes ?? []).filter((p) => p.id !== lastPl?.id)]
  const needOwn = !!djMixes && !djMixes.length
  const own = useAsync(() => (needOwn ? Api.mix('daily') : Promise.resolve(null)), [needOwn], needOwn ? 'home:own-mix' : undefined)
  const ownCovers = mixCovers(own.data?.tracks)
  const ownOnly = !slots.length
  // own mix sits at the end of the cycle (or cycles its own covers when it's all there is)
  const slotCount = ownOnly ? ownCovers.length : slots.length + (needOwn ? 1 : 0)
  const [rot, stepRot] = useRotation(slotCount, ownOnly ? 4500 : 6000)
  const swipe = useSwipe(stepRot)
  // DJ Llama's starting song, picked ahead of time so its card shows the real cover (re-rolled after each launch)
  const djSeed = useAsync(() => Api.randomTrack().catch(() => null), [])
  // Sonic Flow's seed: the loaded song (music only), else your last play — same rule playMix/the server use
  const loaded = usePlayer((s) => (s.book ? null : s.current))
  const sonicSeed = loaded ?? data?.recentlyPlayed[0]
  const currentPl = ownOnly ? undefined : slots[rot]

  const [busy, setBusy] = useState<string | null>(null)
  const launch = async (kind: Hero['k']) => {
    setBusy(kind)
    await playMix(kind, { playlist: kind === 'daily' ? currentPl : undefined, own: own.data, seed: djSeed.data?.id })
    setBusy(null)
    if (kind === 'dj') djSeed.reload()
  }
  const isMix = (p: Playlist) => djMixes?.some((m) => m.id === p.id)
  const plTitle = (p: Playlist) => (isMix(p) ? `Daily Mix ${mixNo(p)}` : p.title)
  const plSub = (p: Playlist) => (p.id === lastPl?.id ? (isMix(p) ? `Pick up again · ${mixName(p)}` : 'Pick up your last playlist') : mixName(p))
  const cardThumbs = ownOnly ? ownCovers : [...slots.map((p) => p.thumb ?? ''), ...(needOwn ? [ownCovers[0] ?? ''] : [])]
  const daily: Hero = currentPl
    ? { k: 'daily', title: plTitle(currentPl), sub: plSub(currentPl), icon: Shuffle, from: 'from-[#14532D]', thumbs: cardThumbs, index: rot, dots: slotCount }
    : { k: 'daily', title: 'Daily Mix', sub: 'Favourites + fresh adds', icon: Shuffle, from: 'from-[#14532D]', thumbs: cardThumbs, index: rot, thumb: data?.recentlyPlayed[0]?.thumb, dots: ownOnly ? 0 : slotCount }
  const hero: Hero[] = [
    daily,
    {
      k: 'sonic',
      title: 'Sonic Flow',
      sub: sonicSeed ? `Flows on from “${sonicSeed.title}”` : 'Flows on from what you’re playing',
      sub2: sonicSeed?.artist,
      icon: Sparkles,
      from: 'from-[#0C4A6E]',
      thumb: sonicSeed?.thumb,
    },
    {
      k: 'dj',
      title: 'DJ Llama',
      sub: djSeed.data ? `Station from “${djSeed.data.title}”` : 'Surprise station from a random song',
      sub2: djSeed.data?.artist,
      icon: Radio,
      from: 'from-[#4C1D95]',
      thumb: djSeed.data?.thumb,
    },
  ]
  return (
    <div className="space-y-10">
      {guestRoom ? (
        // In someone's room: Home leads with the room; your own mixes and queue wait until you leave
        <RoomHomeCard />
      ) : (
      <>
      {hasMusic && (
        <section>
          <SectionTitle>What Do You Want to Hear?</SectionTitle>
          <JustAsk />
        </section>
      )}
      <section>
        <SectionTitle>Quick Launch & Discovery</SectionTitle>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-4">
          {hero.map((h) => (
            <button
              key={h.k}
              type="button"
              onClick={() => launch(h.k)}
              {...(h.k === 'daily' && slotCount > 1 ? swipe : {})}
              className={cx('group relative flex h-32 touch-pan-y select-none items-center gap-4 overflow-hidden rounded-2xl border border-line bg-gradient-to-br to-[#111417] p-4 text-left transition-transform active:scale-[0.98] sm:h-36', h.from)}
            >
              <div className="relative h-full shrink-0">
                {h.thumbs && h.thumbs.length > 1 ? (
                  <RotatingCover thumbs={h.thumbs} index={h.index ?? 0} className="h-full aspect-square rounded-xl shadow-xl" />
                ) : (
                  <Cover thumb={h.thumb} size={240} className="h-full aspect-square rounded-xl shadow-xl" />
                )}
                {/* Action badge sits on the cover's corner so the text keeps the whole width */}
                <span className="absolute -bottom-1.5 -right-1.5 grid h-9 w-9 place-items-center rounded-full bg-brand text-black shadow-lg ring-2 ring-black/30 transition-transform group-hover:scale-110">
                  {busy === h.k ? <Spinner className="h-4 w-4 text-black" /> : <h.icon className="h-4 w-4" />}
                </span>
              </div>
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={h.title + h.sub}
                  className="min-w-0 flex-1"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.3 }}
                >
                  <div className={cx('font-display line-clamp-2 leading-[1.15] text-white', h.title.length > 14 ? 'text-2xl' : 'text-3xl')}>{h.title}</div>
                  <div className="mt-1 line-clamp-2 text-sm leading-snug text-white/70">{h.sub}</div>
                  {h.sub2 && <div className="truncate text-sm font-medium text-white/90">{h.sub2}</div>}
                </motion.div>
              </AnimatePresence>
              {!!h.dots && h.dots > 1 && (
                <span className="absolute bottom-3 right-4 flex gap-1.5" aria-hidden>
                  {Array.from({ length: h.dots }, (_, i) => (
                    <span key={i} className={cx('h-1.5 rounded-full bg-white transition-all', i === h.index ? 'w-4 opacity-90' : 'w-1.5 opacity-40')} />
                  ))}
                </span>
              )}
            </button>
          ))}
        </div>
      </section>

      <ResumeCard />

      <section className="rounded-3xl border border-line bg-surface/70 p-4 backdrop-blur-xl sm:p-6">
        <QueuePanel limit={8} />
      </section>
      </>
      )}

      <OnDeviceMusic />
      {loading && <Loading />}
      {error && !hasMusicDownloads && <ErrorNote message={error} retry={reload} />}
      {data && (
        <>
          {data.playlists.length > 0 && (
            <section>
              <SectionTitle right={<Link to="/playlists" className="text-sm text-fg-2 hover:text-fg">See All</Link>}>Playlists</SectionTitle>
              <Row>{data.playlists.map((p) => <PlaylistCard key={p.id} p={p} />)}</Row>
            </section>
          )}
          <section>
            <SectionTitle right={<Link to="/albums" className="text-sm text-fg-2 hover:text-fg">See All</Link>}>Recently Added</SectionTitle>
            <Row>{data.recentAlbums.map((a) => <AlbumCard key={a.id} a={a} />)}</Row>
          </section>
          {data.recentlyPlayed.length > 0 && (
            <section>
              <SectionTitle>Recently Played</SectionTitle>
              <TrackList tracks={data.recentlyPlayed} title="Recently Played" />
            </section>
          )}
        </>
      )}
    </div>
  )
}

// ---------- Library hub (phones) ----------

export function LibraryPage() {
  const nameGuest = useRoom((st) => !!st.guest)
  const items = [
    ...(nameGuest ? [] : [{ to: '/playlists', label: 'Playlists', icon: ListMusic }]),
    { to: '/artists', label: 'Artists', icon: Mic2 },
    { to: '/albums', label: 'Albums', icon: Disc3 },
    { to: '/genres', label: 'Genres', icon: Tags },
  ]
  return (
    <div className="space-y-2">
      <h1 className="font-display mb-4 text-4xl">Library</h1>
      <div className="pb-4 empty:hidden"><OnDeviceMusic /></div>
      {items.map((i) => (
        <Link key={i.to} to={i.to} className="touch-lg flex items-center gap-4 rounded-2xl border border-line bg-surface px-4 py-4 text-lg font-medium">
          <i.icon className="h-6 w-6 text-brand" />
          {i.label}
        </Link>
      ))}
    </div>
  )
}

// ---------- Playlists ----------

export function PlaylistsPage() {
  const { data, error, loading, reload } = useAsync(() => Api.playlists(), [], 'playlists')
  return (
    <div>
      <h1 className="font-display mb-6 text-5xl">Playlists</h1>
      {loading && <Loading />}
      {error && <ErrorNote message={error} retry={reload} />}
      {data && (data.length ? <Grid>{data.map((p) => <PlaylistCard key={p.id} p={p} />)}</Grid> : <p className="text-fg-3">No music playlists on this server yet.</p>)}
    </div>
  )
}

export function PlaylistPage() {
  const { id = '' } = useParams()
  const { data, error, loading, reload } = useAsync(() => Api.playlist(id), [id], `playlist:${id}`)
  if (loading) return <Loading />
  if (error || !data) return <ErrorNote message={error ?? 'Not found'} retry={reload} />
  const { playlist: p, tracks } = data
  return (
    <div>
      <DetailHeader thumb={p.thumb} eyebrow={p.smart ? 'Smart Playlist · Synced from Plex' : 'Playlist · Synced from Plex'} title={p.title} sub={`${tracks.length} tracks${p.duration ? ` · ${fmtDuration(p.duration)}` : ''}`}>
        <PlayButtons tracks={tracks} title={p.title} playlistId={p.id} />
        <PlaylistActions playlist={p} onChanged={reload} />
        <MusicDownloadButton kind="playlist" id={p.id} title={p.title} subtitle="Playlist" thumb={p.thumb} tracks={tracks} />
      </DetailHeader>
      <TrackList tracks={tracks} title={p.title} sourcePlaylistId={p.id} playlist={p.smart ? undefined : { id: p.id, onRemoved: reload }} />
    </div>
  )
}

// ---------- Artists / Albums ----------

function usePaged<T>(fetcher: (start: number) => Promise<{ items: T[]; total: number }>, key: string) {
  const [extra, setExtra] = useState<T[]>([])
  const [more, setMore] = useState(false)
  const first = useAsync(() => {
    setExtra([])
    return fetcher(0)
  }, [key])
  const items = [...(first.data?.items ?? []), ...extra]
  const total = first.data?.total ?? 0
  const loadMore = async () => {
    setMore(true)
    try {
      const r = await fetcher(items.length)
      setExtra((e) => [...e, ...r.items])
    } finally {
      setMore(false)
    }
  }
  return { ...first, items, total, loadMore, more }
}

function LoadMore({ shown, total, onClick, busy }: { shown: number; total: number; onClick: () => void; busy: boolean }) {
  if (shown >= total) return null
  return (
    <div className="mt-8 flex justify-center">
      <button type="button" onClick={onClick} disabled={busy} className="touch-lg rounded-full border border-line px-6 py-2.5 text-fg-2 hover:text-fg">
        {busy ? <Spinner className="h-5 w-5" /> : `Load more (${shown} of ${total})`}
      </button>
    </div>
  )
}

export function ArtistsPage() {
  const p = usePaged((start) => Api.artists(start, 200), 'artists')
  return (
    <div>
      <h1 className="font-display mb-6 text-5xl">Artists</h1>
      {p.loading && <Loading />}
      {p.error && <ErrorNote message={p.error} retry={p.reload} />}
      <Grid>{p.items.map((a) => <ArtistCard key={a.id} a={a} />)}</Grid>
      <LoadMore shown={p.items.length} total={p.total} onClick={p.loadMore} busy={p.more} />
    </div>
  )
}

export function ArtistPage() {
  const { id = '' } = useParams()
  const { data, error, loading, reload } = useAsync(() => Api.artist(id), [id], `artist:${id}`)
  if (loading) return <Loading />
  if (error || !data) return <ErrorNote message={error ?? 'Not found'} retry={reload} />
  const { artist, albums, topTracks } = data
  return (
    <div className="space-y-10">
      <DetailHeader thumb={artist.thumb} round eyebrow="Artist" title={artist.title} sub={artist.genres?.slice(0, 3).join(' · ')}>
        <PlayButtons tracks={topTracks} title={`${artist.title} — Top Tracks`} />
      </DetailHeader>
      {artist.summary && <p className="max-w-3xl text-sm leading-relaxed text-fg-2 line-clamp-4">{artist.summary}</p>}
      {topTracks.length > 0 && (
        <section>
          <SectionTitle>Popular</SectionTitle>
          <TrackList tracks={topTracks} title={`${artist.title} — Popular`} />
        </section>
      )}
      <section>
        <SectionTitle>Albums</SectionTitle>
        <Grid>{albums.map((a) => <AlbumCard key={a.id} a={a} />)}</Grid>
      </section>
    </div>
  )
}

export function AlbumsPage() {
  const [sort, setSort] = useState('titleSort')
  const p = usePaged((start) => Api.albums(start, 200, sort), `albums-${sort}`)
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-display text-5xl">Albums</h1>
        <select value={sort} onChange={(e) => setSort(e.target.value)} className="touch-lg rounded-xl border border-line bg-surface px-3 py-2 text-sm">
          <option value="titleSort">A–Z</option>
          <option value="artist.titleSort,year">Artist</option>
          <option value="addedAt:desc">Recently Added</option>
          <option value="year:desc">Newest</option>
          <option value="viewCount:desc">Most Played</option>
          <option value="random">Random</option>
        </select>
      </div>
      {p.loading && <Loading />}
      {p.error && <ErrorNote message={p.error} retry={p.reload} />}
      <Grid>{p.items.map((a) => <AlbumCard key={a.id} a={a} />)}</Grid>
      <LoadMore shown={p.items.length} total={p.total} onClick={p.loadMore} busy={p.more} />
    </div>
  )
}

export function AlbumPage() {
  const { id = '' } = useParams()
  const { data, error, loading, reload } = useAsync(() => Api.album(id), [id], `album:${id}`)
  if (loading) return <Loading />
  if (error || !data) return <ErrorNote message={error ?? 'Not found'} retry={reload} />
  const { album, tracks } = data
  const total = tracks.reduce((s, t) => s + t.duration, 0)
  return (
    <div>
      <DetailHeader
        thumb={album.thumb}
        eyebrow="Album"
        title={album.title}
        sub={
          <>
            {album.artistId ? <Link to={`/artists/${album.artistId}`} className="font-medium text-fg hover:underline">{album.artist}</Link> : album.artist}
            {album.year ? ` · ${album.year}` : ''} · {tracks.length} tracks · {fmtDuration(total)}
          </>
        }
      >
        <PlayButtons tracks={tracks} title={album.title} />
        <MusicDownloadButton kind="album" id={album.id} title={album.title} subtitle={album.artist} thumb={album.thumb} tracks={tracks} />
      </DetailHeader>
      <TrackList tracks={tracks} title={album.title} showArt={false} showAlbum={false} numbered />
    </div>
  )
}

// ---------- Genres ----------

/**
 * Browse by the artists' Plex Music tags: broad Genres, then the more specific Styles (only ones with enough
 * artists to be worth a tile). Each tile shows how many artists it covers.
 */
export function GenresPage() {
  const { data, error, loading, reload } = useAsync(() => Api.genres(), [], 'genres')
  const hues = [142, 199, 271, 340, 38, 12, 172, 220]
  const tiles = (list: Genre[], big: boolean) => (
    <div className={cx('grid gap-3', big ? 'grid-cols-[repeat(auto-fill,minmax(170px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(150px,1fr))]')}>
      {list.map((g, i) => (
        <Link
          key={g.id}
          to={`/genres/${g.id}?name=${encodeURIComponent(g.title)}`}
          className={cx(
            'flex flex-col justify-end overflow-hidden rounded-2xl p-4 text-white transition-transform hover:scale-[1.02]',
            big ? 'h-24' : 'h-20 p-3',
          )}
          style={{ background: `linear-gradient(135deg, hsl(${hues[(i + (big ? 0 : 4)) % hues.length]} 60% 32%), hsl(${hues[(i + 3) % hues.length]} 50% 14%))` }}
        >
          <span className={cx('font-display line-clamp-2 break-words leading-tight', big ? (g.title.length > 16 ? 'text-xl' : 'text-2xl') : g.title.length > 18 ? 'text-base' : 'text-lg')}>{g.title}</span>
          {g.count !== undefined && <span className="text-xs text-white/70">{g.count.toLocaleString()} {g.count === 1 ? 'artist' : 'artists'}</span>}
        </Link>
      ))}
    </div>
  )
  return (
    <div className="space-y-8">
      <h1 className="font-display text-5xl">Genres</h1>
      {loading && <Loading />}
      {error && <ErrorNote message={error} retry={reload} />}
      {data && tiles(data.genres, true)}
      {!!data?.styles.length && (
        <section>
          <SectionTitle>Styles</SectionTitle>
          {tiles(data.styles, false)}
        </section>
      )}
    </div>
  )
}

export function GenrePage() {
  const { id = '' } = useParams()
  const name = new URLSearchParams(useLocation().search).get('name') ?? 'Genre'
  const { data, error, loading, reload } = useAsync(() => Api.genre(id), [id], `genre:${id}`)
  const roomGuest = useRoom((st) => st.role === 'guest' && !!st.room)
  const [starting, setStarting] = useState(false)
  const radio = async () => {
    setStarting(true)
    try {
      const { tracks } = await Api.genreRadio(id)
      if (!tracks.length) throw new Error('No songs in this genre')
      usePlayer.getState().playList(tracks, 0, `${name} Radio`, { shuffle: false })
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setStarting(false)
    }
  }
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-5xl">{name}</h1>
        {!roomGuest && (
          <button
            type="button"
            onClick={radio}
            disabled={starting}
            className="touch-lg font-display flex items-center gap-2 rounded-full bg-brand px-6 py-3 text-xl text-black transition-transform active:scale-95 disabled:opacity-60"
          >
            {starting ? <Spinner className="h-5 w-5 text-black" /> : <Radio className="h-5 w-5" />} Genre Radio
          </button>
        )}
      </div>
      {loading && <Loading />}
      {error && <ErrorNote message={error} retry={reload} />}
      <Grid>{data?.items.map((a) => <AlbumCard key={a.id} a={a} />)}</Grid>
    </div>
  )
}

// ---------- Search ----------

export function SearchPage() {
  const q = new URLSearchParams(useLocation().search).get('q') ?? ''
  const dq = useDebounced(q, 250)
  const layout = useLayout()
  const nameGuest = useRoom((st) => !!st.guest)
  const roomGuest = useRoom((st) => st.role === 'guest' && !!st.room)
  const { data, loading, error } = useAsync(() => (dq.trim() ? Api.search(dq) : Promise.resolve(null)), [dq])
  return (
    <div className="space-y-8">
      {(nameGuest || (layout !== 'desktop' && layout !== 'tesla')) && <SearchBox autoFocus />}
      {!dq && <p className="text-fg-3">{roomGuest ? 'Search the host’s library — tap a song to add it to the room.' : 'Search your whole library — tracks, albums, artists and playlists.'}</p>}
      {loading && dq && <Loading />}
      {error && <ErrorNote message={error} />}
      {data && (
        <>
          {data.artists.length > 0 && (
            <section>
              <SectionTitle>Artists</SectionTitle>
              <Row>{data.artists.map((a) => <ArtistCard key={a.id} a={a} />)}</Row>
            </section>
          )}
          {data.tracks.length > 0 && (
            <section>
              <SectionTitle>Tracks</SectionTitle>
              <TrackList tracks={data.tracks} title={`Search: ${dq}`} />
            </section>
          )}
          {data.albums.length > 0 && (
            <section>
              <SectionTitle>Albums</SectionTitle>
              <Row>{data.albums.map((a) => <AlbumCard key={a.id} a={a} />)}</Row>
            </section>
          )}
          {data.playlists.length > 0 && (
            <section>
              <SectionTitle>Playlists</SectionTitle>
              <Row>{data.playlists.map((p) => <PlaylistCard key={p.id} p={p} />)}</Row>
            </section>
          )}
          {!data.tracks.length && !data.albums.length && !data.artists.length && !data.playlists.length && <p className="text-fg-3">No matches for “{dq}”.</p>}
        </>
      )}
    </div>
  )
}

/** "Pick Up Where You Left Off" — the restored session, paused at the same spot. */
function ResumeCard() {
  const cur = usePlayer((s) => s.current)
  const playing = usePlayer((s) => s.playing)
  const started = usePlayer((s) => s.position >= 1000)
  const book = usePlayer((s) => s.book)
  const toggle = usePlayer((s) => s.toggle)
  // Only after a real pause: a skip/track load is "not playing" for a split second and the card
  // popping in and out shoved the whole page around
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (playing) return setPaused(false)
    const t = setTimeout(() => setPaused(true), 1500)
    return () => clearTimeout(t)
  }, [playing])
  if (!cur || playing || !started || !paused) return null
  return (
    <button
      type="button"
      onClick={toggle}
      className="flex w-full items-center gap-4 rounded-3xl border border-brand/40 bg-brand-surface p-4 text-left transition-transform active:scale-[0.99]"
    >
      <Cover thumb={cur.thumb} size={160} className="h-16 w-16 rounded-xl" />
      <div className="min-w-0 flex-1">
        <div className="font-display text-sm text-brand">Pick Up Where You Left Off</div>
        <div className="font-display truncate text-2xl">{book ? book.book.title : cur.title}</div>
        <div className="truncate text-sm text-fg-2">{book ? `${cur.title} · ${book.book.author}` : cur.artist}</div>
      </div>
      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-brand text-black">
        <Play className="ml-0.5 h-5 w-5 fill-current" />
      </span>
    </button>
  )
}
