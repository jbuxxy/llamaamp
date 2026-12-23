// NOW PLAYING — who is listening to what, right now, for dashboards like Marquee.
//
// Every signed-in player sends a small heartbeat (src/web/store/nowplaying.ts): at once on
// play, pause, a new track or book, and every 15 s while playing. The server keeps the
// latest one per player in memory only (nothing written to disk) and serves them as a
// feed:
//
//   GET  /.well-known/now-playing   discovery: { version, feed, auth, webhook, pair } (public, no data)
//   POST /api/now-playing/pair      a dashboard trades a one-time code for its key
//   GET  /api/now-playing           { sessions: [...] }  Authorization: Bearer <a paired dashboard's key>
//   GET  /api/now-playing/art/:key  that session's cover, same key
//   GET  /api/now-playing/history   ?from=<ms>&to=<ms>: { plays: [{ user, title, subtitle, type, at, duration, allDay? }] }
//                                   songs played (history) and audiobook listening per day (allDay)
//
// PAIRING, so nothing is copied into config files: the server owner taps "Connect a
// dashboard" in Settings and gets a short code (10 minutes, one use). The dashboard sends
// it with its name and its webhook URL; LlamaAmp answers with a new key. Both sides keep
// their half in their own database (here: the key's hash). Every real change (start,
// stop, pause, resume, next track) pings each dashboard's webhook, debounced, no body.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { dayKey } from './books'
import { db } from './db'
import { Plex } from './plex'
import { positionNow, reportTimeline } from './plex-timeline'
import type { Session } from './sessions'

export interface Heartbeat {
  player: string
  state: 'playing' | 'paused' | 'stopped'
  mode: 'music' | 'book'
  id: string
  title: string
  subtitle?: string
  /** ms into the track (music) or the whole book */
  position: number
  duration: number
  /** Plex image path */
  thumb?: string
  client?: string
  /** Stable per device across launches (the player id is per tab / app launch). */
  device?: string
  /** Audiobooks: the file playing (a Plex track) and the position within it, for Plex's timeline. */
  part?: { id: string; position: number; duration: number }
}

interface Live {
  key: string
  /** Who this player is to Plex: one per device, so Plex doesn't see a new device each launch. */
  plexClient: string
  user: string
  mode: 'music' | 'book'
  id: string
  title: string
  subtitle: string | null
  state: 'playing' | 'paused'
  position: number
  duration: number
  at: number
  client: string | null
  device: string | null
  ip: string | null
  thumb: string | null
  /** Audiobooks: the Plex track (file) playing, ms into that file. */
  part: { id: string; position: number; duration: number } | null
  plex: { serverUrl: string; token: string; sectionId: string | null }
}

/** A player that stopped sending while "playing" is gone (closed tab, lost signal). */
export const PLAYING_STALE_MS = 60_000
/** Paused players stay listed for a while, like Plex does. */
export const PAUSED_KEEP_MS = 10 * 60_000
const MAX_LIVE = 200
const THUMB_RE = /^\/library\/(metadata|collections)\/\d+\/(thumb|art|composite)(\/\d+)?$/

const live = new Map<string, Live>()
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const num = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 ? Math.round(v as number) : 0)

/** "iPhone", "Android", "Mac"… from a User-Agent: enough to tell devices apart, nothing more. */
export function deviceName(ua: string): string | null {
  if (/Tesla/i.test(ua)) return 'Tesla'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/CrOS/.test(ua)) return 'Chromebook'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows PC'
  if (/Linux/.test(ua)) return 'Linux'
  return null
}

/**
 * Forwards a player's state to Plex, so the play lands in Plex's history (src/server/plex-timeline.ts).
 * Music reports the song; an audiobook reports the file playing, as Plex's own players do.
 * With `now`, the position is where it got to by then (for "stopped" reports).
 */
function timeline(l: Live, state: 'playing' | 'paused' | 'stopped', now?: number) {
  const t = l.mode === 'music' ? { id: l.id, position: l.position, duration: l.duration } : l.part
  if (!t) return
  const position = now === undefined ? t.position : positionNow({ state: l.state, position: t.position, duration: t.duration, at: l.at }, now)
  reportTimeline(l.plex, { key: l.plexClient, client: l.client, device: l.device }, { id: t.id, state, position, duration: t.duration })
}

