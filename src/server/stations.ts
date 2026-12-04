// "Just Ask" stations: turn a plain-language request ("play Christmas music", "jazz",
// "something chill", "90s") into songs from the Plex library, and the home-screen tiles that
// front the common ones. Three layers, cheapest first:
//   1. Rules — a word map to the Plex library's own genre / style / mood / decade filters.
//   2. DJ Llama's brain (optional) — Claude names ~25 fitting songs, matched to the library
//      (the Plexamp "Sonic Sage" idea, on our own key). Only for phrases the rules don't catch.
//   3. Library search of the raw words, so a station never comes back empty.
// Rule stations re-query each time (fresh + varied); only the model's picks are cached.
import type { Hono } from 'hono'
import type { Track } from '../shared/types'
import { dice, normalize } from '../shared/fuzzy'
import { shuffled, spaceArtists } from '../shared/queue'
import { db } from './db'
import { env } from './env'
import { type Plex, type Raw, toTrack } from './plex'
import type { Session } from './sessions'

type Env = { Variables: { session: Session; plex: Plex } }

// ---------- Title Case (toasts/labels rule), small words stay lowercase unless first ----------
const SMALL = new Set(['a', 'an', 'and', 'the', 'of', 'to', 'in', 'on', 'for', 'with', 'at', 'by', 'from', 'or', 'nor', 'but', 'vs'])
export function titleCase(s: string): string {
  const words = s.trim().replace(/\s+/g, ' ').split(' ')
  return words
    .map((w, i) => {
      const lw = w.toLowerCase()
      if (i > 0 && SMALL.has(lw)) return lw
      return lw.charAt(0).toUpperCase() + lw.slice(1)
    })
    .join(' ')
    .slice(0, 60)
}

// ---------- the library's own genre / style / mood tags, so rules map onto what's really there ----------
export interface Vocab {
  artistGenres: Map<string, string>
  artistStyles: Map<string, string>
  albumGenres: Map<string, string>
  albumMoods: Map<string, string>
  trackMoods: Map<string, string>
}
const EMPTY_VOCAB: Vocab = { artistGenres: new Map(), artistStyles: new Map(), albumGenres: new Map(), albumMoods: new Map(), trackMoods: new Map() }

const vocabCache = new Map<string, { at: number; data: Promise<Vocab> }>()
async function libraryVocab(plex: Plex): Promise<Vocab> {
  const key = `${plex.conn.serverUrl}|${plex.section}`
  const hit = vocabCache.get(key)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.data
  const data = (async (): Promise<Vocab> => {
    const dir = async (kind: 'genre' | 'style' | 'mood', type: 8 | 9 | 10) => {
      const mc = await plex.get(`/library/sections/${plex.section}/${kind}`, { type }).catch(() => ({}) as Raw)
      const out = new Map<string, string>()
      for (const d of (mc.Directory ?? []) as Raw[]) if (d.title && d.key != null) out.set(String(d.title).toLowerCase(), String(d.key))
      return out
    }
    const [artistGenres, artistStyles, albumGenres, albumMoods, trackMoods] = await Promise.all([
      dir('genre', 8),
      dir('style', 8),
      dir('genre', 9),
      dir('mood', 9),
      dir('mood', 10),
    ])
    return { artistGenres, artistStyles, albumGenres, albumMoods, trackMoods }
  })()
  vocabCache.set(key, { at: Date.now(), data })
  data.catch(() => vocabCache.delete(key))
  return data
}

/** First tag id whose name matches one of `names` (exact, then as a whole word inside a longer tag). */
export function tagId(map: Map<string, string>, names: string[]): string | null {
  for (const n of names) if (map.has(n)) return map.get(n)!
  for (const n of names) {
    const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
    for (const [title, id] of map) if (re.test(title)) return id
  }
  return null
}

// ---------- building tracks from a Plex filter ----------
type Filter = Record<string, string>

/** Songs whose artist carries a genre/style tag (or any track-level filter): your most-played in that slice
 *  lead, the rest are random discovery, artists spaced out. */
export async function byTrackFilter(plex: Plex, filter: Filter, size = 90): Promise<Track[]> {
  const [rnd, top] = await Promise.all([
    plex.list(10, { sort: 'random', size: 100, filters: filter }).catch(() => ({ items: [] as Raw[], total: 0 })),
    plex.list(10, { sort: 'viewCount:desc', size: 40, filters: filter }).catch(() => ({ items: [] as Raw[], total: 0 })),
  ])
  const seen = new Set<string>()
  const take = (arr: Raw[]) => arr.map(toTrack).filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)))
  const favs = take(top.items).slice(0, 20)
  const disc = take(rnd.items)
  // One favourite every few discoveries, so it feels like your library without playing the same hits every time
  const out: Track[] = []
  let fi = 0
  let di = 0
  while (fi < favs.length || di < disc.length) {
    for (let k = 0; k < 3 && di < disc.length; k++) out.push(disc[di++])
    if (fi < favs.length) out.push(favs[fi++])
  }
  return spaceArtists(out).slice(0, size)
}

