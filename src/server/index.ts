import { join, normalize as normPath } from 'node:path'
import { type Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { shuffled, spaceArtists } from '../shared/queue'
import type { Genre, Me, Track } from '../shared/types'
import { env } from './env'
import { authAppUrl, checkPins, createPin, getAccount, resolveServer } from './plex-auth'
import { loudnessOf, Plex, PlexError, type Raw, toAlbum, toArtist, toPlaylist, toTrack } from './plex'
import { bindServer, refreshPerson, getRoom, restoreRooms, roomSeeds, hostOnline, listRooms, onClose, onMessage, onOpen, publishGuestList, roomNames, roomState, type SocketData } from './rooms'
import { allowAttempt, cleanName, createGuest, dropGuest, GUEST_COOKIE, GUEST_TTL_MS, type GuestPass, getGuest, initGuests } from './guests'
import { initAbs } from './abs'
import { db, initDb } from './db'
import { bookRoutes, dayKey } from './books'
import { playlistRoutes } from './playlists'
import { byTrackFilter, stationRoutes } from './stations'
import { stateRoutes } from './state'
import { initNowPlaying, nowPlayingPublicRoutes, nowPlayingRoutes } from './nowplaying'
import { createSession, deleteSession, getSession, initSessions, type Session, setLibraries } from './sessions'
import { artistPick, roomSuggestions, similarTracks, sonicJourney } from './similarity'
import { displayThumb, getAvatar, initProfiles, setAvatar } from './profiles'
import { isAvatarId } from '../shared/avatars'
import { goatSvg } from '../shared/goat'
import { type MixPoints, mixPoints } from '../shared/mix'

const SESSION_COOKIE = 'llamaamp_session'
const PIN_COOKIE = 'llamaamp_pin'
const secureCookies = env.publicOrigin.startsWith('https:')

type Env = { Variables: { session: Session; plex: Plex; guest?: GuestPass } }
const app = new Hono<Env>()

const originOf = (c: Context) => env.publicOrigin || new URL(c.req.url).origin

// ---------- baseline security headers (HTML also gets a CSP, see the SPA handler) ----------
app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'same-origin')
  // geolocation=(self): the Tesla's GPS speed switches to Drive automatically (lib/driving.ts)
  // microphone=(self): "Just Ask" voice input (Web Speech) in the car and on phones
  c.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(self), payment=()')
  if (secureCookies) c.header('Strict-Transport-Security', 'max-age=31536000')
})

// ---------- slow API calls go in the log (to see what makes a page slow to load) ----------
app.use('/api/*', async (c, next) => {
  const t0 = performance.now()
  await next()
  const ms = Math.round(performance.now() - t0)
  if (ms >= 700) console.log(`[slow] ${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status} ${ms}ms`)
})

// ---------- CSRF: state-changing requests must carry our header (forces a CORS preflight cross-site) ----------
app.use('/api/*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('x-llamaamp') !== '1') {
    return c.json({ error: 'Missing CSRF header' }, 403)
  }
  await next()
})

app.get('/api/health', (c) => c.json({ ok: true, rooms: listRooms().length }))
/** The web build being served, for open pages to notice a new one (web/lib/autoUpdate) */
app.get('/api/version', async (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json({ build: (await indexShell())?.build ?? '' })
})
// Before the session gate: the now-playing feed has its own key
nowPlayingPublicRoutes(app)

// ---------- Plex OAuth (PIN) ----------
/** Sign-ins this browser has open: the button's, the typed code's and the QR code's. Whichever is used first counts. */
const openPins = (c: Context) => (getCookie(c, PIN_COOKIE) ?? '').split('.').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
function addPins(c: Context, ...ids: number[]) {
  setCookie(c, PIN_COOKIE, [...openPins(c), ...ids].slice(-3).join('.'), { httpOnly: true, secure: secureCookies, sameSite: 'Lax', path: '/api/auth', maxAge: 600 })
}

app.post('/api/auth/plex/start', async (c) => {
  const pin = await createPin()
  addPins(c, pin.id)
  const sameTab = c.req.query('sameTab') === '1'
  const forward = `${originOf(c)}/?${sameTab ? 'plexAuthReturn' : 'plexAuthWindow'}=1`
  return c.json({ authAppUrl: authAppUrl(pin.code, forward) })
})

// No typing here: a phone scans the QR code, or enters the 4-character code at plex.tv/link;
// the page then polls /poll like the button does.
app.post('/api/auth/plex/link', async (c) => {
  const [pin, scan] = await Promise.all([createPin(false), createPin()])
  addPins(c, pin.id, scan.id)
  return c.json({ code: pin.code, qrUrl: authAppUrl(scan.code), expiresIn: 600 })
})

