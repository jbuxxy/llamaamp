import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Volume1, Volume2, VolumeX } from 'lucide-react'
import { PlayerPopups, useOpenPlayer, useScrub } from '../lib/hooks'
import { diag } from '../lib/driving'
import { type ReactNode, useEffect, useState } from 'react'
import type { Chapter } from '@/shared/types'
import { Link, useNavigate } from 'react-router-dom'
import { fmtTime, qualityLabel } from '../lib/format'
import { usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import { BookControls, BookCover, BookmarkButton, BookScrubber, BookTimeLeft, PlayPauseButton, SleepButton, SpeedButton } from './Books'
import { EqPanel } from './EqPanel'
import { LikeStar } from './LikeStar'
import { RotateCcw } from 'lucide-react'
import { useCurrentChapter } from '../store/book'
import { Cover, cx, Fader, IconButton, JukeboxIcon, Marquee } from './ui'
import { useRoom } from '../store/room'
import { RoomDrawer } from './RoomPlayer'
import { Visualizer } from './Visualizer'
import { useShallow } from 'zustand/react/shallow'

export function Scrubber({ big = false }: { big?: boolean }) {
  const position = usePlayer((s) => s.position)
  const duration = usePlayer((s) => s.duration)
  const seek = usePlayer((s) => s.seek)
  const following = usePlayer((s) => !!s.follow)
  const { drag, setDrag, ref } = useScrub((to) => {
    seek(to)
    // The car: did the seek land? (it couldn't be reproduced off the car)
    setTimeout(() => diag('seek', { to: Math.round(to), after: Math.round(usePlayer.getState().position), playing: usePlayer.getState().playing }), 1500)
  })
  // A new song ends any drag still showing
  const songId = usePlayer((s) => s.current?.id)
  useEffect(() => setDrag(null), [songId, setDrag])
  const shown = drag ?? position
  return (
    <div className={cx('flex w-full items-center gap-3 tabular-nums text-fg-3', big ? 'text-base' : 'text-xs')}>
      <span className={cx('text-right', big ? 'w-14' : 'w-10')}>{fmtTime(shown)}</span>
      <input
        ref={ref}
        type="range"
        aria-label="Seek"
        disabled={following}
        title={following ? 'The host controls the music' : undefined}
        className={cx('fader flex-1 disabled:opacity-50', big && 'h-8')}
        min={0}
        max={Math.max(1, duration)}
        step={250}
        value={Math.min(shown, duration)}
        style={{ '--fill': `${duration ? (shown / duration) * 100 : 0}%` } as React.CSSProperties}
        onChange={(e) => setDrag(Number(e.target.value))}
      />
      <span className={big ? 'w-14' : 'w-10'}>{fmtTime(duration)}</span>
    </div>
  )
}

export function Controls({ size = 'md', extras = true }: { size?: 'md' | 'lg'; extras?: boolean }) {
  const { shuffle, repeat, next, prev, toggleShuffle, cycleRepeat, following } = usePlayer(
    useShallow((s) => ({ shuffle: s.shuffle, repeat: s.repeat, next: s.next, prev: s.prev, toggleShuffle: s.toggleShuffle, cycleRepeat: s.cycleRepeat, following: !!s.follow })),
  )
  // Listening along, guests see the room bar instead of these (src/web/components/RoomPlayer.tsx)
  const icon = size === 'lg' ? 'h-7 w-7' : 'h-5 w-5'
  return (
    <div className={cx('flex items-center justify-center', size === 'lg' ? 'gap-2 sm:gap-4' : 'gap-1.5')}>
      {extras && (
        <IconButton label="Shuffle" active={shuffle} onClick={toggleShuffle} size={size} disabled={following}>
          <Shuffle className={size === 'md' ? 'h-4 w-4' : 'h-6 w-6'} />
        </IconButton>
      )}
      <IconButton label="Previous" onClick={prev} size={size} className="text-fg" disabled={following}>
        <SkipBack className={cx(icon, 'fill-current')} />
      </IconButton>
      <PlayPauseButton size={size} icon={icon} glow="[--glow-r:40px] [--glow-s:0px] [--glow-a:0.5]" />
      <IconButton label="Next" onClick={next} size={size} className="text-fg" disabled={following}>
        <SkipForward className={cx(icon, 'fill-current')} />
      </IconButton>
      {extras && (
        <IconButton label={`Repeat: ${repeat}`} active={repeat !== 'off'} onClick={cycleRepeat} size={size} disabled={following}>
          {repeat === 'one' ? <Repeat1 className={size === 'md' ? 'h-4 w-4' : 'h-6 w-6'} /> : <Repeat className={size === 'md' ? 'h-4 w-4' : 'h-6 w-6'} />}
        </IconButton>
      )}
    </div>
  )
}

export function VolumeControl({ className }: { className?: string }) {
  const volume = useSettings((s) => s.volume)
  const set = useSettings((s) => s.set)
  const [prev, setPrev] = useState(0.85)
  const Icon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  return (
    <div className={cx('flex items-center gap-2', className)}>
      <IconButton
        label="Mute"
        size="sm"
        onClick={() => {
          if (volume > 0) {
            setPrev(volume)
            set({ volume: 0 })
          } else set({ volume: prev || 0.85 })
        }}
      >
        <Icon className="h-4 w-4" />
      </IconButton>
      <Fader label="Volume" value={volume} onChange={(v) => set({ volume: v })} className="w-24" />
    </div>
  )
}

/** Artist · album on one line, and who asked for it (the title sits across the top of the player). */
export function TrackLines() {
  const cur = usePlayer((s) => s.current)
  const isBook = usePlayer((s) => !!s.book)
  if (!cur) return null
  return (
    <div className="min-w-0 space-y-0.5">
      {/* The favorite star sits at the end of the line under the title */}
      <div className="flex items-center gap-3 text-2xl font-medium text-fg short:text-base">
        <div className="min-w-0 flex-1">
          <Marquee key={cur.id}>
            {cur.artist}
            {cur.album && <span className="font-normal text-fg-3"> · {cur.album}</span>}
          </Marquee>
        </div>
        {!isBook && <LikeStar trackId={cur.id} size="lg" className="short:[&_svg]:h-6 short:[&_svg]:w-6" />}
      </div>
      {cur.requestedBy && (
        <div className="flex items-center gap-1.5 pt-1 text-base font-medium text-brand short:text-xs">
          {cur.requestedBy.thumb && <img src={cur.requestedBy.thumb} alt="" className="h-6 w-6 shrink-0 rounded-full object-cover short:h-4 short:w-4" />}
          <span className="truncate">Requested by {cur.requestedBy.username}</span>
        </div>
      )}
    </div>
  )
}

export function NowPlayingMeta({ star = false }: { /** the favorite star at the end of the artist line */ star?: boolean }) {
  const cur = usePlayer((s) => s.current)
  const isBook = usePlayer((s) => !!s.book)
  if (!cur) return <div className="text-sm text-fg-3">Nothing Playing</div>
  return (
    <div className="min-w-0">
      <div className="font-display text-xl text-fg">
        <Marquee key={cur.id}>{cur.title}</Marquee>
      </div>
      <div className="flex items-center gap-3 text-sm text-fg-2">
        <div className="min-w-0 flex-1">
          <Marquee key={cur.id}>
            {cur.artist}
            {cur.album && <span className="text-fg-3"> · {cur.album}</span>}
          </Marquee>
        </div>
        {star && !isBook && <LikeStar trackId={cur.id} />}
      </div>
      {cur.requestedBy && (
        <div className="mt-1 flex items-center gap-1.5 text-xs font-medium text-brand">
          {cur.requestedBy.thumb && <img src={cur.requestedBy.thumb} alt="" className="h-4 w-4 shrink-0 rounded-full object-cover" />}
          <span className="truncate">Requested by {cur.requestedBy.username}</span>
        </div>
      )}
    </div>
  )
}

/** Desktop / Tesla fullscreen bottom bar. */
function BookTransportBar() {
  const book = usePlayer((s) => s.book)
  const ch = useCurrentChapter()
  const openPlayer = useOpenPlayer()
  if (!book) return null
  return (
    <div className="relative z-20 grid h-[96px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 border-t border-line bg-surface/90 px-4 backdrop-blur-xl">
      <button type="button" onClick={openPlayer} className="flex min-w-0 items-center gap-3 text-left">
        <BookCover book={book.book} w={160} className="h-16 w-16" />
        <div className="min-w-0">
          <div className="font-display truncate text-xl">{book.book.title}</div>
          <div className="truncate text-sm text-fg-2">{book.book.author}</div>
          <div className="truncate text-xs">
            {ch && <span className="text-brand">{ch.title} · </span>}
            <span className="text-fg-3">
              <BookTimeLeft />
            </span>
          </div>
        </div>
      </button>
      {/* Controls and the chapter's slider only: the chapter and time left are on the left, the speed on the right */}
      <div className="flex w-[min(40vw,520px)] flex-col items-center gap-1.5">
        <BookControls />
        <BookScrubber compact />
      </div>
      <PlayerPopups.Provider value>
        <div className="flex min-w-0 items-center justify-end gap-2">
          <SpeedButton icon />
          <SleepButton icon />
          <BookmarkButton icon />
          <VolumeControl className="hidden 2xl:flex" />
        </div>
      </PlayerPopups.Provider>
    </div>
  )
}

export function TransportBar() {
  const isBook = usePlayer((s) => !!s.book)
  if (isBook) return <BookTransportBar />
  return <MusicTransportBar />
}

function MusicTransportBar() {
  const cur = usePlayer((s) => s.current)
  const [eq, setEq] = useState(false)
  const openPlayer = useOpenPlayer()
  return (
    <div className="relative z-20 grid h-[88px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 border-t border-line bg-surface/90 px-4 backdrop-blur-xl">
      <button type="button" onClick={() => cur && openPlayer()} className="flex min-w-0 items-center gap-3 text-left">
        <Cover thumb={cur?.thumb} size={160} className="h-14 w-14 rounded-lg" />
        <div className="min-w-0">
          <NowPlayingMeta />
          {cur && <div className="truncate text-[11px] text-fg-3">{qualityLabel(cur)}</div>}
        </div>
      </button>
      <div className="flex w-[min(44vw,560px)] flex-col items-center gap-1">
        <Controls />
        <Scrubber />
      </div>
      <div className="flex items-center justify-end gap-2">
        <Visualizer className="hidden h-9 w-40 xl:block" bars={28} />
        <HostRoomButton />
        <IconButton label="Equalizer" active={eq} onClick={() => setEq((e) => !e)} size="sm">
          <SlidersHorizontal className="h-4 w-4" />
        </IconButton>
        <VolumeControl />
      </div>
      {eq && (
        <div className="absolute bottom-full right-4 mb-2">
          <EqPanel onClose={() => setEq(false)} />
        </div>
      )}
    </div>
  )
}

/** Hosting: the room slides out from the player bar. */
function HostRoomButton() {
  const room = useRoom((s) => (s.role === 'host' ? s.room : null))
  const [open, setOpen] = useState(false)
  if (!room) return null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="touch-lg font-display flex items-center gap-1.5 rounded-full border border-brand/50 px-3 py-1.5 text-sm text-brand hover:bg-brand/10">
        <JukeboxIcon className="h-4 w-4" /> Room
        {!!room.requests.length && <span className="rounded-full bg-brand px-1.5 text-xs font-bold text-black tabular-nums">{room.requests.length}</span>}
      </button>
      <RoomDrawer open={open} onClose={() => setOpen(false)} />
    </>
  )
}

