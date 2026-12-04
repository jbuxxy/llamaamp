import { ChevronDown, ListMusic, SlidersHorizontal } from 'lucide-react'
import { Navigate } from 'react-router-dom'
import { useDriving } from '../lib/driving'
import { isTesla } from '../lib/format'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AmbientSplit } from '../components/Ambient'
import { EqPanel } from '../components/EqPanel'
import { PlayerLayout } from '../components/PlayerLayout'
import { DjPill } from '../components/Room'
import { QueuePanel } from '../components/QueuePanel'
import { RoomDrawer, useGuestRoom } from '../components/RoomPlayer'
import { Controls, NowPlayingMeta, Scrubber, TrackLines, VolumeControl } from '../components/Transport'
import { Cover, IconButton, Marquee, Modal } from '../components/ui'
import { qualityLabel } from '../lib/format'
import { PlayerPopups, useLayout } from '../lib/hooks'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { BookNowPlaying } from './Books'

// The player: popups opened on it fade away when left alone (useIdleClose)
export function NowPlayingPage() {
  return (
    <PlayerPopups.Provider value>
      <NowPlaying />
    </PlayerPopups.Provider>
  )
}

function NowPlaying() {
  const isBook = usePlayer((s) => !!s.book)
  // A guest's player is the room
  const guestRoom = useGuestRoom()
  if (guestRoom) return <Navigate to={`/room/${guestRoom.code}`} replace />
  // No full player on the move: you stepped out of Drive while driving, so it's the compact bar until you park
  const driving = useDriving()
  if (isTesla() && driving) return <Navigate to="/" replace />
  if (isBook) return <BookNowPlaying />
  return <MusicNowPlaying />
}

function MusicNowPlaying() {
  const layout = useLayout()
  return layout === 'mobile-portrait' ? <PhoneNowPlaying /> : <WideNowPlaying />
}

/** Queue, as an icon with a count badge; the queue pops up over the player. Hosting, it's the room's queue
 *  and slides out with the whole room. */
function QueueButton() {
  const [open, setOpen] = useState(false)
  const hosting = useRoom((s) => s.role === 'host' && !!s.room)
  const hostReqs = useRoom((s) => (s.role === 'host' ? (s.room?.requests.length ?? null) : null))
  const count = usePlayer((s) => (hostReqs ?? s.localRequests.length) + Math.max(0, s.order.length - s.orderPos - 1))
  return (
    <>
      <button type="button" aria-label="Queue" title="Queue" onClick={() => setOpen(true)} className="touch-lg relative grid h-11 w-11 place-items-center rounded-full text-fg-2 hover:bg-elevated hover:text-fg">
        <ListMusic className="h-5 w-5" />
        {!!count && (
          <span className="absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-brand px-1 text-center text-[10px] font-bold leading-[18px] text-black tabular-nums">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
      {hosting ? (
        <RoomDrawer open={open} onClose={() => setOpen(false)} />
      ) : (
        <Modal open={open} onClose={() => setOpen(false)} className="max-w-xl p-4 pt-14 sm:p-6 sm:pt-14">
          <QueuePanel limit={50} />
        </Modal>
      )}
    </>
  )
}

/** Equalizer button; the EQ opens as a sheet over the player. */
function EqButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton label="Equalizer" active={open} onClick={() => setOpen(true)}>
        <SlidersHorizontal className="h-5 w-5" />
      </IconButton>
      {/* The modal has its own ×, so the panel doesn't add a second (pt-14 leaves room for it) */}
      <Modal open={open} onClose={() => setOpen(false)} className="max-w-xl p-4 pt-14">
        <EqPanel inline />
      </Modal>
    </>
  )
}

/** Desktop, Tesla, phone sideways: the same layout as Drive, without Drive's visualizer and llama. */
function WideNowPlaying() {
  const cur = usePlayer((s) => s.current)
  return (
    <PlayerLayout
      full
      title={cur ? <Marquee key={cur.id}>{cur.title}</Marquee> : <span className="text-fg-2">Nothing Playing</span>}
      cover={<Cover thumb={cur?.thumb} size={900} className="aspect-square w-full rounded-3xl short:rounded-2xl" glow fade />}
    >
      <div className="@min-[1200px]:[zoom:1.25]">
        <TrackLines />
        {cur && <div className="mt-3 text-sm text-fg-3 short:hidden">{qualityLabel(cur)}</div>}
      </div>
      <div className="mt-auto flex flex-col gap-3 pt-3 short:gap-1">
        <Scrubber big />
        <div className="@min-[1200px]:[zoom:1.35]">
          <Controls size="lg" />
        </div>
        <div className="flex items-center justify-between gap-2">
          <QueueButton />
          <EqButton />
          <AmbientSplit />
          <VolumeControl className="min-w-0 max-w-[220px] flex-1 [&_input]:w-full [&_input]:min-w-0" />
        </div>
      </div>
    </PlayerLayout>
  )
}

/** Phones held upright. */
function PhoneNowPlaying() {
  const cur = usePlayer((s) => s.current)
  const contextTitle = usePlayer((s) => s.contextTitle)
  const nav = useNavigate()
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-5 pb-4">
      <div className="flex items-center justify-between py-2">
        <IconButton label="Close" onClick={() => nav(-1)}>
          <ChevronDown className="h-7 w-7" />
        </IconButton>
        <div className="font-display min-w-0 flex-1 truncate px-2 text-center text-base text-fg-3">{contextTitle || 'Now Playing'}</div>
        {/* DJ here rather than the glow controls: phones get those in Settings (and Drive) */}
        <div className="flex items-center gap-1">
          <DjPill compact />
          <QueueButton />
          <EqButton />
        </div>
      </div>
      {/* The art gets whatever height is left after the controls (a size container), so the player never scrolls */}
      <div className="grid min-h-0 flex-1 place-items-center py-2 [container-type:size]">
        <Cover thumb={cur?.thumb} size={900} className="cq-hide-short aspect-square w-[min(100cqw,100cqh,420px)] rounded-3xl" glow fade />
      </div>
      <div className="w-full shrink-0 space-y-4 pt-2">
        <NowPlayingMeta star />
        {cur && <div className="text-xs text-fg-3">{qualityLabel(cur)}</div>}
        <Scrubber />
        <Controls size="lg" />
      </div>
    </div>
  )
}
