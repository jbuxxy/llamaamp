// "Listen along": a signed-in guest's device plays what the room is playing,
// kept in step with the host. Each room update carries the server's clock
// (serverNow) next to the host's last position (updatedAt), so the target
// position is: position + (serverNow − updatedAt) + time since we received it.
// No clock comparison between devices is needed.
import { create } from 'zustand'
import { engine } from '../audio/engine'
import { usePlayer } from './player'
import { useRoom } from './room'
import { toast } from './toast'

const DRIFT_MS = 1500 // re-seek when we're further out than this

interface ListenStore {
  on: boolean
  /** Silent on this device; it keeps following the host, so unmuting lands right where the room is */
  muted: boolean
  set: (on: boolean) => void
}

// The host runs the music: while following, this device's one control is mute (see usePlayer.follow)
const follow = {
  toggle: () => {
    const muted = !useListen.getState().muted
    useListen.setState({ muted })
    engine.setMuted('listen', muted)
    engine.ensureContext() // inside the tap
  },
}

export const useListen = create<ListenStore>((set) => ({
  on: false,
  muted: false,
  set: (on) => {
    set({ on, muted: false })
    engine.setMuted('listen', false)
    usePlayer.setState({ follow: on ? follow : null })
    if (on) {
      engine.ensureContext() // inside the tap: allowed to start audio
      sync()
    } else engine.pause()
  },
}))

let receivedAt = 0

function target(): number {
  const r = useRoom.getState().room
  if (!r) return 0
  const since = r.paused ? 0 : (r.serverNow ?? r.updatedAt) - r.updatedAt + (performance.now() - receivedAt)
  return Math.max(0, Math.min(r.position + since, (r.nowPlaying?.duration ?? Number.POSITIVE_INFINITY) - 250))
}

function sync() {
  const { on } = useListen.getState()
  const { room, role } = useRoom.getState()
  if (!on) return
  if (role !== 'guest' || !room) {
    useListen.getState().set(false)
    return
  }
  const np = room.nowPlaying
  const p = usePlayer.getState()
  if (!np) {
    if (p.playing) engine.pause()
    return
  }
  if (p.current?.id !== np.id || p.book) {
    p.listenAlong(np, `Listening along · ${room.name}`, target(), !room.paused)
    return
  }
  if (room.paused) {
    if (p.playing) engine.pause()
    return
  }
  if (!p.playing) void engine.toggle()
  if (Math.abs(engine.positionMs - target()) > DRIFT_MS) engine.seek(target())
}

// Every room update, plus a gentle drift check while listening
useRoom.subscribe((s, prev) => {
  if (s.room !== prev.room) receivedAt = performance.now()
  if (useListen.getState().on && (s.room !== prev.room || s.role !== prev.role)) sync()
})
setInterval(() => useListen.getState().on && sync(), 3000)

// Leaving the room ends listen-along
useRoom.subscribe((s, prev) => {
  if (prev.room && !s.room && useListen.getState().on) {
    useListen.setState({ on: false, muted: false })
    engine.setMuted('listen', false)
    usePlayer.setState({ follow: null })
    engine.pause()
    toast('Stopped listening along', 'info')
  }
})

// Joining as a guest stops your own music (your players are hidden until you leave)
useRoom.subscribe((s, prev) => {
  const nowGuest = s.role === 'guest' && !!s.room
  const wasGuest = prev.role === 'guest' && !!prev.room
  if (nowGuest && !wasGuest && !useListen.getState().on && usePlayer.getState().playing) engine.pause()
})
