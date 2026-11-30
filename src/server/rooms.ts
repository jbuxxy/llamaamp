// Multi-room jukebox state. The server is the authority for the guest request
// queue; the host's browser is the authority for playback and tells the room
// what's on deck. Broadcasts go over Bun's built-in WebSocket pub/sub.
import { displayThumb } from './profiles'
import type { Server, ServerWebSocket } from 'bun'
import { skipsNeeded, sortRequests } from '../shared/queue'
import type {
  ClientMessage,
  Person,
  QueueItem,
  QueueRequest,
  RoomState,
  RoomSummary,
  ServerMessage,
  SkipTarget,
  Track,
} from '../shared/types'
import { dropGuest, dropRoomGuests, findGuest, type GuestPass, roomGuests, saveGuest } from './guests'
import { db, type Query } from './db'
import { type Session, sessionById } from './sessions'

export interface SocketData {
  connId: string
  session: Session | null
  /** app sockets: the room this socket is in (as host or guest) */
  room?: string
  role?: 'host' | 'guest'
  /** name-only guest (no Plex session) */
  guest?: GuestPass
}
export type WS = ServerWebSocket<SocketData>

interface Room {
  code: string
  name: string
  hostAccountId: number
  host: Person
  hostConn: string | null
  guests: Map<string, Person & { accountId: number }>
  /** Plex accounts the host removed: coming back asks the host */
  booted?: number[]
  /** ...and those the host then said no to: refused until this room closes */
  refused?: number[]
  requests: QueueRequest[]
  nowPlaying: QueueItem | null
  paused: boolean
  position: number
  updatedAt: number
  upcoming: Track[]
  closeTimer: ReturnType<typeof setTimeout> | null
  createdAt: number
  /** The host's session: guests search and fetch art through the host's library */
  hostSession: Session
  /** jukebox_sessions row recording what plays */
  historyId: string
  lastPlayedId: string | null
  /** Last lobby summary sent, so idle host heartbeats don't re-broadcast the lobby */
  lobbyKey: string
  /** Votes to skip: target → usernames (missing in rooms saved before skip votes) */
  skips?: Partial<Record<SkipTarget, string[]>>
  /** Usernames the host made co-hosts */
  cohosts?: string[]
  /** Last time music played or a guest did something (missing in rooms saved before this) */
  activeAt?: number
  /** When the host is next asked to keep the room open (missing in rooms saved before this) */
  checkAt?: number
  /** The room closes at this time unless the host (or a co-host) keeps it open */
  closesAt?: number
}

const HOST_GRACE_MS = 15 * 60 * 1000
/** A room with nothing playing and nobody doing anything this long closes, even with the host's tab open */
const IDLE_CLOSE_MS = 2 * 3600_000
/** Music keeps playing on its own (DJ), so a room left running also asks the host to keep it open:
 *  first after FIRST_CHECK_MS, then EXTEND_MS after each yes. No answer in ANSWER_MS closes it. */
const FIRST_CHECK_MS = 8 * 3600_000
const EXTEND_MS = 2 * 3600_000
const ANSWER_MS = 15 * 60_000
const MAX_PENDING_PER_GUEST = 5
const MAX_QUEUE = 150
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

const rooms = new Map<string, Room>()
let server: Server<SocketData> | null = null

export function bindServer(s: Server<SocketData>) {
  server = s
}

// ---------- jukebox history: every track a room actually played ----------
// (Tables in db.ts. Signed-in guests who were in a room are jukebox_members: it shows in their history too, and they
// can save it as their own playlist.) The live room never waits on these writes: they go in the background, in order.

/** How many past rooms each host keeps. */
export const JUKEBOX_HISTORY_ROOMS = 10

/** Drop a host's rooms beyond the newest few, and any that never played anything. Rooms still open are left alone. */
async function pruneJukeboxHistory(accountId: number) {
  await db.flush() // (the first play, just recorded)
  const old = await db.all<{ id: string }>(
    `SELECT id FROM jukebox_sessions WHERE hostAccountId = ?1 AND id NOT IN (
       SELECT s.id FROM jukebox_sessions s WHERE s.hostAccountId = ?1 AND EXISTS (SELECT 1 FROM jukebox_plays p WHERE p.sessionId = s.id)
       ORDER BY s.startedAt DESC LIMIT ?2)`,
    accountId,
    JUKEBOX_HISTORY_ROOMS,
  )
  await db.tx(async (q) => {
    for (const { id } of old) {
      if (isLiveHistory(id)) continue
      await dropJukeboxSession(id, q)
    }
  })
}