app.get('/api/auth/plex/poll', async (c) => {
  const pins = openPins(c)
  if (!pins.length) return c.json({ error: 'No Plex sign-in in progress' }, 400)
  let identity: string | null
  try {
    identity = await checkPins(pins)
  } catch {
    return c.json({ error: 'Could not reach Plex' }, 502)
  }
  if (!identity) return c.json({ status: 'pending' })
  deleteCookie(c, PIN_COOKIE, { path: '/api/auth' })
  try {
    const [account, server] = await Promise.all([getAccount(identity), resolveServer(identity)])
    if (!server) {
      return c.json({ error: `@${account.username} doesn't have access to this Plex server. Ask the owner to share their music library with you, then sign in again.` }, 403)
    }
    const plex = new Plex({ serverUrl: server.url, token: server.token, sectionId: null })
    // First guess from the libraries' content; with several, the user confirms it in the library picker
    const guess = await plex.guessLibraries().catch(() => ({ music: null, books: null }))
    const { cookie } = createSession({
      accountId: account.id,
      username: account.username,
      thumb: account.thumb,
      serverName: server.name,
      serverUrl: server.url,
      token: server.token,
      machineId: server.machineId,
      sectionId: guess.music,
      bookSectionId: guess.books,
    })
    setCookie(c, SESSION_COOKIE, cookie, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: 'Lax',
      path: '/',
      maxAge: 180 * 24 * 3600,
    })
    return c.json({ status: 'complete' })
  } catch (e) {
    console.warn('[auth] plex login failed', e)
    return c.json({ error: 'Plex sign-in failed' }, 502)
  }
})

// ---------- name-only jukebox guests (QR code → name → host lets them in) ----------
const clientIp = (c: Context) => c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0].trim() ?? 'local'

app.post('/api/guest/join', async (c) => {
  const body = await c.req.json<{ code?: string; name?: string }>().catch(() => ({}) as { code?: string; name?: string })
  const code = String(body.code ?? '').toUpperCase()
  const name = cleanName(body.name)
  const r = /^[A-Z0-9]{4}$/.test(code) ? getRoom(code) : undefined
  if (!r) return c.json({ error: 'That room is not active. Check the code on the host’s screen.' }, 404)
  if (!name) return c.json({ error: 'Type your name so the host knows who you are' }, 400)
  // Already asked for this room: keep that pass
  const existing = getGuest(getCookie(c, GUEST_COOKIE))
  if (existing?.room === code && existing.status !== 'denied') return c.json({ status: existing.status, name: existing.name, code })
  if (!hostOnline(code)) return c.json({ error: 'The host isn’t connected right now. Try again in a moment.' }, 409)
  if (!allowAttempt(clientIp(c))) return c.json({ error: 'Too many tries. Wait a few minutes.' }, 429)
  const made = createGuest(code, name, roomNames(code))
  if ('error' in made) return c.json({ error: made.error }, 429)
  setCookie(c, GUEST_COOKIE, made.cookie, { httpOnly: true, secure: secureCookies, sameSite: 'Lax', path: '/', maxAge: GUEST_TTL_MS / 1000 })
  publishGuestList(code)
  return c.json({ status: made.pass.status, name: made.pass.name, code })
})

app.get('/api/guest/me', (c) => {
  const g = getGuest(getCookie(c, GUEST_COOKIE))
  if (!g) return c.json({ error: 'No guest pass' }, 401)
  return c.json({ status: getRoom(g.room) ? g.status : 'closed', name: g.name, code: g.room })
})

app.post('/api/guest/leave', (c) => {
  const raw = getCookie(c, GUEST_COOKIE)
  const g = getGuest(raw)
  if (raw) dropGuest(raw)
  deleteCookie(c, GUEST_COOKIE, { path: '/' })
  if (g) publishGuestList(g.room)
  return c.json({ ok: true })
})

/** Read-only library routes a let-in guest may browse (through the HOST's library). No playlists, no home. */
const GUEST_LIBRARY = /^\/api\/(search|art|artists|albums|genres|artists\/\d+|albums\/\d+|genres\/[gs]\d+)$/

/** What an approved name-only guest may call: their own room and the host's library (read-only). */
function guestAllowed(c: Context, g: GuestPass): boolean {
  if (g.status !== 'approved') return false
  const m = c.req.path.match(/^\/api\/rooms\/([A-Za-z0-9]{4})(\/search|\/art|\/suggest|\/artist-pick|\/preview\/\d+)?$/)
  if (m && c.req.method === 'GET') return m[1].toUpperCase() === g.room
  return c.req.method === 'GET' && GUEST_LIBRARY.test(c.req.path)
}

// ---------- session gate ----------
app.use('/api/*', async (c, next) => {
  const p = c.req.path
  if (p === '/api/health' || p === '/api/version' || p.startsWith('/api/auth/plex/') || p.startsWith('/api/guest/')) return next()
  const session = getSession(getCookie(c, SESSION_COOKIE))
  if (!session) {
    const g = getGuest(getCookie(c, GUEST_COOKIE))
    if (g && guestAllowed(c, g)) {
      c.set('guest', g)
      const plex = hostPlex(g.room)
      if (!plex) return c.json({ error: 'That room is not active' }, 404)
      c.set('plex', plex) // everything a guest sees comes from the host's library
      return next()
    }
    return c.json({ error: 'Not signed in' }, 401)
  }
  c.set('session', session)
  c.set('plex', Plex.forSession(session))
  await next()
})

app.onError((e, c) => {
  if (e instanceof PlexError) return c.json({ error: e.message }, (e.status === 401 ? 502 : e.status) as 400)
  console.error('[api]', c.req.path, e)
  return c.json({ error: 'Something went wrong talking to Plex' }, 502)
})

