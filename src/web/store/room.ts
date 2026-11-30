// WebSocket client for the multi-room jukebox. One socket per tab; that
// socket is in at most one room, as host or guest.
import { create } from 'zustand'
import { wsUrl } from '../lib/format'
import type { ClientMessage, GuestInfo, Person, RoomControl, RoomState, RoomSummary, ServerMessage, SkipTarget, Track } from '@/shared/types'
import type { GuestPassInfo } from '../lib/api'
import { useSettings } from './settings'
import { toast } from './toast'

interface RoomStore {
  connected: boolean
  me: Person | null
  rooms: RoomSummary[]
  room: RoomState | null
  role: 'host' | 'guest' | null
  /** This device is a name-only guest (no Plex sign-in) */
  guest: GuestPassInfo | null
  /** Host: people waiting to be let in / let in by name */
  pendingGuests: GuestInfo[]
  approvedGuests: GuestInfo[]
  decideGuest: (guestId: string, approve: boolean) => void
  /** The room you were a guest in just ended (the room page says so, and offers to save what played) */
  ended: { code: string; name: string; historyId?: string } | null
  /** You were removed from this room: just happened, asking the host, or the host said no */
  rejoin: { code: string; status: 'booted' | 'waiting' | 'refused' } | null
  /** Host: remove a signed-in guest (coming back asks the host) */
  kickMember: (username: string) => void
  kickGuest: (guestId: string) => void
  connect: () => void
  host: (name: string) => void
  join: (code: string) => void
  leave: () => void
  closeRoom: () => void
  request: (code: string, track: Track) => void
  vote: (requestId: string) => void
  /** Vote to skip (again to take the vote back) */
  skipVote: (target: SkipTarget) => void
  /** Host: make someone a co-host, or take it back */
  setCohost: (username: string, on: boolean) => void
  /** Co-host: work the host's player */
  control: (action: RoomControl, trackId?: string) => void
  remove: (requestId: string) => void
  send: (m: ClientMessage) => void
}

/** Host: the room voted to skip something on this player (detail: the SkipTarget). The player store acts on it. */
export const ROOM_SKIP = 'llamaamp:room-skip'
/** Host: a co-host pressed a control (detail: { action, trackId }). The player store acts on it. */
export const ROOM_CONTROL = 'llamaamp:room-control'

let ws: WebSocket | null = null
let backoff = 1000
let wantJoin: string | null = null