/** Songs from albums that match an album-level filter (decade, mood, holiday genre): a few from each of a
 *  shuffled set of albums, most-played albums first for a taste lean. */
async function byAlbumFilter(plex: Plex, filter: Filter, size = 60, keep: (album: Raw) => boolean = () => true): Promise<Track[]> {
  const [rnd, top] = await Promise.all([
    plex.list(9, { sort: 'random', size: 40, filters: filter }).catch(() => ({ items: [] as Raw[], total: 0 })),
    plex.list(9, { sort: 'viewCount:desc', size: 14, filters: filter }).catch(() => ({ items: [] as Raw[], total: 0 })),
  ])
  const seen = new Set<string>()
  const albums: Raw[] = []
  for (const a of [...top.items, ...rnd.items]) {
    const k = String(a.ratingKey)
    if (!seen.has(k) && keep(a)) {
      seen.add(k)
      albums.push(a)
    }
  }
  const lists = await Promise.all(albums.slice(0, 18).map((a) => plex.children(String(a.ratingKey)).catch(() => [] as Raw[])))
  const tracks: Track[] = []
  for (const kids of lists) for (const k of shuffled(kids).slice(0, 3)) tracks.push(toTrack(k))
  return spaceArtists(tracks).slice(0, size)
}

/** Last resort: search the raw words across the library and play what comes back. */
async function searchStation(plex: Plex, phrase: string): Promise<Track[]> {
  const tracks = await plex.searchTracks(phrase, 50).catch(() => [] as Track[])
  return spaceArtists(tracks).slice(0, 60)
}

// ---------- genre / mood resolution (prefer the richest tag source the library has) ----------
function genreTracks(plex: Plex, vocab: Vocab, names: string[]): Promise<Track[]> | null {
  const g = tagId(vocab.artistGenres, names)
  if (g) return byTrackFilter(plex, { 'artist.genre': g })
  const s = tagId(vocab.artistStyles, names)
  if (s) return byTrackFilter(plex, { 'artist.style': s })
  const ag = tagId(vocab.albumGenres, names)
  if (ag) return byAlbumFilter(plex, { genre: ag })
  return null
}
function moodTracks(plex: Plex, vocab: Vocab, names: string[]): Promise<Track[]> | null {
  const t = tagId(vocab.trackMoods, names)
  if (t) return byTrackFilter(plex, { mood: t })
  const a = tagId(vocab.albumMoods, names)
  if (a) return byAlbumFilter(plex, { mood: a })
  return null
}

// ---------- DJ Llama's brain: Claude names songs, we match them to the library ----------
const DJ_SYSTEM =
  'You are a music DJ building a playlist from a personal music library. The user names a mood, occasion, season, ' +
  'artist-like, or genre. Reply with ONLY a JSON object, no prose, no code fences, shaped exactly: ' +
  '{"title":"<=4 word playlist name in Title Case","songs":[{"artist":"Artist Name","title":"Song Title"}]}. ' +
  'Give 25 real, well-known songs that genuinely fit. Vary the artists. No explanations.'

interface DjSongs {
  title: string
  songs: { artist: string; title: string }[]
}

export function parseSongs(text: string): DjSongs | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const obj = JSON.parse(text.slice(start, end + 1)) as Partial<DjSongs>
    const songs = (obj.songs ?? [])
      .filter((s) => s && typeof s.artist === 'string' && typeof s.title === 'string' && s.title.trim())
      .map((s) => ({ artist: String(s.artist).slice(0, 120), title: String(s.title).slice(0, 160) }))
    if (!songs.length) return null
    return { title: typeof obj.title === 'string' ? obj.title : '', songs }
  } catch {
    return null
  }
}

async function askClaude(phrase: string): Promise<DjSongs | null> {
  if (!env.anthropicKey) return null
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.anthropicKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: env.anthropicModel,
        max_tokens: 2048,
        thinking: { type: 'disabled' },
        system: DJ_SYSTEM,
        messages: [{ role: 'user', content: phrase.slice(0, 200) }],
      }),
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { content?: { type: string; text?: string }[] }
    const text = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    return parseSongs(text)
  } catch {
    return null
  }
}