app.get('/api/auth/me', async (c) => {
  const s = c.get('session')
  const plex = c.get('plex')
  const sections = await plex.musicSections().catch(() => [])
  const me: Me = {
    username: s.username,
    thumb: displayThumb(s),
    plexThumb: s.thumb,
    avatar: getAvatar(s.accountId),
    serverName: s.serverName,
    sectionId: s.sectionId,
    bookSectionId: s.bookSectionId,
    librariesConfirmed: !!s.librariesConfirmed,
    sections,
  }
  return c.json(me)
})

/** How many albums each library has, for the picker (one Plex request per library, so not on every app load). */
app.get('/api/auth/library-counts', async (c) => {
  const s = c.get('session')
  const sections = await c.get('plex').musicSections().catch(() => [])
  const counts = await Promise.all(sections.map(async (sec) => [sec.id, await Plex.forSession(s, sec.id).list(9, { size: 0 }).then((r) => r.total).catch(() => 0)] as const))
  return c.json(Object.fromEntries(counts))
})

app.post('/api/auth/libraries', async (c) => {
  const { sectionId, bookSectionId } = await c.req.json<{ sectionId: string | null; bookSectionId: string | null }>()
  const ids = new Set((await c.get('plex').musicSections()).map((s) => s.id))
  if ((sectionId && !ids.has(sectionId)) || (bookSectionId && !ids.has(bookSectionId))) return c.json({ error: 'Unknown library' }, 400)
  if (sectionId && sectionId === bookSectionId) return c.json({ error: 'Pick different libraries for music and audiobooks' }, 400)
  setLibraries(c.get('session').accountId, sectionId, bookSectionId)
  return c.json({ ok: true })
})

app.post('/api/auth/logout', (c) => {
  deleteSession(c.get('session').id)
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

// ---------- library ----------
const intQ = (c: Context, k: string, d: number, max = 500) => Math.min(max, Math.max(0, Number(c.req.query(k) ?? d) || d))

app.get('/api/home', async (c) => {
  const plex = c.get('plex')
  const [recent, playlists, recentlyPlayed] = await Promise.all([
    plex.list(9, { sort: 'addedAt:desc', size: 18 }),
    plex.get('/playlists', { playlistType: 'audio', sort: 'lastViewedAt:desc' }),
    plex.list(10, { sort: 'lastViewedAt:desc', size: 12 }).catch(() => ({ items: [] as Raw[], total: 0 })),
  ])
  return c.json({
    recentAlbums: recent.items.map(toAlbum),
    playlists: ((playlists.Metadata ?? []) as Raw[]).slice(0, 12).map(toPlaylist),
    recentlyPlayed: recentlyPlayed.items.map(toTrack),
  })
})

app.get('/api/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim()
  if (!q) return c.json({ tracks: [], albums: [], artists: [], playlists: [] })
  const hubs = await c.get('plex').searchHubs(q, 15)
  const of = (type: string) => ((hubs.find((h) => h.type === type)?.Metadata ?? []) as Raw[])
  return c.json({
    tracks: of('track').map(toTrack),
    albums: of('album').map(toAlbum),
    artists: of('artist').map(toArtist),
    playlists: c.get('guest') ? [] : of('playlist').map(toPlaylist), // the host's playlists stay private
  })
})

app.get('/api/playlists', async (c) => {
  const mc = await c.get('plex').get('/playlists', { playlistType: 'audio' })
  return c.json(((mc.Metadata ?? []) as Raw[]).map(toPlaylist))
})

app.get('/api/playlists/:id', async (c) => {
  const plex = c.get('plex')
  const id = c.req.param('id')
  const [meta, items] = await Promise.all([plex.metadata(id), plex.get(`/playlists/${encodeURIComponent(id)}/items`)])
  if (!meta) return c.json({ error: 'Not found' }, 404)
  return c.json({ playlist: toPlaylist(meta), tracks: ((items.Metadata ?? []) as Raw[]).filter((m) => m.type === 'track').map(toTrack) })
})

// ---------- favorites: a Plex rating, so they match Plexamp's star and fill its ❤️ Tracks playlist ----------
/** Rated 4 stars or more counts as a favorite (Plexamp's star sets 5). */
app.get('/api/liked', async (c) => {
  const r = await c.get('plex').list(10, { size: 5000, filters: { 'userRating>>': '7' } })
  return c.json({ ids: r.items.map((m) => String(m.ratingKey)) })
})

app.post('/api/tracks/:id/like', async (c) => {
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'Bad track' }, 400)
  const { liked } = await c.req.json<{ liked?: boolean }>().catch(() => ({ liked: undefined }))
  await c.get('plex').send('PUT', '/:/rate', { key: id, identifier: 'com.plexapp.plugins.library', rating: liked ? 10 : -1 })
  return c.json({ ok: true })
})

app.get('/api/artists', async (c) => {
  const r = await c.get('plex').list(8, { sort: c.req.query('sort') ?? 'titleSort', start: intQ(c, 'start', 0, 1e6), size: intQ(c, 'size', 120) })
  return c.json({ items: r.items.map(toArtist), total: r.total })
})