export const useRoom = create<RoomStore>((set, get) => ({
  connected: false,
  me: null,
  rooms: [],
  room: null,
  role: null,
  guest: null,
  pendingGuests: [],
  approvedGuests: [],
  rejoin: null,
  ended: null,
  decideGuest: (guestId, approve) => {
    get().send({ t: 'guest-decision', guestId, approve })
    set((s) => ({ pendingGuests: s.pendingGuests.filter((g) => g.id !== guestId) }))
  },
  kickGuest: (guestId) => get().send({ t: 'guest-kick', guestId }),
  kickMember: (username) => get().send({ t: 'member-kick', username }),

  send: (m) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m))
  },

  connect: () => {
    if (ws && ws.readyState <= WebSocket.OPEN) return
    ws = new WebSocket(wsUrl('/ws'))
    ws.onopen = () => {
      backoff = 1000
      set({ connected: true })
      if (get().guest) return // name-only guests are placed in their room by the server
      const { hostedRoom, roomName } = useSettings.getState()
      if (hostedRoom) get().send({ t: 'host', name: roomName, code: hostedRoom })
      else if (wantJoin) get().send({ t: 'join', code: wantJoin })
    }
    ws.onclose = () => {
      set({ connected: false })
      ws = null
      const g = get().guest
      if (g && (g.status === 'denied' || g.status === 'closed')) return
      setTimeout(() => get().connect(), backoff)
      backoff = Math.min(backoff * 2, 15000)
    }
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data) as ServerMessage
      switch (m.t) {
        case 'hello':
          set({ me: m.user })
          break
        case 'rooms':
          set({ rooms: m.rooms })
          break
        case 'hosted':
          useSettings.getState().set({ hostedRoom: m.code })
          set({ role: 'host' })
          break
        case 'room':
          set((s) => ({ rejoin: null, room: m.state, role: s.role ?? (m.state.host.username === s.me?.username && useSettings.getState().hostedRoom === m.state.code ? 'host' : 'guest') }))
          break
        case 'booted':
          // Stays out until they choose to ask (the room page would otherwise rejoin by itself)
          wantJoin = null
          useSettings.getState().set({ lastRoom: null })
          set({ room: null, role: null, rejoin: { code: m.code, status: 'booted' } })
          break
        case 'rejoin':
          if (m.status === 'closed') set({ rejoin: null })
          else set({ rejoin: { code: m.code, status: m.status } })
          break
        case 'room-closed':
          if (get().room?.code === m.code) {
            set({ pendingGuests: [], approvedGuests: [] })
            const r = get().room
            const why = m.reason === 'idle' ? 'after 2 hours with nothing playing' : m.reason === 'expired' ? 'because nobody kept it open' : null
            if (why && r && get().role !== 'guest') toast(`${r.name} closed ${why}`, 'info')
            if (get().role === 'guest' && r) {
              toast(why ? `${r.name} closed ${why}` : `The host ended ${r.name}`, 'info')
              set({ ended: { code: r.code, name: r.name, historyId: r.historyId } })
            }
            if (useSettings.getState().hostedRoom === m.code) useSettings.getState().set({ hostedRoom: null })
            set({ room: null, role: null })
            wantJoin = null
          }
          break
        case 'guests':
          if (m.pending.length > get().pendingGuests.length) navigator.vibrate?.(80)
          set({ pendingGuests: m.pending, approvedGuests: m.approved })
          break
        case 'guest-status':
          set({ guest: { status: m.status, code: m.code, name: m.name }, ...(m.status === 'approved' ? { role: 'guest' as const } : { room: null, role: null }) })
          break
        case 'toast':
          toast(m.message, m.kind)
          break
        case 'error':
          toast(m.message, 'error')
          break
        case 'skip':
          window.dispatchEvent(new CustomEvent(ROOM_SKIP, { detail: m.target }))
          break
        case 'control':
          window.dispatchEvent(new CustomEvent(ROOM_CONTROL, { detail: { action: m.action, trackId: m.trackId } }))
          break
      }
    }
  },

  host: (name) => {
    useSettings.getState().set({ roomName: name })
    wantJoin = null
    set({ role: 'host' })
    get().send({ t: 'host', name, code: useSettings.getState().hostedRoom ?? undefined })
  },
  join: (code) => {
    const c = code.toUpperCase()
    set({ ended: null })
    wantJoin = c
    useSettings.getState().set({ lastRoom: c })
    if (get().room?.code !== c) set({ role: 'guest' })
    get().send({ t: 'join', code: c })
  },
  leave: () => {
    wantJoin = null
    get().send({ t: 'leave' })
    set({ room: null, role: null })
  },
  closeRoom: () => {
    get().send({ t: 'close-room' })
    useSettings.getState().set({ hostedRoom: null })
    set({ room: null, role: null })
  },
  request: (code, track) => get().send({ t: 'request', code, track }),
  vote: (requestId) => {
    const code = get().room?.code
    if (code) get().send({ t: 'vote', code, requestId })
  },
  setCohost: (username, on) => get().send({ t: 'cohost', username, on }),
  control: (action, trackId) => get().send({ t: 'control', action, trackId }),
  skipVote: (target) => {
    const code = get().room?.code
    if (code) get().send({ t: 'skip-vote', code, target })
  },
  remove: (requestId) => {
    const code = get().room?.code
    if (code) get().send({ t: 'remove', code, requestId })
  },
}))

/** The room this device hosts (selector: `useRoom(hostedRoom)` or `hostedRoom(useRoom.getState())`). */
export const hostedRoom = (s: Pick<RoomStore, 'role' | 'room'>) => (s.role === 'host' ? s.room : null)

/** The name this device goes by in rooms: your Plex username, or the name you joined with. */
export const myRoomName = (s: Pick<RoomStore, 'me' | 'guest'>) => s.me?.username ?? s.guest?.name

/** Runs the room: its host, or a guest the host made co-host (selector: `useRoom(canRunRoom)`). */
export const canRunRoom = (s: Pick<RoomStore, 'role' | 'room' | 'me' | 'guest'>) => {
  if (!s.room) return false
  if (s.role === 'host') return true
  const name = myRoomName(s)
  return !!name && !!s.room.cohosts?.includes(name)
}