/** The thin line along the mini player's bottom edge: the one part of it that updates with the position. */
function MiniProgress({ chapter, className }: { chapter: Chapter | null; className: string }) {
  const pos = usePlayer((s) => s.position)
  const dur = usePlayer((s) => s.duration)
  const pct = chapter?.duration ? Math.min(100, ((pos - chapter.start) / chapter.duration) * 100) : dur ? (pos / dur) * 100 : 0
  return (
    <div className="absolute inset-x-0 bottom-0 h-0.5 bg-line">
      <div className={cx('h-full', className)} style={{ width: `${pct}%` }} />
    </div>
  )
}

function MiniFrame({ art, title, sub, buttons, progress }: { art: ReactNode; title: string; sub: string; buttons: ReactNode; progress: ReactNode }) {
  return (
    <div className="relative mx-2 mb-1 overflow-hidden rounded-2xl border border-line bg-elevated/95 shadow-xl backdrop-blur-xl">
      <div className="flex items-center gap-3 p-2">
        <Link to="/now" className="flex min-w-0 flex-1 items-center gap-3">
          {art}
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{title}</div>
            <div className="truncate text-xs text-fg-2">{sub}</div>
          </div>
        </Link>
        {buttons}
      </div>
      {progress}
    </div>
  )
}

/** Phone mini player above the tab bar. */
export function MiniPlayer() {
  const cur = usePlayer((s) => s.current)
  const playing = usePlayer((s) => s.playing)
  const toggle = usePlayer((s) => s.toggle)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const book = usePlayer((s) => s.book)
  const skipBy = usePlayer((s) => s.skipBy)
  const ch = useCurrentChapter()
  if (!cur) return null
  const playPause = (
    <IconButton label={playing ? 'Pause' : 'Play'} onClick={toggle} className="text-fg">
      {playing ? <Pause className="h-6 w-6 fill-current" /> : <Play className="h-6 w-6 fill-current" />}
    </IconButton>
  )
  if (book) {
    return (
      <MiniFrame
        art={<BookCover book={book.book} w={120} className="h-11 w-11" />}
        title={book.book.title}
        sub={ch?.title ?? book.book.author}
        buttons={
          <>
            <IconButton label="Back 15 seconds" onClick={() => skipBy(-15)} className="text-fg">
              <RotateCcw className="h-5 w-5" />
            </IconButton>
            {playPause}
          </>
        }
        progress={<MiniProgress chapter={ch} className="bg-brand" />}
      />
    )
  }
  return (
    <MiniFrame
      art={<Cover thumb={cur.thumb} size={120} className="h-11 w-11 rounded-lg" />}
      title={cur.title}
      sub={`${cur.requestedBy ? `${cur.requestedBy.username} · ` : ''}${cur.artist}`}
      buttons={
        <>
          <IconButton label="Previous" onClick={prev} className="text-fg">
            <SkipBack className="h-5 w-5 fill-current" />
          </IconButton>
          {playPause}
          <IconButton label="Next" onClick={next} className="text-fg">
            <SkipForward className="h-5 w-5 fill-current" />
          </IconButton>
        </>
      }
      progress={<MiniProgress chapter={null} className="bg-amb" />}
    />
  )
}