/** Remove a past room and everything recorded about it. */
export async function dropJukeboxSession(id: string, q: Query = db) {
  await q.run('DELETE FROM jukebox_plays WHERE sessionId = ?', id)
  await q.run('DELETE FROM jukebox_members WHERE sessionId = ?', id)
  await q.run('DELETE FROM jukebox_sessions WHERE id = ?', id)
}

function recordPlay(r: Room, item: QueueItem) {
  if (item.id === r.lastPlayedId) return
  const firstPlay = r.lastPlayedId === null
  r.lastPlayedId = item.id
  const { requestId: _req, requestedBy, ...track } = item
  db.later(
    'INSERT INTO jukebox_plays (sessionId, playedAt, trackId, track, requestedBy) VALUES (?, ?, ?, ?, ?)',
    r.historyId,
    Date.now(),
    item.id,
    JSON.stringify(track),
    requestedBy ? JSON.stringify(requestedBy) : null,
  )
  // A room joins the history with its first song, so that's when the oldest one drops off
  if (firstPlay) pruneJukeboxHistory(r.hostAccountId).catch((e) => console.warn(`[rooms] couldn't prune history: ${(e as Error).message}`))
}

/** What a room has played (newest first) to suggest from, and everything it shouldn't suggest again. */
export async function roomSeeds(code: string): Promise<{ seeds: string[]; exclude: Set<string> } | null> {
  const r = rooms.get(code.toUpperCase())
  if (!r) return null
  await db.flush()
  const played = (await db.all<{ trackId: string }>('SELECT trackId FROM jukebox_plays WHERE sessionId = ? ORDER BY playedAt DESC LIMIT 200', r.historyId)).map((x) => x.trackId)
  const now = r.nowPlaying ? [r.nowPlaying.id] : []
  return {
    seeds: [...new Set([...now, ...played])].slice(0, 5),
    exclude: new Set([...now, ...played, ...r.requests.map((q) => q.track.id), ...r.upcoming.map((t) => t.id)]),
  }
}

export const isLiveHistory = (historyId: string) => [...rooms.values()].some((r) => r.historyId === historyId)

const person = (s: Session): Person => ({ username: s.username, thumb: displayThumb(s) })
/** A name-only guest's picture: their own goat, drawn from their id */
const guestThumb = (g: { id: string }) => `/avatars/guest/${g.id}.svg`
/** Prompt id for a removed Plex guest asking to come back */
const REJOIN_ID = 'rejoin-'
/** accountId used for name-only guests in the room's guest map */
const GUEST_ACCOUNT = -1

/** Who is acting on a socket: a signed-in Plex user, or an approved name-only guest. */
function actorOf(ws: WS): { username: string; accountId: number; person: Person } | null {
  const s = ws.data.session
  if (s) return { username: s.username, accountId: s.accountId, person: person(s) }
  const g = ws.data.guest
  if (g?.status === 'approved') return { username: g.name, accountId: GUEST_ACCOUNT, person: { username: g.name, thumb: guestThumb(g), guest: true } }
  return null
}

// ---------- name-only guests ----------
const guestSockets = new Map<string, Set<WS>>() // pass id → sockets
/** Signed-in guests' sockets, so the host can remove them */
const memberSockets = new Map<string, WS>() // connId → socket
/** Every guest's socket in a room (signed-in or by name), so co-host rights can reach them */
const roomConns = new Map<string, WS>() // connId → socket

/** The host, or a co-host: allowed to run the room. */
const isMod = (r: Room, a: { username: string; accountId: number }) => (a.accountId === r.hostAccountId && a.accountId !== GUEST_ACCOUNT) || !!r.cohosts?.includes(a.username)

/** The room this socket is in, when it may run it (host or co-host). */
function modRoom(ws: WS, a: { username: string; accountId: number }): Room | undefined {
  const r = ws.data.room ? rooms.get(ws.data.room) : undefined
  return r && isMod(r, a) ? r : undefined
}