function prune(now = Date.now()) {
  for (const [k, l] of live) {
    if (now - l.at > (l.state === 'playing' ? PLAYING_STALE_MS : PAUSED_KEEP_MS)) {
      // A player that went away mid-song (closed tab, lost signal) still ends its play in Plex.
      timeline(l, 'stopped', now)
      live.delete(k)
    }
  }
}

// ---------- paired dashboards ----------
export interface Dashboard { id: string; name: string; keyHash: string; webhookUrl: string | null; createdAt: number }
let dashboards: Dashboard[] = []
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

export async function initNowPlaying() {
  dashboards = await db.all<Dashboard>('SELECT id, name, keyHash, webhookUrl, createdAt FROM dashboards ORDER BY createdAt')
}

// ---------- webhook ----------
let hookTimer: ReturnType<typeof setTimeout> | null = null
function notify() {
  if (hookTimer || !dashboards.some((d) => d.webhookUrl)) return
  hookTimer = setTimeout(() => {
    hookTimer = null
    for (const d of dashboards) {
      if (d.webhookUrl) fetch(d.webhookUrl, { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => {})
    }
  }, 500)
}
/** Stale players drop out quietly, so the dashboard hears about it too. */
setInterval(() => {
  const before = live.size
  prune()
  if (live.size !== before) notify()
}, 15_000).unref?.()

/** Records one heartbeat. Returns true when it changed what's playing (not just the position). */
export function recordHeartbeat(session: Pick<Session, 'accountId' | 'username' | 'serverUrl' | 'token' | 'sectionId'>, hb: Heartbeat, meta: { ip?: string | null; ua?: string } = {}): boolean {
  const player = str(hb?.player, 40)
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(player)) return false
  const key = createHash('sha256').update(`${session.accountId}|${player}`).digest('hex').slice(0, 16)
  const prev = live.get(key)
  if (hb.state === 'stopped') {
    if (!prev) return false
    timeline(prev, 'stopped', Date.now())
    live.delete(key)
    notify()
    return true
  }
  const title = str(hb.title, 300)
  if (!title || (hb.mode !== 'music' && hb.mode !== 'book') || (hb.state !== 'playing' && hb.state !== 'paused')) return false
  if (!prev && live.size >= MAX_LIVE) prune()
  if (!prev && live.size >= MAX_LIVE) return false
  const thumb = str(hb.thumb, 200)
  const device = str(hb.device, 40)
  const plexClient = /^[A-Za-z0-9_-]{6,40}$/.test(device)
    ? createHash('sha256').update(`${session.accountId}|device|${device}`).digest('hex').slice(0, 16)
    : key
  const partId = hb.mode === 'book' && hb.part ? str(hb.part.id, 40) : ''
  const part = partId ? { id: partId, position: num(hb.part?.position), duration: num(hb.part?.duration) } : null
  const next: Live = {
    key,
    plexClient,
    user: session.username,
    mode: hb.mode,
    id: str(hb.id, 40),
    title,
    subtitle: str(hb.subtitle, 300) || null,
    state: hb.state,
    position: num(hb.position),
    duration: num(hb.duration),
    at: Date.now(),
    client: str(hb.client, 40) || 'LlamaAmp',
    device: deviceName(meta.ua ?? ''),
    ip: meta.ip && meta.ip !== 'local' ? meta.ip : null,
    thumb: THUMB_RE.test(thumb) ? thumb : null,
    part,
    plex: { serverUrl: session.serverUrl, token: session.token, sectionId: session.sectionId },
  }
  live.set(key, next)
  // A new track (or the next file of a book) ends the last one in Plex where it got to, then starts this one.
  if (prev && (prev.id !== next.id || prev.mode !== next.mode || prev.part?.id !== next.part?.id)) timeline(prev, 'stopped', Date.now())
  timeline(next, next.state)
  const changed = !prev || prev.state !== next.state || prev.id !== next.id || prev.title !== next.title
  if (changed) notify()
  return changed
}