app.get('/api/artists/:id', async (c) => {
  const plex = c.get('plex')
  const id = c.req.param('id')
  const [meta, albums, top] = await Promise.all([
    plex.metadata(id),
    plex.children(id),
    plex.list(10, { sort: 'viewCount:desc', size: 10, filters: { 'artist.id': id } }).catch(() => ({ items: [] as Raw[], total: 0 })),
  ])
  if (!meta) return c.json({ error: 'Not found' }, 404)
  return c.json({
    artist: { ...toArtist(meta), summary: meta.summary, art: meta.art },
    albums: albums.filter((a) => a.type === 'album').map(toAlbum),
    topTracks: top.items.map(toTrack),
  })
})

app.get('/api/albums', async (c) => {
  const r = await c.get('plex').list(9, { sort: c.req.query('sort') ?? 'titleSort', start: intQ(c, 'start', 0, 1e6), size: intQ(c, 'size', 120) })
  return c.json({ items: r.items.map(toAlbum), total: r.total })
})

app.get('/api/albums/:id', async (c) => {
  const plex = c.get('plex')
  const id = c.req.param('id')
  const [meta, tracks] = await Promise.all([plex.metadata(id), plex.children(id)])
  if (!meta) return c.json({ error: 'Not found' }, 404)
  return c.json({ album: { ...toAlbum(meta), summary: meta.summary, studio: meta.studio }, tracks: tracks.map(toTrack) })
})

// Genres & styles, by ARTIST. Plex Music only tags albums with ~20 broad genres and leaves about a third of
// albums untagged, while nearly every artist has a genre plus specific styles ("Indie Pop", "Pop Punk").
// So browse by the artist's tags: ids are "g<plex genre id>" or "s<plex style id>". Styles need at least
// MIN_STYLE artists to show (no near-empty tiles). Counts take one cheap query per tag, so cache them.
const MIN_STYLE = 8
const tagCache = new Map<string, { at: number; data: Promise<{ genres: Genre[]; styles: Genre[] }> }>()
async function libraryTags(plex: Plex) {
  const section = plex.section
  const key = `${plex.conn.serverUrl}|${section}`
  const hit = tagCache.get(key)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.data
  const data = (async () => {
    const dir = async (kind: 'genre' | 'style') => ((await plex.get(`/library/sections/${section}/${kind}`, { type: 8 })).Directory ?? []) as Raw[]
    const [gs, ss] = await Promise.all([dir('genre'), dir('style')])
    const count = async (kind: 'genre' | 'style', id: string) =>
      (await plex.list(8, { size: 0, filters: { [kind]: id } })).total
    const counted = async (kind: 'genre' | 'style', list: Raw[], prefix: string) => {
      const out: Genre[] = []
      for (let i = 0; i < list.length; i += 24) {
        // 24 at a time: quick, without flooding Plex
        const batch = list.slice(i, i + 24)
        const ns = await Promise.all(batch.map((d) => count(kind, String(d.key)).catch(() => 0)))
        batch.forEach((d, j) => out.push({ id: `${prefix}${d.key}`, title: String(d.title), count: ns[j] }))
      }
      return out.sort((x, y) => (y.count ?? 0) - (x.count ?? 0))
    }
    const [genres, styles] = await Promise.all([counted('genre', gs, 'g'), counted('style', ss, 's')])
    return { genres: genres.filter((g) => (g.count ?? 0) > 0 && g.title !== 'Music'), styles: styles.filter((g) => (g.count ?? 0) >= MIN_STYLE) }
  })()
  tagCache.set(key, { at: Date.now(), data })
  data.catch(() => tagCache.delete(key))
  return data
}
const tagFilter = (id: string): Record<string, string> | null => {
  const m = /^([gs])(\d+)$/.exec(id)
  return m ? { [m[1] === 'g' ? 'artist.genre' : 'artist.style']: m[2] } : null
}

app.get('/api/genres', async (c) => c.json(await libraryTags(c.get('plex'))))

app.get('/api/genres/:id', async (c) => {
  const f = tagFilter(c.req.param('id'))
  if (!f) return c.json({ error: 'Bad genre' }, 400)
  const r = await c.get('plex').list(9, { sort: 'random', size: 80, filters: f })
  return c.json({ items: r.items.map(toAlbum), total: r.total })
})

/** Genre/style radio: 100 random songs by artists with that tag (artists spaced out so it doesn't clump). */
app.get('/api/genres/:id/radio', async (c) => {
  const f = tagFilter(c.req.param('id'))
  if (!f) return c.json({ error: 'Bad genre' }, 400)
  // Built like Just Ask's genre stations: your most-played in the genre mixed in among discoveries, artists spaced
  return c.json({ tracks: await byTrackFilter(c.get('plex'), f, 100) })
})

/** Track metadata the player needs twice per play (loudness, then the file part). Per account: shared
 *  users can see different libraries. Small bounded LRU. */
const trackInfoCache = new Map<string, { track: Track; partKey?: string; streamId?: string; gain?: number; albumGain?: number; peak?: number }>()
async function trackInfo(c: Context<Env>, id: string) {
  const key = `${c.get('session').accountId}:${id}`
  const hit = trackInfoCache.get(key)
  if (hit) {
    trackInfoCache.delete(key)
    trackInfoCache.set(key, hit)
    return hit
  }
  const m = await c.get('plex').metadata(id)
  if (!m) return null
  const info = { track: toTrack(m), ...loudnessOf(m) }
  trackInfoCache.set(key, info)
  if (trackInfoCache.size > 1000) trackInfoCache.delete(trackInfoCache.keys().next().value as string)
  return info
}