/** Co-hosts hear what the host's controls hear (who's waiting, skip votes) on their own topic. */
function syncCohost(ws: WS, r: Room, username: string) {
  if (r.cohosts?.includes(username)) {
    ws.subscribe(`mods:${r.code}`)
    publishGuestList(r.code)
  } else ws.unsubscribe(`mods:${r.code}`)
}
/** Removed Plex guests asking to come back: room code → account → the prompt, and their waiting sockets */
const rejoinAsks = new Map<string, Map<number, { info: ReturnType<typeof info>; sockets: Set<WS> }>>()
const info = (g: GuestPass) => ({ id: g.id, name: g.name, since: g.createdAt, thumb: guestThumb(g) as string | null | undefined })

/** Names in use in a room (host, signed-in guests), so a name-only guest can't pose as them. */
export function roomNames(code: string): Set<string> {
  const r = rooms.get(code)
  return new Set(r ? [r.host.username, ...[...r.guests.values()].map((g) => g.username)] : [])
}

export function hostOnline(code: string): boolean {
  return rooms.get(code)?.hostConn != null
}

/** Tell the host who's waiting / in. */
export function publishGuestList(code: string) {
  const all = roomGuests(code)
  const asks = [...(rejoinAsks.get(code)?.values() ?? [])].map((a) => a.info)
  const msg: ServerMessage = { t: 'guests', pending: [...all.filter((g) => g.status === 'pending').map(info), ...asks], approved: all.filter((g) => g.status === 'approved').map(info) }
  publish(`hostctl:${code}`, msg)
  publish(`mods:${code}`, msg)
}

function guestStatus(g: GuestPass, status: GuestPass['status'] | 'closed') {
  for (const ws of guestSockets.get(g.id) ?? []) send(ws, { t: 'guest-status', status, code: g.room, name: g.name })
}

function enterAsGuest(ws: WS, r: Room) {
  const g = ws.data.guest
  if (!g) return
  r.guests.set(ws.data.connId, { username: g.name, thumb: guestThumb(g), accountId: GUEST_ACCOUNT })
  roomConns.set(ws.data.connId, ws)
  ws.data.room = r.code
  ws.data.role = 'guest'
  ws.subscribe(`room:${r.code}`)
  syncCohost(ws, r, g.name)
  touch(r)
  send(ws, { t: 'hello', user: { username: g.name, thumb: guestThumb(g), guest: true } })
  send(ws, { t: 'room', state: roomState(r) })
}

function decide(r: Room, g: GuestPass, approve: boolean) {
  g.status = approve ? 'approved' : 'denied'
  saveGuest(g)
  for (const ws of guestSockets.get(g.id) ?? []) {
    if (approve) enterAsGuest(ws, r)
    else leaveCurrent(ws)
  }
  guestStatus(g, g.status)
  if (!approve) dropGuest(g)
  publishGuestList(r.code)
  broadcast(r)
}

function send(ws: WS, msg: ServerMessage) {
  ws.send(JSON.stringify(msg))
}

function publish(topic: string, msg: ServerMessage) {
  server?.publish(topic, JSON.stringify(msg))
}

function summary(r: Room, guests = uniqueGuests(r)): RoomSummary {
  return {
    code: r.code,
    name: r.name,
    host: r.host,
    guestCount: guests.length,
    nowPlaying: r.nowPlaying,
    hostOnline: r.hostConn !== null,
  }
}

function uniqueGuests(r: Room): Person[] {
  const seen = new Map<string, Person>()
  for (const g of r.guests.values()) if (g.accountId !== r.hostAccountId) seen.set(g.username, { username: g.username, thumb: g.thumb, ...(g.accountId === GUEST_ACCOUNT && { guest: true }) })
  return [...seen.values()]
}

export function roomState(r: Room): RoomState {
  const guests = uniqueGuests(r)
  return {
    ...summary(r, guests),
    guests,
    paused: r.paused,
    position: r.position,
    updatedAt: r.updatedAt,
    requests: sortRequests(r.requests),
    upcoming: r.upcoming,
    historyId: r.historyId,
    skips: r.skips ?? {},
    cohosts: r.cohosts ?? [],
    closesAt: r.closesAt,
    skipNeeded: skipsNeeded(guests.length + 1),
    serverNow: Date.now(),
  }
}

export function listRooms(): RoomSummary[] {
  return [...rooms.values()].sort((a, b) => b.createdAt - a.createdAt).map((r) => summary(r))
}

export function getRoom(code: string): Room | undefined {
  return rooms.get(code.toUpperCase())
}

