// DJ Mode similarity engine.
//
// 1. Plex Sonic Analysis: /library/metadata/{id}/nearest returns acoustic
//    neighbours straight from Plex's own embedding index (with `distance`).
// 2. Fallback when the library hasn't been sonically analysed: a weighted
//    tag-similarity over album metadata —
//      sim(a, b) = 0.45·J(genres∪styles) + 0.25·J(moods) + 0.15·e^(−|Δyear|/8) + 0.15·[same artist ? 0.4 : 1]·pop
//    where J is Jaccard overlap. Same-artist is damped so stations travel.
import type { Track } from '../shared/types'
import { type Plex, type PlexTag, type Raw, toTrack } from './plex'
import { evenly, shuffled } from '../shared/queue'

const tagSet = (m: Raw | null, key: string) =>
  new Set(((m?.[key] ?? []) as PlexTag[]).map((t) => t.tag.toLowerCase()))

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / (a.size + b.size - inter)
}

async function sonicNeighbours(plex: Plex, id: string, limit: number, maxDistance = 0.25): Promise<Track[]> {
  try {
    const mc = await plex.get(`/library/metadata/${encodeURIComponent(id)}/nearest`, {
      limit,
      maxDistance,
      excludeParentID: -1,
    })
    return ((mc.Metadata ?? []) as Raw[]).map(toTrack).filter((t) => t.id !== id)
  } catch {
    return []
  }
}

async function fallbackNeighbours(plex: Plex, id: string, limit: number): Promise<Track[]> {
  const seed = await plex.metadata(id)
  if (!seed) return []
  const album = seed.parentRatingKey ? await plex.metadata(String(seed.parentRatingKey)) : null
  const seedGenres = new Set([...tagSet(album, 'Genre'), ...tagSet(album, 'Style')])
  const seedMoods = tagSet(album, 'Mood')
  const seedYear = Number(album?.year ?? seed.parentYear ?? 0)

  // Candidate albums: share the seed album's top genres
  const genreIds = ((album?.Genre ?? []) as PlexTag[]).slice(0, 2).map((g) => g.id).filter(Boolean)
  const pools = await Promise.all(
    (genreIds.length ? genreIds : [undefined]).map((gid) =>
      plex
        .list(9, { sort: 'random', size: 40, filters: gid ? { genre: String(gid) } : {} })
        .then((r) => r.items)
        .catch(() => [] as Raw[]),
    ),
  )
  const seen = new Set<string>([String(seed.parentRatingKey)])
  const candidates = pools.flat().filter((a) => {
    const k = String(a.ratingKey)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })

  // Pull full tags for a manageable shortlist
  const detailed = await Promise.all(candidates.slice(0, 24).map((a) => plex.metadata(String(a.ratingKey)).catch(() => null)))
  const maxPop = Math.max(1, ...detailed.map((a) => Number(a?.viewCount ?? 0)))
  const scored = detailed
    .filter((a): a is Raw => !!a)
    .map((a) => {
      const g = new Set([...tagSet(a, 'Genre'), ...tagSet(a, 'Style')])
      const year = Number(a.year ?? 0)
      const sameArtist = String(a.parentRatingKey) === String(seed.grandparentRatingKey)
      const pop = Number(a.viewCount ?? 0) / maxPop
      const s =
        0.45 * jaccard(seedGenres, g) +
        0.25 * jaccard(seedMoods, tagSet(a, 'Mood')) +
        0.15 * (seedYear && year ? Math.exp(-Math.abs(seedYear - year) / 8) : 0.3) +
        0.15 * (sameArtist ? 0.4 : 1) * (0.5 + 0.5 * pop)
      return { a, s }
    })
    .sort((x, y) => y.s - x.s)
    .slice(0, Math.max(4, Math.ceil(limit / 2)))

  const tracks: Track[] = []
  await Promise.all(
    scored.map(async ({ a, s }) => {
      const kids = await plex.children(String(a.ratingKey)).catch(() => [] as Raw[])
      const pick = shuffled(kids).slice(0, 2)
      for (const k of pick) tracks.push({ ...toTrack(k), distance: 1 - s })
    }),
  )
  return tracks.sort((x, y) => (x.distance ?? 1) - (y.distance ?? 1)).slice(0, limit)
}