app.get('/api/tracks/:id', async (c) => {
  const info = await trackInfo(c, c.req.param('id'))
  if (!info) return c.json({ error: 'Not found' }, 404)
  const { track, gain, albumGain, peak } = info
  return c.json({ track, gain, albumGain, peak })
})

/** Where a song's sound starts and ends, and how long its closing fade runs (smart crossfades), from Plex's
 *  100 ms loudness curve. The curve belongs to the file, so it's cached by audio stream, for everyone. */
const mixCache = new Map<string, MixPoints | null>()
app.get('/api/tracks/:id/mix', async (c) => {
  const info = await trackInfo(c, c.req.param('id'))
  if (!info) return c.json({ error: 'Not found' }, 404)
  const sid = info.streamId
  if (!sid) return c.json({ mix: null })
  if (!mixCache.has(sid)) {
    // Not analysed yet (or Plex is busy): answer without caching, so it's asked again next time
    const mc = await c.get('plex').get(`/library/streams/${encodeURIComponent(sid)}/levels`).catch(() => null)
    if (!mc) return c.json({ mix: null })
    const levels = ((mc.Level ?? []) as Raw[]).map((l) => Number(l.v)).filter(Number.isFinite)
    mixCache.set(sid, mixPoints(levels))
    if (mixCache.size > 2000) mixCache.delete(mixCache.keys().next().value as string)
  }
  return c.json({ mix: mixCache.get(sid) ?? null })
})

app.get('/api/similar/:id', async (c) => c.json(await similarTracks(c.get('plex'), c.req.param('id'), intQ(c, 'limit', 25, 100))))

/** Songs that travel from one song to another by sound, ending on the second (Journey Here). */
app.get('/api/journey', async (c) => {
  const from = c.req.query('from') ?? ''
  const to = c.req.query('to') ?? ''
  if (!/^\d+$/.test(from) || !/^\d+$/.test(to)) return c.json({ error: 'Bad songs' }, 400)
  return c.json(await sonicJourney(c.get('plex'), from, to, intQ(c, 'steps', 12, 60)))
})

/** Quick-launch mixes for the home hero cards. */
// Daily Mix is genuinely daily: built once per account per local day, then reused
// (so the hero card's rotating covers match what plays). New mix every morning.
async function dailyMix(plex: Plex, accountId: number): Promise<Track[]> {
  const day = dayKey()
  const hit = await db.get<{ json: string }>('SELECT json FROM daily_mix WHERE accountId = ? AND sectionId = ? AND day = ?', accountId, plex.section, day)
  if (hit) return JSON.parse(hit.json) as Track[]
  const [top, fresh, random] = await Promise.all([
    plex.list(10, { sort: 'viewCount:desc', size: 150 }),
    plex.list(10, { sort: 'addedAt:desc', size: 60 }),
    plex.list(10, { sort: 'random', size: 30 }),
  ])
  const pick = (a: Raw[], n: number) => shuffled(a).slice(0, n)
  const seen = new Set<string>()
  const tracks = spaceArtists(
    shuffled(
      [...pick(top.items, 30), ...pick(fresh.items, 12), ...pick(random.items, 8)]
        .map(toTrack)
        .filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true))),
    ),
  )
  if (tracks.length) {
    await db.run(
      'INSERT INTO daily_mix (accountId, sectionId, day, json) VALUES (?, ?, ?, ?) ON CONFLICT (accountId, sectionId) DO UPDATE SET day = excluded.day, json = excluded.json',
      accountId,
      plex.section,
      day,
      JSON.stringify(tracks),
    )
  }
  return tracks
}

/** One random song from the music library: DJ Llama's next starting point, shown on its Home card. */
app.get('/api/random-track', async (c) => {
  const r = await c.get('plex').list(10, { sort: 'random', size: 1 })
  return c.json(r.items[0] ? toTrack(r.items[0]) : null)
})

app.get('/api/mix/:kind', async (c) => {
  const plex = c.get('plex')
  const kind = c.req.param('kind')
  if (kind === 'daily') return c.json({ title: 'Daily Mix', tracks: await dailyMix(plex, c.get('session').accountId) })
  // 'sonic' = flow on from what's playing (?seed=) or, failing that, your last play; 'dj' = a random seed
  // (Home pre-picks it via /api/random-track so the card can show where the station starts).
  // Both then switch DJ mode on, which keeps topping the queue up with sonic neighbours.
  const seedId = c.req.query('seed')
  const given = seedId && /^\d+$/.test(seedId) ? await plex.metadata(seedId).catch(() => null) : null
  const seedList = given ? [given] : (kind === 'sonic' ? await plex.list(10, { sort: 'lastViewedAt:desc', size: 1 }) : await plex.list(10, { sort: 'random', size: 1 })).items
  const seed = (given?.type === 'track' ? given : seedList[0]) ?? (await plex.list(10, { sort: 'random', size: 1 })).items[0]
  if (!seed) return c.json({ title: '', tracks: [] })
  const seedTrack = toTrack(seed)
  const sim = await similarTracks(plex, seedTrack.id, 30)
  return c.json({
    title: kind === 'sonic' ? `Sonic Flow · ${seedTrack.artist}` : `DJ Llama Station · ${seedTrack.title}`,
    source: sim.source,
    tracks: spaceArtists([seedTrack, ...sim.tracks]),
  })
})