async function bestMatch(plex: Plex, s: { artist: string; title: string }): Promise<Track | null> {
  const cands = await plex.searchTracks(`${s.artist} ${s.title}`.trim(), 5).catch(() => [] as Track[])
  let best: Track | null = null
  let bestScore = 0
  for (const c of cands) {
    const score = 0.6 * dice(s.title, c.title) + 0.4 * dice(s.artist, c.artist)
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  return bestScore >= 0.5 ? best : null
}

/** Match the model's song names to real library tracks (a few at a time, so Plex isn't flooded). */
async function matchSongs(plex: Plex, songs: { artist: string; title: string }[]): Promise<Track[]> {
  const out: Track[] = []
  const seen = new Set<string>()
  const list = songs.slice(0, 25)
  for (let i = 0; i < list.length; i += 5) {
    const found = await Promise.all(list.slice(i, i + 5).map((s) => bestMatch(plex, s)))
    for (const t of found) if (t && !seen.has(t.id)) (seen.add(t.id), out.push(t))
  }
  return out
}

interface Built {
  title: string
  tracks: Track[]
  source: 'library' | 'dj' | 'search'
}

async function djBrain(plex: Plex, phrase: string, cacheKey: string): Promise<Built | null> {
  if (!env.anthropicKey) return null
  const section = plex.section
  const cached = await db
    .get<{ title: string; json: string; createdAt: number }>('SELECT title, json, createdAt FROM station_cache WHERE sectionId = ? AND q = ?', section, cacheKey)
    .catch(() => null)
  if (cached && Date.now() - cached.createdAt < 7 * 864e5) {
    const tracks = JSON.parse(cached.json) as Track[]
    if (tracks.length) return { title: cached.title, tracks, source: 'dj' }
  }
  const picks = await askClaude(phrase)
  if (!picks) return null
  const matched = await matchSongs(plex, picks.songs)
  if (matched.length < 5) return null
  const title = titleCase(picks.title || phrase)
  const tracks = spaceArtists(matched).slice(0, 40)
  db.later(
    'INSERT INTO station_cache (sectionId, q, title, json, createdAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT (sectionId, q) DO UPDATE SET title = excluded.title, json = excluded.json, createdAt = excluded.createdAt',
    section,
    cacheKey,
    title,
    JSON.stringify(tracks),
    Date.now(),
  )
  return { title, tracks, source: 'dj' }
}

// ---------- the station catalog (home tiles + the words that route to each) ----------
interface StationDef {
  id: string
  title: string
  /** lucide icon key the client maps (see JustAsk.tsx) */
  icon: string
  keywords: string[]
  /** shown/boosted while in season: [fromMonth, fromDay] .. [toMonth, toDay], 1-based month */
  season?: { from: [number, number]; to: [number, number] }
  /** a phrase to hand the brain / search when the library has no matching tag */
  phrase?: string
  build(plex: Plex, vocab: Vocab): Promise<Track[]>
  available(vocab: Vocab, hasBrain: boolean): boolean
}

const genreDef = (id: string, title: string, icon: string, names: string[], keywords?: string[]): StationDef => ({
  id,
  title,
  icon,
  keywords: keywords ?? names,
  phrase: `the best ${title.toLowerCase()} songs`,
  build: (plex, vocab) => genreTracks(plex, vocab, names) ?? Promise.resolve([]),
  available: (vocab, hasBrain) => hasBrain || !!(tagId(vocab.artistGenres, names) || tagId(vocab.artistStyles, names) || tagId(vocab.albumGenres, names)),
})

const moodDef = (id: string, title: string, icon: string, moods: string[], genres: string[], keywords: string[]): StationDef => ({
  id,
  title,
  icon,
  keywords,
  phrase: `${title.toLowerCase()} songs`,
  build: (plex, vocab) => moodTracks(plex, vocab, moods) ?? genreTracks(plex, vocab, genres) ?? Promise.resolve([]),
  available: (vocab, hasBrain) =>
    hasBrain ||
    !!(tagId(vocab.trackMoods, moods) || tagId(vocab.albumMoods, moods) || tagId(vocab.artistGenres, genres) || tagId(vocab.artistStyles, genres)),
})

const CHRISTMAS: string[] = ['christmas', 'xmas', 'holiday', 'holidays', 'carol', 'carols', 'santa', 'noel', 'festive']

// Plex files every holiday album under one "Holiday" genre: "Halloween Howls: Fun & Scary
// Music" played Ghostbusters on the Christmas station. Albums named for another holiday stay out.
const OTHER_HOLIDAY = /\b(halloween|spooky|scary|haunted|horror|monster|monsters|trick or treat|thanksgiving|easter|valentine'?s?|st\.? patrick'?s?|independence day|4th of july|fourth of july)\b/i
export const christmasAlbum = (album: { title?: unknown; parentTitle?: unknown }) =>
  !OTHER_HOLIDAY.test(`${album.title ?? ''} ${album.parentTitle ?? ''}`)

export const CATALOG: StationDef[] = [
  {
    id: 'christmas',
    title: 'Christmas',
    icon: 'snowflake',
    keywords: CHRISTMAS,
    season: { from: [11, 1], to: [12, 31] },
    phrase: 'classic Christmas and holiday songs',
    build: (plex, vocab) => {
      const g = tagId(vocab.albumGenres, CHRISTMAS)
      if (g) return byAlbumFilter(plex, { genre: g }, 60, christmasAlbum)
      const a = tagId(vocab.artistGenres, CHRISTMAS) ?? tagId(vocab.artistStyles, CHRISTMAS)
      if (a) return byTrackFilter(plex, { 'artist.genre': a })
      return Promise.resolve([])
    },
    available: (vocab, hasBrain) => hasBrain || !!(tagId(vocab.albumGenres, CHRISTMAS) || tagId(vocab.artistGenres, CHRISTMAS) || tagId(vocab.artistStyles, CHRISTMAS)),
  },
  {
    id: 'classics',
    title: 'Classics',
    icon: 'disc',
    keywords: ['classics', 'classic', 'oldies', 'throwback', 'throwbacks', 'old school', 'golden oldies'],
    phrase: 'classic hits from the 60s 70s 80s and 90s',
    build: (plex) => byAlbumFilter(plex, { 'year<<': '1999', 'year>>': '1940' }),
    available: () => true,
  },
  {
    id: 'fresh',
    title: 'Fresh',
    icon: 'sparkles',
    keywords: ['fresh', 'recent', 'new', 'newest', 'latest', 'current', 'new music'],
    phrase: 'popular new songs',
    build: (plex) => byAlbumFilter(plex, { 'year>>': String(new Date().getFullYear() - 3) }),
    available: () => true,
  },
  genreDef('jazz', 'Jazz', 'music', ['jazz']),
  genreDef('rap', 'Rap', 'mic', ['hip hop', 'hip-hop', 'rap', 'hip hop/rap'], ['hip hop', 'hip-hop', 'rap', 'hiphop']),
  genreDef('country', 'Country', 'guitar', ['country']),
  genreDef('rock', 'Rock', 'flame', ['rock', 'classic rock', 'hard rock']),
  genreDef('pop', 'Pop', 'star', ['pop']),
  genreDef('soul', 'Soul & R&B', 'radio', ['r&b', 'rnb', 'rhythm and blues', 'soul', 'r&b/soul'], ['soul', 'rnb', 'rhythm', 'motown']),
  moodDef('chill', 'Chill', 'coffee', ['chill', 'chillout', 'relaxed', 'mellow', 'calm', 'laid-back'], ['chillout', 'downtempo', 'ambient', 'lo-fi'], ['chill', 'relax', 'relaxing', 'mellow', 'calm', 'lofi']),
  moodDef('party', 'Party', 'party', ['party', 'energetic', 'fun', 'upbeat'], ['dance', 'edm', 'pop'], ['party', 'dance', 'upbeat', 'hype', 'energetic']),
  moodDef('love', 'Love Songs', 'heart', ['romantic', 'love', 'sensual', 'sentimental'], ['romance'], ['love', 'romance', 'romantic', 'slow jams', 'date night']),
  {
    id: 'kids',
    title: 'Kids',
    icon: 'baby',
    keywords: ['kids', 'children', "children's", 'family', 'kid'],
    phrase: 'fun kids and family songs',
    build: (plex, vocab) => genreTracks(plex, vocab, ["children's", 'children', 'kids']) ?? Promise.resolve([]),
    available: (vocab, hasBrain) => hasBrain || !!(tagId(vocab.artistGenres, ["children's", 'children']) || tagId(vocab.albumGenres, ["children's", 'children'])),
  },
]

// ---------- in-season check + free-text routing ----------
export function inSeason(def: StationDef, now = new Date()): boolean {
  if (!def.season) return false
  const md = (m: number, d: number) => m * 100 + d
  const cur = md(now.getMonth() + 1, now.getDate())
  const from = md(...def.season.from)
  const to = md(...def.season.to)
  return from <= to ? cur >= from && cur <= to : cur >= from || cur <= to
}

/** An era/decade ask → an album year filter. Handles "90s", "1980s", "2000s", "eighties", "classics", "fresh". */
export function eraFromText(raw: string, norm: string): { title: string; filter: Filter } | null {
  const named: Record<string, number> = { sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990 }
  for (const [w, dec] of Object.entries(named)) if (norm.includes(w)) return { title: `${dec}s`, filter: { decade: String(dec) } }
  const m = /\b(19|20)?(\d0)s\b/.exec(raw.toLowerCase())
  if (m) {
    const two = Number(m[2])
    const century = m[1] ? Number(`${m[1]}00`) : two >= 30 ? 1900 : 2000
    const dec = century + two
    if (dec >= 1940 && dec <= new Date().getFullYear()) return { title: `${dec}s`, filter: { decade: String(dec) } }
  }
  if (/\b(classics?|oldies|throwback|old school|golden)\b/.test(norm)) return { title: 'Classics', filter: { 'year<<': '1999', 'year>>': '1940' } }
  if (/\b(fresh|recent|latest|newest|new music|current)\b/.test(norm)) return { title: 'Fresh', filter: { 'year>>': String(new Date().getFullYear() - 3) } }
  return null
}

/** Best catalog station for free-text: the one most of whose keywords appear as whole words in the ask. */
export function matchDef(norm: string): StationDef | null {
  const words = new Set(norm.split(' ').filter(Boolean))
  let best: StationDef | null = null
  let bestScore = 0
  for (const def of CATALOG) {
    let score = 0
    for (const kw of def.keywords) {
      const parts = normalize(kw).split(' ').filter(Boolean)
      if (parts.length && parts.every((p) => words.has(p))) score += parts.length
    }
    if (score > bestScore) {
      bestScore = score
      best = def
    }
  }
  return bestScore > 0 ? best : null
}

export function stationRoutes(app: Hono<Env>) {
  // The home tiles: the stations this library can actually fill, in-season ones first.
  app.get('/api/stations', async (c) => {
    const plex = c.get('plex')
    const vocab = await libraryVocab(plex).catch(() => EMPTY_VOCAB)
    const hasBrain = !!env.anthropicKey
    const shown = CATALOG.filter((d) => d.available(vocab, hasBrain))
    const ordered = [...shown].sort((a, b) => Number(inSeason(b)) - Number(inSeason(a)))
    return c.json({
      season: ordered.find((d) => inSeason(d))?.title ?? null,
      stations: ordered.map((d) => ({ id: d.id, title: d.title, icon: d.icon, seasonal: inSeason(d) })),
    })
  })

  // Resolve one ask — by tile id (?id=) or free text (?q=) — into songs to play.
  app.get('/api/station', async (c) => {
    const plex = c.get('plex')
    const id = (c.req.query('id') ?? '').trim()
    const phrase = (c.req.query('q') ?? '').trim().slice(0, 200)
    const vocab = await libraryVocab(plex).catch(() => EMPTY_VOCAB)

    if (id) {
      const def = CATALOG.find((d) => d.id === id)
      if (!def) return c.json({ error: 'Unknown Station' }, 404)
      let tracks = await def.build(plex, vocab).catch(() => [] as Track[])
      if (tracks.length < 5 && def.phrase) {
        const dj = await djBrain(plex, def.phrase, `id:${id}`)
        if (dj?.tracks.length) return c.json(dj)
        const s = await searchStation(plex, def.phrase)
        if (s.length) tracks = s
      }
      if (!tracks.length) return c.json({ error: `No ${def.title} Music Found` }, 404)
      return c.json({ title: def.title, tracks, source: 'library' } satisfies Built)
    }

    const norm = normalize(phrase)
    if (!norm) return c.json({ error: "Say What You'd Like to Hear" }, 400)

    const era = eraFromText(phrase, norm)
    if (era) {
      const tracks = await byAlbumFilter(plex, era.filter)
      if (tracks.length) return c.json({ title: era.title, tracks, source: 'library' } satisfies Built)
    }
    const def = matchDef(norm)
    if (def) {
      const tracks = await def.build(plex, vocab).catch(() => [] as Track[])
      if (tracks.length) return c.json({ title: def.title, tracks, source: 'library' } satisfies Built)
    }
    const dj = await djBrain(plex, phrase, norm)
    if (dj?.tracks.length) return c.json(dj)
    const found = await searchStation(plex, phrase)
    if (found.length) return c.json({ title: titleCase(phrase), tracks: found, source: 'search' } satisfies Built)
    return c.json({ error: "I Couldn't Find Anything for That" }, 404)
  })
}