function publishLobby() {
  publish('lobby', { t: 'rooms', rooms: listRooms() })
}

/** The song a skip vote is about, if it's still playing or still to come. */
function skipTitle(r: Room, target: string): string | null {
  const id = target.slice(target.indexOf(':') + 1)
  if (target.startsWith('now:')) return r.nowPlaying?.id === id ? r.nowPlaying.title : null
  if (target.startsWith('req:')) return r.requests.find((q) => q.id === id)?.track.title ?? null
  if (target.startsWith('up:')) return r.upcoming.find((t) => t.id === id)?.title ?? null
  return null
}

function broadcast(r: Room) {
  // Votes for songs that have played, been removed or dropped out of view go with them
  for (const target of Object.keys(r.skips ?? {}) as SkipTarget[]) if (skipTitle(r, target) === null) delete r.skips![target]
  saveRoom(r)
  publish(`room:${r.code}`, { t: 'room', state: roomState(r) })
  // The lobby only shows the summary; skip it when nothing there changed
  const key = JSON.stringify(summary(r))
  if (key !== r.lobbyKey) {
    r.lobbyKey = key
    publishLobby()
  }
}

function newCode(): string {
  for (;;) {
    let c = ''
    for (let i = 0; i < 4; i++) c += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
    if (!rooms.has(c)) return c
  }
}

function closeRoom(r: Room, reason?: 'idle' | 'expired') {
  if (r.closeTimer) clearTimeout(r.closeTimer)
  rooms.delete(r.code)
  db.later('DELETE FROM live_rooms WHERE code = ?', r.code)
  publish(`room:${r.code}`, { t: 'room-closed', code: r.code, ...(reason && { reason }) })
  for (const ask of rejoinAsks.get(r.code)?.values() ?? []) for (const ws of ask.sockets) send(ws, { t: 'rejoin', code: r.code, status: 'closed' })
  rejoinAsks.delete(r.code)
  for (const g of roomGuests(r.code)) guestStatus(g, 'closed')
  dropRoomGuests(r.code)
  publishLobby()
}

const touch = (r: Room) => {
  r.activeAt = Date.now()
}

// Close rooms left open: nothing going on for IDLE_CLOSE_MS, or the host didn't answer "keep it open?"
setInterval(() => {
  const now = Date.now()
  for (const r of [...rooms.values()]) {
    const mins = Math.round((now - r.createdAt) / 60000)
    if (now - (r.activeAt ?? r.createdAt) > IDLE_CLOSE_MS) {
      console.log(`[rooms] closing ${r.code} (idle) after ${mins} min open`)
      closeRoom(r, 'idle')
    } else if (r.closesAt && now >= r.closesAt) {
      console.log(`[rooms] closing ${r.code} (no answer to keep it open) after ${mins} min open`)
      closeRoom(r, 'expired')
    } else if (!r.closesAt && now >= (r.checkAt ?? r.createdAt + FIRST_CHECK_MS)) {
      console.log(`[rooms] asking the host to keep ${r.code} open after ${mins} min`)
      r.closesAt = now + ANSWER_MS
      broadcast(r)
    }
  }
}, 30_000).unref?.()

/** Message targets must be the room this socket joined (no acting on rooms by guessing codes). */
function joinedRoom(ws: WS, code: unknown): Room | undefined {
  const c = String(code ?? '').toUpperCase()
  return ws.data.room === c ? rooms.get(c) : undefined
}

/** The room this socket hosts. */
function hostedRoom(ws: WS): Room | undefined {
  const r = ws.data.room ? rooms.get(ws.data.room) : undefined
  return r && ws.data.role === 'host' && r.hostAccountId === ws.data.session?.accountId ? r : undefined
}

/** This socket gave up asking to come back (left the page, closed the app). */
function dropAsker(ws: WS) {
  for (const [code, asks] of rejoinAsks)
    for (const [account, ask] of asks)
      if (ask.sockets.delete(ws) && !ask.sockets.size) {
        asks.delete(account)
        publishGuestList(code)
      }
}