bookRoutes(app)
stateRoutes(app)
playlistRoutes(app)
stationRoutes(app)
nowPlayingRoutes(app, clientIp)

// ---------- media proxy (keeps the Plex token server-side, avoids mixed content, and makes art same-origin for canvas color extraction) ----------

app.get('/api/art', async (c) => {
  const path = c.req.query('path') ?? ''
  if (!/^\/library\/(metadata|collections)\/\d+\/(thumb|art|composite)(\/\d+)?$/.test(path) && !/^\/playlists\/\d+\/composite\/\d+$/.test(path)) {
    return c.json({ error: 'Bad art path' }, 400)
  }
  return c.get('plex').artResponse(path, intQ(c, 'w', 300, 1200))
})

app.get('/api/stream/:id', async (c) => {
  const plex = c.get('plex')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'Bad id' }, 400)
  const range = c.req.header('range')
  let upstream: Response
  if (c.req.query('transcode') === '1') {
    // Universal transcoder → MP3 for codecs browsers can't decode (ALAC, WMA, APE…)
    upstream = await plex.raw(
      '/music/:/transcode/universal/start.mp3',
      {
        path: `/library/metadata/${id}`,
        mediaIndex: 0,
        partIndex: 0,
        protocol: 'http',
        directPlay: 0,
        directStream: 0,
        musicBitrate: 320,
        session: `llamaamp-${c.get('session').accountId}-${id}`,
        offset: Number(c.req.query('offset') ?? 0) || undefined,
      },
      { signal: AbortSignal.timeout(60 * 60 * 1000) },
    )
  } else {
    const partKey = (await trackInfo(c, id))?.partKey
    if (!partKey) return c.json({ error: 'Not found' }, 404)
    upstream = await plex.raw(partKey, undefined, {
      headers: range ? { Range: range } : {},
      signal: AbortSignal.timeout(60 * 60 * 1000),
    })
  }
  if (!upstream.ok && upstream.status !== 206) return c.body(null, upstream.status as 404)
  const h = new Headers()
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const v = upstream.headers.get(k)
    if (v) h.set(k, v)
  }
  h.set('cache-control', 'private, max-age=3600')
  return new Response(upstream.body, { status: upstream.status, headers: h })
})

// ---------- avatar ----------
app.post('/api/me/avatar', async (c) => {
  const s = c.get('session')
  const b = await c.req.json<{ avatar?: string }>().catch(() => ({}) as { avatar?: string })
  if (b.avatar !== 'plex' && !isAvatarId(b.avatar)) return c.json({ error: 'Unknown avatar' }, 400)
  setAvatar(s.accountId, b.avatar)
  refreshPerson(s)
  return c.json({ ok: true, thumb: displayThumb(s) })
})

// ---------- car diagnostics: the Tesla reports what it detects (driving, GPS, media keys) to the server log ----------
const diagSeen = new Map<number, number[]>()
app.post('/api/diag', async (c) => {
  const s = c.get('session')
  const now = Date.now()
  const recent = (diagSeen.get(s.accountId) ?? []).filter((t) => now - t < 3600_000)
  if (recent.length >= 400) return c.body(null, 204)
  recent.push(now)
  diagSeen.set(s.accountId, recent)
  const b = await c.req.json().catch(() => ({}))
  console.log(`[car] ${s.username} ${JSON.stringify(b).slice(0, 600)}`)
  return c.body(null, 204)
})

// ---------- rooms & share target ----------
app.get('/api/rooms/:code', (c) => {
  const r = getRoom(c.req.param('code'))
  return r ? c.json(roomState(r)) : c.json({ error: 'That room is not active' }, 404)
})

/** Guests search the HOST's library (through the host's session token), not their own. */
function hostPlex(code: string): Plex | null {
  const s = getRoom(code)?.hostSession
  return s ? Plex.forSession(s) : null
}

app.get('/api/rooms/:code/search', async (c) => {
  const plex = hostPlex(c.req.param('code')) ?? c.get('plex')
  if (!plex) return c.json({ error: 'That room is not active' }, 404)
  const q = (c.req.query('q') ?? '').trim()
  if (!q) return c.json({ tracks: [], artists: [] })
  // Artists too, so a guest can just name one and have a song picked for them
  const hubs = await plex.searchHubs(q, 30)
  const of = (type: string) => (hubs.find((h) => h.type === type)?.Metadata ?? []) as Raw[]
  return c.json({ tracks: of('track').map(toTrack), artists: of('artist').slice(0, 2).map(toArtist) })
})