/** The feed, in the Marquee "now playing" format. */
export function feed(now = Date.now()) {
  prune(now)
  return {
    sessions: [...live.values()].map((l) => ({
      id: l.key,
      user: l.user,
      title: l.title,
      subtitle: l.subtitle,
      type: l.mode === 'book' ? 'audiobook' : 'music',
      state: l.state,
      // Extrapolated while playing, so a feed read between heartbeats isn't behind.
      position: l.state === 'playing' ? Math.min(l.duration || Infinity, l.position + (now - l.at)) : l.position,
      duration: l.duration || null,
      client: l.client,
      device: l.device,
      ip: l.ip,
      artUrl: l.thumb ? `/api/now-playing/art/${l.key}` : undefined,
    })),
  }
}

/** Listening history for a dashboard: songs as played, audiobooks as a total per day. */
export async function history(fromQ: number, toQ: number) {
  const to = Number.isFinite(toQ) && toQ > 0 ? Math.min(toQ, Date.now()) : Date.now()
  const from = Number.isFinite(fromQ) && fromQ > 0 ? Math.max(fromQ, to - 366 * 86400_000) : to - 7 * 86400_000
  const names = new Map((await db.all<{ accountId: number; username: string }>('SELECT accountId, username FROM sessions')).map((r) => [Number(r.accountId), r.username]))
  const songs = await db.all<{ accountId: number; title: string; artist: string; duration: number; playedAt: number }>(
    'SELECT accountId, title, artist, duration, playedAt FROM history WHERE playedAt >= ? AND playedAt <= ? ORDER BY playedAt LIMIT 20000', from, to)
  const books = await db.all<{ accountId: number; day: string; ms: number }>('SELECT accountId, day, ms FROM listening WHERE day >= ? AND day <= ?', dayKey(from), dayKey(to))
  const user = (id: number) => names.get(Number(id)) ?? 'Someone'
  return [
    ...songs.map((r) => ({ user: user(r.accountId), title: r.title, subtitle: r.artist, type: 'music', at: Number(r.playedAt), duration: Number(r.duration) || 0 })),
    ...books.map((r) => ({ user: user(r.accountId), title: 'Audiobooks', type: 'audiobook', at: new Date(`${r.day}T12:00:00`).getTime(), duration: Number(r.ms) || 0, allDay: true })),
  ]
}

export function clearNowPlaying() {
  live.clear()
  pending = null
  pairFailures = []
}

function authorized(c: Context) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(c.req.header('authorization') ?? '')
  if (!m) return false
  const got = Buffer.from(hashKey(m[1]))
  return dashboards.some((d) => { const want = Buffer.from(d.keyHash); return got.length === want.length && timingSafeEqual(got, want) })
}

// ---------- pairing ----------
const CODE_TTL_MS = 10 * 60_000
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L
let pending: { code: string; expires: number; tries: number } | null = null
let pairFailures: number[] = []

/** A fresh one-time code (replaces any earlier one). */
export function newPairingCode(now = Date.now()) {
  const bytes = randomBytes(8)
  const code = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
  pending = { code, expires: now + CODE_TTL_MS, tries: 0 }
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: pending.expires }
}