function enterAsMember(ws: WS, r: Room, s: Session) {
  leaveCurrent(ws)
  if (s.accountId !== r.hostAccountId) db.later('INSERT OR IGNORE INTO jukebox_members (sessionId, accountId) VALUES (?, ?)', r.historyId, s.accountId)
  r.guests.set(ws.data.connId, { ...person(s), accountId: s.accountId })
  memberSockets.set(ws.data.connId, ws)
  roomConns.set(ws.data.connId, ws)
  syncCohost(ws, r, s.username)
  ws.data.room = r.code
  ws.data.role = 'guest'
  ws.subscribe(`room:${r.code}`)
  touch(r)
  broadcast(r)
}

function leaveCurrent(ws: WS) {
  const code = ws.data.room
  if (!code) return
  ws.unsubscribe(`room:${code}`)
  ws.unsubscribe(`hostctl:${code}`)
  ws.unsubscribe(`mods:${code}`)
  roomConns.delete(ws.data.connId)
  ws.data.room = undefined
  const r = rooms.get(code)
  if (!r) return
  if (ws.data.role === 'host' && r.hostConn === ws.data.connId) {
    r.hostConn = null
    r.paused = true
    r.closeTimer = setTimeout(() => closeRoom(r), HOST_GRACE_MS)
  } else {
    r.guests.delete(ws.data.connId)
    memberSockets.delete(ws.data.connId)
  }
  ws.data.role = undefined
  broadcast(r)
}

export function onOpen(ws: WS) {
  const g = ws.data.guest
  if (g) {
    // Name-only guests see their own room and nothing else (no lobby)
    let set = guestSockets.get(g.id)
    if (!set) guestSockets.set(g.id, (set = new Set()))
    set.add(ws)
    const r = rooms.get(g.room)
    send(ws, { t: 'guest-status', status: r ? g.status : 'closed', code: g.room, name: g.name })
    if (r && g.status === 'approved') enterAsGuest(ws, r)
    return
  }
  ws.subscribe('lobby')
  if (ws.data.session) send(ws, { t: 'hello', user: person(ws.data.session) })
  send(ws, { t: 'rooms', rooms: listRooms() })
}

export function onClose(ws: WS) {
  if (ws.data.guest) guestSockets.get(ws.data.guest.id)?.delete(ws)
  dropAsker(ws)
  leaveCurrent(ws)
}

const NAME_GUEST_MSGS = new Set<ClientMessage['t']>(['request', 'vote', 'skip-vote', 'remove', 'leave'])
const COHOST_MSGS = new Set<ClientMessage['t']>(['keep-open', 'control', 'guest-decision', 'guest-kick', 'member-kick'])