/** Songs like what the room has played, by Plex Sonic Analysis (none until the library is analysed). */
const suggestCache = new Map<string, { at: number; tracks: Track[] }>()
app.get('/api/rooms/:code/suggest', async (c) => {
  const code = c.req.param('code').toUpperCase()
  const plex = hostPlex(code)
  const room = await roomSeeds(code)
  if (!plex || !room) return c.json({ error: 'That room is not active' }, 404)
  if (!room.seeds.length) return c.json({ tracks: [] })
  const key = `${code}|${room.seeds.join(',')}`
  let hit = suggestCache.get(key)
  if (!hit || Date.now() - hit.at > 5 * 60_000) {
    hit = { at: Date.now(), tracks: await roomSuggestions(plex, room.seeds, room.exclude, 12) }
    suggestCache.set(key, hit)
    for (const [k, v] of suggestCache) if (Date.now() - v.at > 10 * 60_000) suggestCache.delete(k)
  }
  return c.json({ tracks: hit.tracks.filter((t) => !room.exclude.has(t.id)).slice(0, 8) })
})

/** A 30-second taste of a song for a guest deciding what to add: an MP3 from a third of the way in, through the
 *  host's library. The upstream is cut at 30 seconds of audio, so it can't stand in for streaming whole songs. */
const PREVIEW_S = 30
app.get('/api/rooms/:code/preview/:id', async (c) => {
  const plex = hostPlex(c.req.param('code'))
  const id = c.req.param('id')
  if (!plex) return c.json({ error: 'That room is not active' }, 404)
  if (!/^\d+$/.test(id)) return c.json({ error: 'Bad id' }, 400)
  const offset = intQ(c, 'offset', 0, 3600)
  const upstream = await plex.raw(
    '/music/:/transcode/universal/start.mp3',
    { path: `/library/metadata/${id}`, mediaIndex: 0, partIndex: 0, protocol: 'http', directPlay: 0, directStream: 0, musicBitrate: 128, session: `llamaamp-preview-${crypto.randomUUID()}`, offset },
    { signal: AbortSignal.timeout(60_000) },
  )
  if (!upstream.ok || !upstream.body) return c.body(null, (upstream.status || 502) as 404)
  // 128 kbps is 16 kB a second: pass on PREVIEW_S seconds' worth, then stop
  let left = PREVIEW_S * 16_000
  const reader = upstream.body.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const { done, value } = await reader.read()
      if (done || left <= 0) {
        void reader.cancel()
        return ctrl.close()
      }
      const chunk = value.byteLength > left ? value.subarray(0, left) : value
      left -= chunk.byteLength
      ctrl.enqueue(chunk)
    },
    cancel: () => void reader.cancel(),
  })
  return new Response(body, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'private, max-age=600' } })
})

/** Name an artist, get one of their songs: the closest to the room's sound, or one of their hits. */
app.get('/api/rooms/:code/artist-pick', async (c) => {
  const code = c.req.param('code').toUpperCase()
  const plex = hostPlex(code)
  const room = await roomSeeds(code)
  if (!plex || !room) return c.json({ error: 'That room is not active' }, 404)
  const id = c.req.query('artist') ?? ''
  if (!/^\d+$/.test(id)) return c.json({ error: 'Pick an artist' }, 400)
  const pick = await artistPick(plex, id, room.seeds, room.exclude)
  return pick ? c.json(pick) : c.json({ error: 'No songs by that artist in the library' }, 404)
})

app.get('/api/rooms/:code/art', async (c) => {
  const plex = hostPlex(c.req.param('code'))
  if (!plex) return c.get('guest') ? c.body(null, 404) : c.redirect(`/api/art?${new URL(c.req.url).searchParams}`)
  const path = c.req.query('path') ?? ''
  if (!/^\/library\/metadata\/\d+\/(thumb|art)(\/\d+)?$/.test(path)) return c.json({ error: 'Bad art path' }, 400)
  return plex.artResponse(path, intQ(c, 'w', 300, 1200))
})

// ---------- link previews (iMessage / Slack / Discord cards) ----------
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function linkPreviewTags(c: Context): string {
  const origin = originOf(c)
  let title = 'LlamaAmp'
  let description = 'The DJ Llama player for Plex — gapless, crossfaded, and shared with everyone in the room.'
  // ?v= busts Messages' preview cache whenever the artwork changes
  const image = `${origin}/og-main.png?v=7`
  const url = `${origin}${c.req.path}`
  const roomCode = c.req.path.match(/^\/room\/([A-Za-z0-9]{4})$/)?.[1]
  if (roomCode) {
    const r = getRoom(roomCode)
    if (r) {
      title = `Join ${r.name}`
      const np = r.nowPlaying ? ` Now playing: ${r.nowPlaying.title} by ${r.nowPlaying.artist}.` : ''
      description = `@${r.host.username} is hosting a jukebox (room ${r.code}). Add songs and vote on what plays next.${np}`
    } else {
      title = `Join jukebox room ${roomCode.toUpperCase()}`
      description = 'Add songs and vote on what plays next.'
    }
  }
  const tags: [string, string, string][] = [
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'LlamaAmp'],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:url', url],
    ['property', 'og:image', image],
    ['property', 'og:image:type', 'image/png'],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['property', 'og:image:alt', title],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', title],
    ['name', 'twitter:description', description],
    ['name', 'twitter:image', image],
  ]
  return tags.map(([k, n, v]) => `<meta ${k}="${n}" content="${esc(v)}" />`).join('\n    ')
}

