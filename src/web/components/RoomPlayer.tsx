// A jukebox room in the app's player spots.
// - Guests: while you're in someone's room the app is about the room, so every player spot (phone mini player,
//   desktop transport bar, landscape side column) shows what the ROOM is playing, with a skip vote and, when
//   listening along, mute. Tapping it opens the room. Your own player comes back when you leave.
// - Hosts keep their player and get the room as a slide-out from it (RoomDrawer, or Drive's own sheet).
import { DoorOpen, QrCode, Volume2, VolumeX, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import type { RoomState } from '@/shared/types'
import { useDriving } from '../lib/driving'
import { fmtTime } from '../lib/format'
import { RoomBody, RoomNowControls, useLivePosition } from '../pages/Rooms'
import { useListen } from '../store/listen'
import { usePlayer } from '../store/player'
import { canRunRoom, hostedRoom, useRoom } from '../store/room'
import { RoomPeopleButton } from './People'
import { SkipVoteButton } from './QueuePanel'
import { HostPanel } from './Room'
import { Cover, cx, IconButton, Modal } from './ui'

/** The room you're a guest in (null when you're not in one, or you're its host). */
export const useGuestRoom = () => useRoom((s) => (s.role === 'guest' ? s.room : null))

function RoomProgress({ st, className }: { st: RoomState; className?: string }) {
  const np = st.nowPlaying
  const pos = useLivePosition(st.position, st.updatedAt, st.paused, np?.duration ?? 0)
  return (
    <div className={cx('h-full bg-amb transition-[width] duration-1000 ease-linear', className)} style={{ width: `${np?.duration ? (pos / np.duration) * 100 : 0}%` }} />
  )
}

/** Mute this device while listening along (it keeps following the host). */
export function MuteButton() {
  const on = useListen((s) => s.on)
  const muted = useListen((s) => s.muted)
  const toggle = usePlayer((s) => s.toggle)
  if (!on) return null
  return (
    <IconButton label={muted ? 'Unmute' : 'Mute'} onClick={toggle} active={muted} className="text-fg">
      {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
    </IconButton>
  )
}

/** A guest's player spot: the room's song. `mini` sits above the phone tab bar, `bar` along the bottom of wide
 *  screens, `column` in the landscape side column. */
export function RoomNowBar({ st, variant }: { st: RoomState; variant: 'mini' | 'bar' | 'column' }) {
  const np = st.nowPlaying
  const listening = useListen((s) => s.on)
  // A co-host's player spot gets the host's controls instead of a vote
  const mod = useRoom(canRunRoom)
  const to = `/room/${st.code}`
  const sub = np ? `${np.artist} · ${st.name}` : `${st.name} · waiting for the first song`
  const art = (cls: string, size: number) => <Cover thumb={np?.thumb} size={size} room={st.code} className={cls} />
  const actions = (
    <>
      <MuteButton />
      {np && (mod ? <RoomNowControls st={st} small /> : <SkipVoteButton target={`now:${np.id}`} />)}
    </>
  )
  if (variant === 'column')
    return (
      <div className="flex w-full flex-col items-center gap-2">
        <Link to={to} className="w-[min(100%,42dvh)]">
          {art('aspect-square w-full rounded-xl', 400)}
        </Link>
        <Link to={to} className="w-full min-w-0 text-center">
          <div className="font-display truncate text-xl">{np?.title ?? 'Nothing Yet'}</div>
          <div className="truncate text-sm text-fg-2">{sub}</div>
        </Link>
        <div className="h-1 w-full overflow-hidden rounded-full bg-line">
          <RoomProgress st={st} />
        </div>
        <div className="flex items-center gap-2">{actions}</div>
      </div>
    )
  if (variant === 'bar')
    return (
      <div className="relative z-20 flex h-[88px] items-center gap-4 border-t border-line bg-surface/90 px-4 backdrop-blur-xl">
        <Link to={to} className="flex min-w-0 flex-1 items-center gap-3">
          {art('h-14 w-14 rounded-lg', 160)}
          <div className="min-w-0">
            <div className="font-display flex items-center gap-1.5 text-xs text-brand">
              <span className="h-1.5 w-1.5 rounded-full bg-brand" /> {listening ? 'Listening Along' : 'Room Playing'}
            </div>
            <div className="font-display truncate text-xl">{np?.title ?? 'Nothing Yet'}</div>
            <div className="truncate text-sm text-fg-2">{sub}</div>
          </div>
        </Link>
        <div className="hidden w-[min(30vw,360px)] items-center gap-2 text-[11px] tabular-nums text-fg-3 md:flex">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-line">
            <RoomProgress st={st} />
          </div>
          {np && fmtTime(np.duration)}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <Link to={to} className="touch-lg font-display flex items-center gap-1.5 rounded-full border border-brand/50 px-4 py-2 text-brand hover:bg-brand/10">
            <DoorOpen className="h-4 w-4" /> Room
          </Link>
        </div>
      </div>
    )
  return (
    <div className="relative mx-2 mb-1 overflow-hidden rounded-2xl border border-brand/40 bg-elevated/95 shadow-xl backdrop-blur-xl">
      <div className="flex items-center gap-3 p-2">
        <Link to={to} className="flex min-w-0 flex-1 items-center gap-3">
          {art('h-11 w-11 rounded-lg', 120)}
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{np?.title ?? 'Nothing Yet'}</div>
            <div className="truncate text-xs text-fg-2">{sub}</div>
          </div>
        </Link>
        {actions}
      </div>
      <div className="absolute inset-x-0 bottom-0 h-0.5">
        <RoomProgress st={st} />
      </div>
    </div>
  )
}

/** The host's room, as it sits in a player's slide-out: who's here, invite, then the room itself. */
export function RoomPanel({ big = false }: { big?: boolean }) {
  const room = useRoom((s) => hostedRoom(s))
  const driving = useDriving()
  const [invite, setInvite] = useState(false)
  if (!room) return null
  return (
    <div className={cx('space-y-5', big && 'text-lg')}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-display text-sm text-brand">Live · {room.code}</div>
          <div className="font-display truncate text-3xl">{room.name}</div>
        </div>
        <RoomPeopleButton host={room.host} guests={room.guests} cohosts={room.cohosts} canGrant />
        <button type="button" onClick={() => setInvite(true)} className="touch-lg font-display flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-fg-2 hover:text-fg">
          <QrCode className="h-4 w-4" /> Invite
        </button>
      </div>
      {/* No typing while the car is moving */}
      <RoomBody st={room} code={room.code} live hosting mod nameGuest={false} compact search={!driving} />
      <Modal open={invite} onClose={() => setInvite(false)}>
        <HostPanel onClose={() => setInvite(false)} />
      </Modal>
    </div>
  )
}

/** A slide-out from the right with the host's room (phones get it full width). */
export function RoomDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 320, damping: 34 }}
            className="safe-t safe-b absolute inset-y-0 right-0 flex w-full max-w-lg flex-col border-l border-line bg-canvas/95 shadow-2xl backdrop-blur-xl"
          >
            <div className="flex justify-end px-3 pt-3">
              <IconButton label="Close" onClick={onClose}>
                <X className="h-6 w-6" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">
              <RoomPanel />
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