export function onMessage(ws: WS, raw: string | Buffer) {
  const actor = actorOf(ws)
  if (!actor) return
  let msg: ClientMessage
  try {
    msg = JSON.parse(String(raw))
  } catch {
    return
  }
  // Name-only guests: requests, votes, removing their own picks, and leaving; as co-hosts, the host's controls too.
  // Everything else needs Plex.
  if (!ws.data.session && !NAME_GUEST_MSGS.has(msg.t) && !(COHOST_MSGS.has(msg.t) && ws.data.room && rooms.get(ws.data.room)?.cohosts?.includes(actor.username))) return
  const s = ws.data.session as Session
  const err = (message: string) => send(ws, { t: 'error', message })

  switch (msg.t) {
    case 'host': {
      const name = String(msg.name ?? '').trim().slice(0, 40) || `${s.username}'s Room`
      let r = msg.code ? rooms.get(msg.code.toUpperCase()) : undefined
      if (r && r.hostAccountId !== s.accountId) return err(`Room ${r.code} is already hosted by ${r.host.username}`)
      // One room per host: reloading the page resumes the same room
      r ??= [...rooms.values()].find((x) => x.hostAccountId === s.accountId)
      if (!r) {
        const wanted = msg.code?.toUpperCase()
        const code = wanted && /^[A-Z0-9]{4}$/.test(wanted) && !rooms.has(wanted) ? wanted : newCode()
        r = {
          code,
          name,
          hostAccountId: s.accountId,
          host: person(s),
          hostConn: null,
          guests: new Map(),
          requests: [],
          nowPlaying: null,
          paused: true,
          position: 0,
          updatedAt: Date.now(),
          upcoming: [],
          closeTimer: null,
          createdAt: Date.now(),
          activeAt: Date.now(),
          checkAt: Date.now() + FIRST_CHECK_MS,
          hostSession: s,
          historyId: crypto.randomUUID(),
          lastPlayedId: null,
          lobbyKey: '',
        }
        rooms.set(code, r)
        db.later('INSERT INTO jukebox_sessions (id, hostAccountId, hostName, code, name, startedAt) VALUES (?, ?, ?, ?, ?, ?)', r.historyId, s.accountId, s.username, code, name, r.createdAt)
      }
      if (r.closeTimer) clearTimeout(r.closeTimer)
      r.closeTimer = null
      r.name = name
      r.hostSession = s
      if (ws.data.room && ws.data.room !== r.code) leaveCurrent(ws)
      r.hostConn = ws.data.connId
      ws.data.room = r.code
      ws.data.role = 'host'
      ws.subscribe(`room:${r.code}`)
      ws.subscribe(`hostctl:${r.code}`)
      send(ws, { t: 'hosted', code: r.code })
      broadcast(r)
      publishGuestList(r.code)
      return
    }

    case 'guest-decision':
    case 'guest-kick': {
      const r = modRoom(ws, actor)
      if (!r) return
      if (msg.t === 'guest-decision' && msg.guestId.startsWith(REJOIN_ID)) {
        const account = Number(msg.guestId.slice(REJOIN_ID.length))
        const ask = rejoinAsks.get(r.code)?.get(account)
        if (!ask) return
        rejoinAsks.get(r.code)?.delete(account)
        if (msg.approve) {
          r.booted = r.booted?.filter((a) => a !== account)
          for (const asker of ask.sockets) if (asker.data.session) enterAsMember(asker, r, asker.data.session)
        } else {
          r.refused = [...(r.refused ?? []), account]
          for (const asker of ask.sockets) send(asker, { t: 'rejoin', code: r.code, status: 'refused' })
        }
        publishGuestList(r.code)
        return
      }
      const g = findGuest(r.code, msg.guestId)
      // Only the host removes a co-host
      if (g && msg.t === 'guest-kick' && r.cohosts?.includes(g.name) && actor.accountId !== r.hostAccountId) return err('Only the host can remove a co-host')
      if (g) decide(r, g, msg.t === 'guest-decision' && msg.approve)
      return
    }

    case 'member-kick': {
      const r = modRoom(ws, actor)
      if (!r) return
      if (r.cohosts?.includes(msg.username) && actor.accountId !== r.hostAccountId) return err('Only the host can remove a co-host')
      for (const [connId, g] of [...r.guests]) {
        if (g.username !== msg.username || g.accountId === GUEST_ACCOUNT || g.accountId === r.hostAccountId) continue
        r.booted = [...(r.booted ?? []), g.accountId]
        const member = memberSockets.get(connId)
        if (member) {
          leaveCurrent(member)
          send(member, { t: 'booted', code: r.code })
        }
      }
      return
    }

    case 'join': {
      const r = rooms.get(String(msg.code).toUpperCase())
      if (!r) return err('That room is not active')
      if (r.refused?.includes(s.accountId)) {
        send(ws, { t: 'rejoin', code: r.code, status: 'refused' })
        return
      }
      if (r.booted?.includes(s.accountId)) {
        leaveCurrent(ws)
        let asks = rejoinAsks.get(r.code)
        if (!asks) rejoinAsks.set(r.code, (asks = new Map()))
        const ask = asks.get(s.accountId) ?? { info: { id: `${REJOIN_ID}${s.accountId}`, name: s.username, since: Date.now(), thumb: displayThumb(s) }, sockets: new Set<WS>() }
        ask.sockets.add(ws)
        asks.set(s.accountId, ask)
        send(ws, { t: 'rejoin', code: r.code, status: 'waiting' })
        publishGuestList(r.code)
        return
      }
      if (ws.data.room === r.code) {
        send(ws, { t: 'room', state: roomState(r) })
        return
      }
      dropAsker(ws)
      enterAsMember(ws, r, s)
      return
    }

    case 'leave':
      dropAsker(ws)
      leaveCurrent(ws)
      return

    case 'keep-open': {
      const r = ws.data.room ? rooms.get(ws.data.room) : undefined
      if (!r || (r.hostAccountId !== actor.accountId && !r.cohosts?.includes(actor.username))) return
      r.checkAt = Date.now() + EXTEND_MS
      r.closesAt = undefined
      console.log(`[rooms] ${actor.username} kept ${r.code} open`)
      broadcast(r)
      return
    }

    case 'close-room': {
      const r = ws.data.room ? rooms.get(ws.data.room) : undefined
      if (!r || r.hostAccountId !== s.accountId) return err('Only the host can close this room')
      ws.data.room = undefined
      ws.data.role = undefined
      closeRoom(r)
      return
    }

    case 'request': {
      const r = joinedRoom(ws, msg.code)
      if (!r) return err('Join the room first')
      touch(r)
      const t = msg.track
      if (!/^\d+$/.test(String(t?.id ?? '')) || !t.title) return err('Invalid track')
      const existing = r.requests.find((q) => q.track.id === t.id)
      if (existing) {
        if (!existing.voters.includes(actor.username)) existing.voters.push(actor.username)
        send(ws, { t: 'toast', message: `Already queued — added your upvote to “${t.title}”`, kind: 'info' })
        broadcast(r)
        return
      }
      const isHost = r.hostAccountId === actor.accountId
      if (!isHost && r.requests.filter((q) => q.requestedBy.username === actor.username).length >= MAX_PENDING_PER_GUEST) {
        return err(`You already have ${MAX_PENDING_PER_GUEST} songs waiting — let some play first`)
      }
      if (r.requests.length >= MAX_QUEUE) return err('The queue is full')
      const track: Track = {
        id: String(t.id),
        title: String(t.title).slice(0, 300),
        artist: String(t.artist ?? '').slice(0, 300),
        album: String(t.album ?? '').slice(0, 300),
        albumId: t.albumId,
        artistId: t.artistId,
        duration: Number(t.duration) || 0,
        thumb: typeof t.thumb === 'string' && t.thumb.startsWith('/library/') ? t.thumb : undefined,
        codec: t.codec,
        year: t.year,
      }
      r.requests.push({ id: crypto.randomUUID(), track, requestedBy: actor.person, voters: [], createdAt: Date.now() })
      send(ws, { t: 'toast', message: `Added “${track.title}” to ${r.name}`, kind: 'success' })
      broadcast(r)
      return
    }

    case 'vote': {
      const r = joinedRoom(ws, msg.code)
      const q = r?.requests.find((x) => x.id === msg.requestId)
      if (!r || !q) return
      touch(r)
      const i = q.voters.indexOf(actor.username)
      if (i >= 0) q.voters.splice(i, 1)
      else q.voters.push(actor.username)
      broadcast(r)
      return
    }

    case 'skip-vote': {
      const r = joinedRoom(ws, msg.code)
      const target = String(msg.target ?? '') as SkipTarget
      const title = r && skipTitle(r, target)
      if (!r || !title) return
      touch(r)
      const skips = (r.skips ??= {})
      const voters = (skips[target] ??= [])
      const had = voters.indexOf(actor.username)
      if (had >= 0) voters.splice(had, 1)
      else voters.push(actor.username)
      const needed = skipsNeeded(uniqueGuests(r).length + 1)
      if (voters.length >= needed) {
        delete skips[target]
        // A request is the server's to drop; the playing song and the playlist live on the host's player
        if (target.startsWith('req:')) r.requests = r.requests.filter((q) => `req:${q.id}` !== target)
        else publish(`hostctl:${r.code}`, { t: 'skip', target })
        publish(`room:${r.code}`, { t: 'toast', message: `Skipped “${title}” by vote`, kind: 'info' })
      } else if (had < 0 && actor.accountId !== r.hostAccountId) {
        const note: ServerMessage = { t: 'toast', message: `${actor.username} voted to skip “${title}” (${voters.length} of ${needed})`, kind: 'info' }
        publish(`hostctl:${r.code}`, note)
        publish(`mods:${r.code}`, note)
      }
      broadcast(r)
      return
    }

    case 'cohost': {
      // The host alone hands out (and takes back) co-host rights
      const r = hostedRoom(ws)
      const name = String(msg.username ?? '')
      if (!r || !uniqueGuests(r).some((g) => g.username === name)) return
      const list = new Set(r.cohosts ?? [])
      if (msg.on) list.add(name)
      else list.delete(name)
      r.cohosts = [...list]
      for (const [connId, g] of r.guests) {
        if (g.username !== name) continue
        const sock = roomConns.get(connId)
        if (!sock) continue
        syncCohost(sock, r, name)
        send(sock, { t: 'toast', message: msg.on ? `${r.host.username} made you a co-host of ${r.name}` : `You're no longer a co-host of ${r.name}`, kind: 'info' })
        if (!msg.on) send(sock, { t: 'guests', pending: [], approved: [] })
      }
      broadcast(r)
      return
    }

    case 'control': {
      // A co-host at the controls: the host's player does it (that's where the music plays)
      const r = modRoom(ws, actor)
      if (!r || !['toggle', 'next', 'remove-upcoming'].includes(msg.action)) return
      if (!r.hostConn) return err('The host’s player is offline right now')
      publish(`hostctl:${r.code}`, { t: 'control', action: msg.action, trackId: msg.trackId ? String(msg.trackId) : undefined })
      return
    }

    case 'remove': {
      const r = joinedRoom(ws, msg.code)
      const q = r?.requests.find((x) => x.id === msg.requestId)
      if (!r || !q) return
      if (!isMod(r, actor) && q.requestedBy.username !== actor.username) return err('You can only remove your own requests')
      r.requests = r.requests.filter((x) => x.id !== msg.requestId)
      broadcast(r)
      return
    }

    case 'host-now': {
      const r = hostedRoom(ws)
      if (!r) return
      r.nowPlaying = msg.nowPlaying
      if (msg.nowPlaying && !msg.paused) {
        recordPlay(r, msg.nowPlaying)
        touch(r)
      }
      r.paused = !!msg.paused
      r.position = Number(msg.position) || 0
      r.upcoming = (msg.upcoming ?? []).slice(0, 12)
      r.updatedAt = Date.now()
      broadcast(r)
      return
    }

    case 'host-consume': {
      const r = hostedRoom(ws)
      if (!r) return
      r.requests = r.requests.filter((x) => x.id !== msg.requestId)
      broadcast(r)
      return
    }

  }
}