// ---------- static SPA ----------
const webRoot = normPath(env.webDir)
const STATIC_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.h264': 'video/h264',
}
// A name-only guest's goat (public: it's shown to everyone in the room, and says nothing about them)
app.get('/avatars/guest/:file', (c) => {
  const id = c.req.param('file').match(/^([\w-]{1,32})\.svg$/)?.[1]
  if (!id) return c.body(null, 404)
  return c.body(goatSvg(id), 200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=31536000, immutable' })
})

app.get('*', async (c) => {
  const rel = normPath(decodeURIComponent(c.req.path)).replace(/^(\.\.(\/|\\|$))+/, '')
  const file = join(webRoot, rel)
  if (file.startsWith(webRoot) && rel !== '/' && !file.endsWith('/')) {
    const f = Bun.file(file)
    if (await f.exists()) {
      const ext = file.slice(file.lastIndexOf('.'))
      const immutable = rel.startsWith('/assets/')
      const headers: Record<string, string> = {
        'content-type': STATIC_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : rel.startsWith('/media/') ? 'public, max-age=86400' : 'no-cache',
        'accept-ranges': 'bytes',
      }
      // Byte ranges: Safari won't play <video> without them
      const range = c.req.header('range')?.match(/^bytes=(\d*)-(\d*)$/)
      if (range) {
        const size = f.size
        let start = range[1] ? Number(range[1]) : size - Number(range[2])
        let end = range[1] && range[2] ? Number(range[2]) : size - 1
        start = Math.max(0, start)
        end = Math.min(end, size - 1)
        if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
        return new Response(f.slice(start, end + 1), {
          status: 206,
          headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
        })
      }
      return new Response(f, { headers })
    }
  }
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found' }, 404)
  const shell = await indexShell()
  if (!shell) return c.text('LlamaAmp web build missing — run `bun run build`.', 500)
  return new Response(shell.html.replace('<!--og-->', linkPreviewTags(c)), {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': shell.csp },
  })
})

/** index.html is read once (it only changes on deploy) along with a CSP that allows its inline theme script by hash. */
let shellCache: { html: string; csp: string; build: string } | null = null
async function indexShell() {
  if (shellCache) return shellCache
  const f = Bun.file(join(webRoot, 'index.html'))
  if (!(await f.exists())) return null
  const source = await f.text()
  // Names every build file by its hash, so it changes with any of them
  const build = new Bun.CryptoHasher('sha256').update(source).digest('hex').slice(0, 12)
  const html = source.replace('</head>', `<meta name="llamaamp-build" content="${build}" /></head>`)
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${new Bun.CryptoHasher('sha256').update(m[1]).digest('base64')}'`,
  )
  const wsOrigin = env.publicOrigin ? env.publicOrigin.replace(/^http/, 'ws') : ''
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`,
    "style-src 'self' 'unsafe-inline'", // motion + React inline style attributes
    "img-src 'self' data: blob: https:", // Plex avatars live on plex.tv
    "media-src 'self' blob:",
    `connect-src 'self' blob: ${wsOrigin}`.trim(), // blob: the car's player reads pre-downloaded songs
    "font-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ')
  shellCache = { html, csp, build }
  return shellCache
}

// ---------- Bun server + WebSockets ----------
// The database first (SQLite, or Postgres; db.ts), and what's kept in memory from it, then the rooms that were open.
const store = await initDb()
await initSessions()
await Promise.all([initProfiles(), initGuests(), initAbs(), initNowPlaying()])
await restoreRooms()
console.log(`[llamaamp] storage: ${store.kind === 'postgres' ? 'Postgres' : `SQLite (${join(env.dataDir, 'llamaamp.sqlite')})`}`)
// Stopping: background writes go out first.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    void db
      .flush()
      .catch(() => {})
      .finally(() => process.exit(0))
  })
}

const server = Bun.serve<SocketData>({
  port: env.port,
  idleTimeout: 0,
  fetch(req, srv) {
    const url = new URL(req.url)
    if (url.pathname === '/ws') {
      const origin = req.headers.get('origin')
      const devOrigin = !secureCookies && origin?.startsWith('http://localhost')
      if (env.publicOrigin && origin && origin !== env.publicOrigin && !devOrigin) {
        return new Response('Bad origin', { status: 403 })
      }
      const cookie = req.headers.get('cookie') ?? ''
      const read = (name: string) => {
        const v = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1]
        return v ? decodeURIComponent(v) : undefined
      }
      const session = getSession(read(SESSION_COOKIE))
      const guest = session ? undefined : (getGuest(read(GUEST_COOKIE)) ?? undefined)
      if (!session && !guest) return new Response('Not signed in', { status: 401 })
      if (srv.upgrade(req, { data: { connId: crypto.randomUUID(), session, guest } })) return
      return new Response('Upgrade failed', { status: 400 })
    }
    return app.fetch(req, { server: srv })
  },
  websocket: {
    open: onOpen,
    close: onClose,
    message: onMessage,
    idleTimeout: 120,
    sendPings: true,
  },
})
bindServer(server)

console.log(`[llamaamp] listening on :${server.port} (origin ${env.publicOrigin || 'auto'})`)