export async function similarTracks(plex: Plex, id: string, limit = 25): Promise<{ tracks: Track[]; source: 'sonic' | 'metadata' }> {
  const sonic = await sonicNeighbours(plex, id, limit)
  if (sonic.length >= 3) return { tracks: sonic, source: 'sonic' }
  return { tracks: await fallbackNeighbours(plex, id, limit), source: 'metadata' }
}

// ---------- sonic journeys ----------

/** The songs that carry the sound from one song to another, step by step (Plex Sonic Analysis'
 *  computePath), ending on the destination. Plex picks the length itself, longer the further apart the two
 *  songs are (15 to 40+ songs); `steps` thins it evenly to that many songs between. Empty when the library
 *  isn't analysed or Plex finds no path. */
export async function sonicJourney(plex: Plex, fromId: string, toId: string, steps = 12): Promise<{ tracks: Track[]; total: number }> {
  try {
    const mc = await plex.get(`/library/sections/${encodeURIComponent(plex.section)}/computePath`, { startID: fromId, endID: toId })
    const path = ((mc.Metadata ?? []) as Raw[]).map(toTrack)
    const end = path.at(-1)
    if (path.length < 2 || path[0].id !== fromId || end?.id !== toId) return { tracks: [], total: 0 }
    const between = path.slice(1, -1)
    return { tracks: [...evenly(between, steps), end], total: between.length }
  } catch {
    return { tracks: [], total: 0 }
  }
}

// ---------- jukebox rooms ----------

/** Songs that sound like what a room has played (most recent songs first), from Plex Sonic Analysis only:
 *  a song near several of them ranks first, then the closest. Empty until the library is analysed. */
export async function roomSuggestions(plex: Plex, seeds: string[], exclude: Set<string>, limit = 8): Promise<Track[]> {
  const near = await Promise.all(seeds.map((id) => sonicNeighbours(plex, id, 12)))
  const found = new Map<string, { t: Track; hits: number; dist: number }>()
  for (const list of near)
    for (const t of list) {
      if (exclude.has(t.id)) continue
      const f = found.get(t.id) ?? { t, hits: 0, dist: 0 }
      f.hits++
      f.dist += t.distance ?? 1
      found.set(t.id, f)
    }
  const ranked = [...found.values()].sort((a, b) => b.hits - a.hits || a.dist / a.hits - b.dist / b.hits)
  // No more than two by one artist, so the list travels
  const perArtist = new Map<string, number>()
  const out: Track[] = []
  for (const { t } of ranked) {
    const n = perArtist.get(t.artist) ?? 0
    if (n >= 2) continue
    perArtist.set(t.artist, n + 1)
    out.push(t)
    if (out.length >= limit) break
  }
  return out
}

/** One song by an artist for the room: the one that sounds most like what's been playing, if Sonic Analysis
 *  has one close enough, otherwise one of their biggest hits (Last.fm listener counts). */
export async function artistPick(plex: Plex, artistId: string, seeds: string[], exclude: Set<string>): Promise<{ track: Track; why: 'sonic' | 'hit' } | null> {
  const near = (await Promise.all(seeds.slice(0, 3).map((id) => sonicNeighbours(plex, id, 100, 0.5)))).flat()
  const fits = near.filter((t) => t.artistId === artistId && !exclude.has(t.id)).sort((a, b) => (a.distance ?? 1) - (b.distance ?? 1))
  if (fits[0]) return { track: fits[0], why: 'sonic' }
  const top = await plex.list(10, { sort: 'ratingCount:desc', size: 20, filters: { 'artist.id': artistId } }).catch(() => ({ items: [] as Raw[] }))
  const tracks = top.items.map(toTrack)
  const fresh = tracks.filter((t) => !exclude.has(t.id))
  const pool = (fresh.length ? fresh : tracks).slice(0, 5)
  return pool.length ? { track: pool[Math.floor(Math.random() * pool.length)], why: 'hit' } : null
}