// ---------- Rooms survive a server restart ----------
// Open rooms (queue, requests, what's playing) are mirrored to the database, so an update or restart doesn't
// wipe a jukebox: the host's device reconnects to the same room with everything still in it. Only the host's
// session id is stored; its Plex token stays encrypted in the sessions table. A restored room waits the usual
// grace period for its host, then closes as if they'd left.
type SavedRoom = Omit<Room, 'hostConn' | 'guests' | 'closeTimer' | 'hostSession' | 'lobbyKey'> & { hostSessionId: string }
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
function saveRoom(r: Room) {
  if (saveTimers.has(r.code)) return
  saveTimers.set(
    r.code,
    setTimeout(() => {
      saveTimers.delete(r.code)
      if (rooms.get(r.code) !== r) return
      const { hostConn: _c, guests: _g, closeTimer: _t, hostSession, lobbyKey: _l, ...rest } = r
      const saved: SavedRoom = { ...rest, hostSessionId: hostSession.id }
      db.later('INSERT INTO live_rooms (code, data) VALUES (?, ?) ON CONFLICT (code) DO UPDATE SET data = excluded.data', r.code, JSON.stringify(saved))
    }, 500),
  )
}
/** At start (after sessions and guest passes are loaded): the rooms that were open. */
export async function restoreRooms() {
  for (const row of await db.all<{ code: string; data: string }>('SELECT code, data FROM live_rooms')) {
    const d = JSON.parse(row.data) as SavedRoom
    const s = sessionById(d.hostSessionId)
    if (!s || Date.now() - d.updatedAt > 12 * 3600_000) {
      await db.run('DELETE FROM live_rooms WHERE code = ?', row.code)
      dropRoomGuests(row.code)
      continue
    }
    const { hostSessionId: _h, ...rest } = d
    const r: Room = { ...rest, activeAt: rest.activeAt ?? rest.updatedAt, hostSession: s, hostConn: null, guests: new Map(), lobbyKey: '', paused: true, closeTimer: null }
    r.closeTimer = setTimeout(() => closeRoom(r), HOST_GRACE_MS)
    rooms.set(r.code, r)
  }
}

/** Someone changed their avatar: update it in every live room they're hosting or in. */
export function refreshPerson(s: Session) {
  const thumb = displayThumb(s)
  for (const r of rooms.values()) {
    let changed = false
    if (r.hostAccountId === s.accountId) {
      r.host = { ...r.host, thumb }
      changed = true
    }
    for (const g of r.guests.values())
      if (g.accountId === s.accountId) {
        g.thumb = thumb
        changed = true
      }
    if (changed) broadcast(r)
  }
}