/** Trades a valid code for a new dashboard key; null on a wrong, used or expired code. */
export async function pair(input: { code?: unknown; name?: unknown; webhookUrl?: unknown }, now = Date.now()): Promise<{ key: string; id: string } | null> {
  pairFailures = pairFailures.filter((t) => now - t < 3600_000)
  if (pairFailures.length >= 20) return null // a guesser gets 20 tries an hour, total
  const code = String(input.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const ok = !!pending && now < pending.expires && code.length === pending.code.length &&
    timingSafeEqual(Buffer.from(code), Buffer.from(pending.code))
  if (!ok) {
    pairFailures.push(now)
    if (pending && ++pending.tries >= 5) pending = null // one code survives 5 wrong guesses
    return null
  }
  pending = null
  const key = randomBytes(32).toString('base64url')
  const hook = typeof input.webhookUrl === 'string' && /^https?:\/\/[^\s]{1,490}$/.test(input.webhookUrl) ? input.webhookUrl : null
  const d: Dashboard = { id: randomUUID(), name: String(input.name ?? 'Dashboard').trim().slice(0, 60) || 'Dashboard', keyHash: hashKey(key), webhookUrl: hook, createdAt: now }
  await db.run('INSERT INTO dashboards (id, name, keyHash, webhookUrl, createdAt) VALUES (?, ?, ?, ?, ?)', d.id, d.name, d.keyHash, d.webhookUrl, d.createdAt)
  dashboards.push(d)
  return { key, id: d.id }
}

export async function removeDashboard(id: string) {
  await db.run('DELETE FROM dashboards WHERE id = ?', id)
  dashboards = dashboards.filter((d) => d.id !== id)
}

/** Owner check: only the server owner's token may list the server's accounts. Cached per session. */
const ownerCache = new Map<string, { owner: boolean; at: number }>()
export async function isServerOwner(s: Pick<Session, 'id' | 'serverUrl' | 'token'>): Promise<boolean> {
  const hit = ownerCache.get(s.id)
  if (hit && Date.now() - hit.at < 3600_000) return hit.owner
  const owner = await Plex.forSession({ serverUrl: s.serverUrl, token: s.token, sectionId: null }, null)
    .raw('/accounts', {}).then((r) => r.ok).catch(() => false)
  ownerCache.set(s.id, { owner, at: Date.now() })
  return owner
}

/** Routes outside the session gate (the feed has its own key). */
export function nowPlayingPublicRoutes(app: Hono<any>) {
  app.get('/.well-known/now-playing', (c) => c.json({ version: 1, feed: '/api/now-playing', auth: 'bearer', webhook: true, pair: '/api/now-playing/pair', history: '/api/now-playing/history' }))
  app.get('/api/now-playing/history', async (c) => {
    if (!authorized(c)) return c.json({ error: 'Not found' }, 404)
    c.header('Cache-Control', 'no-store')
    return c.json({ plays: await history(Number(c.req.query('from')), Number(c.req.query('to'))) })
  })
  app.post('/api/now-playing/pair', async (c) => {
    const body = await c.req.json<{ code?: string; name?: string; webhookUrl?: string }>().catch(() => null)
    const r = body ? await pair(body) : null
    if (!r) return c.json({ error: 'That code is wrong, used or expired. Make a new one in LlamaAmp → Settings.' }, 403)
    return c.json({ key: r.key, feed: '/api/now-playing' })
  })
  app.get('/api/now-playing', (c) => {
    if (!authorized(c)) return c.json({ error: 'Not found' }, 404)
    c.header('Cache-Control', 'no-store')
    return c.json(feed())
  })
  app.get('/api/now-playing/art/:key', async (c) => {
    if (!authorized(c)) return c.json({ error: 'Not found' }, 404)
    const l = live.get(c.req.param('key'))
    if (!l?.thumb) return c.json({ error: 'Not found' }, 404)
    return Plex.forSession(l.plex, null).artResponse(l.thumb, 300, 300)
  })
}

/** The player's heartbeat, and the owner's dashboard settings (behind the session gate). */
export function nowPlayingRoutes(app: Hono<any>, clientIp: (c: Context) => string) {
  app.post('/api/now-playing/heartbeat', async (c) => {
    const session = c.get("session") as Session | undefined
    if (!session) return c.body(null, 204)
    const hb = await c.req.json<Heartbeat>().catch(() => null)
    if (!hb) return c.json({ error: 'Bad heartbeat' }, 400)
    recordHeartbeat(session, hb, { ip: clientIp(c), ua: c.req.header('user-agent') ?? '' })
    return c.body(null, 204)
  })
  const ownerOnly = async (c: Context) => {
    const s = c.get('session') as Session | undefined
    return !!s && (await isServerOwner(s))
  }
  app.get('/api/dashboards', async (c) => {
    if (!(await ownerOnly(c))) return c.json({ error: 'Only the server owner can connect dashboards' }, 403)
    return c.json(dashboards.map(({ id, name, webhookUrl, createdAt }) => ({ id, name, webhook: !!webhookUrl, createdAt })))
  })
  app.post('/api/dashboards/code', async (c) => {
    if (!(await ownerOnly(c))) return c.json({ error: 'Only the server owner can connect dashboards' }, 403)
    return c.json(newPairingCode())
  })
  app.delete('/api/dashboards/:id', async (c) => {
    if (!(await ownerOnly(c))) return c.json({ error: 'Only the server owner can connect dashboards' }, 403)
    await removeDashboard(c.req.param('id'))
    return c.json({ ok: true })
  })
}
