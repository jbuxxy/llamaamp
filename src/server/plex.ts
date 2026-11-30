// Plex Media Server REST client, scoped to one session's server + token.
import type { Album, Artist, Playlist, Track } from '../shared/types'
import { env } from './env'
import { plexHeaders } from './plex-auth'

export interface PlexTag {
  id?: number
  tag: string
}

// biome-ignore lint/suspicious/noExplicitAny: raw Plex payloads
export type Raw = Record<string, any>

export class PlexError extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg)
  }
}

interface PlexConn {
  serverUrl: string
  token: string
  sectionId: string | null
}

export class Plex {
  /** A client for this session's server; pass another section (e.g. the audiobook library) to scope it. */
  static forSession(s: { serverUrl: string; token: string; sectionId: string | null }, sectionId: string | null = s.sectionId): Plex {
    return new Plex({ serverUrl: s.serverUrl, token: s.token, sectionId })
  }

  /** Proxied, resized Plex artwork (callers validate `path`). */
  async artResponse(path: string, width: number, maxAge = 604800): Promise<Response> {
    const res = await this.raw('/photo/:/transcode', { width, height: width, minSize: 1, upscale: 1, url: path })
    if (!res.ok || !res.body) return new Response(null, { status: 404 })
    return new Response(res.body, {
      headers: { 'content-type': res.headers.get('content-type') ?? 'image/jpeg', 'cache-control': `private, max-age=${maxAge}` },
    })
  }

  constructor(public conn: PlexConn) {}

  get section(): string {
    if (!this.conn.sectionId) throw new PlexError(409, 'No music library selected')
    return this.conn.sectionId
  }

  url(path: string, params?: Record<string, string | number | undefined>): string {
    const u = new URL(path, this.conn.serverUrl)
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) u.searchParams.set(k, String(v))
    return u.toString()
  }

  async raw(path: string, params?: Record<string, string | number | undefined>, init?: RequestInit) {
    return fetch(this.url(path, params), {
      ...init,
      headers: { ...plexHeaders({ 'X-Plex-Token': this.conn.token }), ...(init?.headers as Record<string, string>) },
      signal: init?.signal ?? AbortSignal.timeout(15000),
    })
  }

  /** Write call (POST/PUT/DELETE); returns the MediaContainer if Plex sent one. */
  async send(method: 'POST' | 'PUT' | 'DELETE', path: string, params?: Record<string, string | number | undefined>): Promise<Raw> {
    const res = await this.raw(path, params, { method, headers: { Accept: 'application/json' } })
    if (!res.ok) throw new PlexError(res.status, `Plex ${method} ${path} → ${res.status}`)
    const text = await res.text()
    return text ? ((JSON.parse(text) as Raw).MediaContainer ?? {}) : {}
  }

  /** Mark played / unplayed (best effort). */
  scrobble(id: string, played = true) {
    return this.raw(played ? '/:/scrobble' : '/:/unscrobble', { identifier: 'com.plexapp.plugins.library', key: id }).catch(() => null)
  }

  async get(path: string, params?: Record<string, string | number | undefined>): Promise<Raw> {
    const res = await this.raw(path, params)
    if (!res.ok) throw new PlexError(res.status, `Plex ${path} → ${res.status}`)
    const text = await res.text()
    if (!text) return {}
    return (JSON.parse(text) as Raw).MediaContainer ?? {}
  }

  async musicSections(): Promise<{ id: string; title: string }[]> {
    const mc = await this.get('/library/sections')
    return ((mc.Directory ?? []) as Raw[])
      .filter((d) => d.type === 'artist')
      .filter((d) => env.plexMusicSectionIds.length === 0 || env.plexMusicSectionIds.includes(String(d.key)))
      .map((d) => ({ id: String(d.key), title: d.title }))
  }

  /** First guess at which library is music and which is audiobooks, from what's in them, so a
   *  one-library account (books only, or music only) starts right without being asked.
   *  Signals, strongest first: an audiobook agent (Audnexus etc.), the library's name, then
   *  track length (audiobook files run tens of minutes to hours; songs a few minutes). */
  async guessLibraries(): Promise<{ music: string | null; books: string | null }> {
    const mc = await this.get('/library/sections')
    const secs = ((mc.Directory ?? []) as Raw[])
      .filter((d) => d.type === 'artist')
      .filter((d) => env.plexMusicSectionIds.length === 0 || env.plexMusicSectionIds.includes(String(d.key)))
    const nameIsBook = (t: string) => /audio ?books?|\bbooks?\b|audible|spoken/i.test(t)
    const medianMinutes = async (id: string) => {
      const r = await this.get(`/library/sections/${id}/all`, { type: 10, sort: 'random', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 40 }).catch(() => ({}) as Raw)
      const d = ((r.Metadata ?? []) as Raw[]).map((m) => Number(m.duration) || 0).filter((x) => x > 0).sort((a, b) => a - b)
      return d.length ? d[Math.floor(d.length / 2)] / 60000 : null
    }
    const kinds = await Promise.all(
      secs.map(async (d) => {
        const id = String(d.key)
        if (/audnexus|audiobook|audible/i.test(String(d.agent ?? ''))) return { id, book: true, sure: true }
        const mins = await medianMinutes(id)
        if (mins !== null) return { id, book: mins > 20, sure: mins > 20 || !nameIsBook(String(d.title)) }
        return { id, book: nameIsBook(String(d.title)), sure: false } // empty library: go by name
      }),
    )
    const titles = new Map(secs.map((d) => [String(d.key), String(d.title)]))
    const byName = (k: { id: string }) => (/^music$/i.test(titles.get(k.id) ?? '') ? 0 : 1)
    const music = kinds.filter((k) => !k.book).sort((a, b) => byName(a) - byName(b))[0]?.id ?? null
    const books = kinds.filter((k) => k.book).sort((a, b) => Number(b.sure) - Number(a.sure))[0]?.id ?? null
    return { music, books }
  }

  // ---------- queries ----------

  async list(type: 8 | 9 | 10, opts: { sort?: string; start?: number; size?: number; filters?: Record<string, string> } = {}) {
    const mc = await this.get(`/library/sections/${this.section}/all`, {
      type,
      sort: opts.sort,
      'X-Plex-Container-Start': opts.start ?? 0,
      'X-Plex-Container-Size': opts.size ?? 100,
      ...opts.filters,
    })
    return { items: (mc.Metadata ?? []) as Raw[], total: Number(mc.totalSize ?? mc.size ?? 0) }
  }

  async metadata(id: string, params?: Record<string, string | number>): Promise<Raw | null> {
    const mc = await this.get(`/library/metadata/${encodeURIComponent(id)}`, params)
    return (mc.Metadata?.[0] as Raw) ?? null
  }

  async children(id: string): Promise<Raw[]> {
    const mc = await this.get(`/library/metadata/${encodeURIComponent(id)}/children`)
    return (mc.Metadata ?? []) as Raw[]
  }

  async searchHubs(query: string, limit = 12): Promise<Raw[]> {
    const section = this.section
    // Plex ignores sectionId here and searches every library (audiobook authors/books, TV, movies), so
    // over-fetch, keep only this library's items, then trim. Playlists carry no section and pass through.
    const mc = await this.get('/hubs/search', { query, sectionId: section, limit: limit * 4, includeCollections: 0 })
    return ((mc.Hub ?? []) as Raw[]).map((h) => ({
      ...h,
      Metadata: ((h.Metadata ?? []) as Raw[]).filter((m) => m.librarySectionID === undefined || String(m.librarySectionID) === section).slice(0, limit),
    }))
  }

  async searchTracks(query: string, limit = 20): Promise<Track[]> {
    const hubs = await this.searchHubs(query, limit)
    const hub = hubs.find((h) => h.type === 'track')
    return ((hub?.Metadata ?? []) as Raw[]).map(toTrack)
  }
}

// ---------- normalizers ----------

const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v))

export function toTrack(m: Raw): Track {
  const media = m.Media?.[0]
  return {
    id: String(m.ratingKey),
    title: m.title ?? 'Unknown',
    // originalTitle is the per-track artist on compilations / features
    artist: m.originalTitle || m.grandparentTitle || 'Unknown Artist',
    album: m.parentTitle ?? '',
    albumId: m.parentRatingKey ? String(m.parentRatingKey) : undefined,
    artistId: m.grandparentRatingKey ? String(m.grandparentRatingKey) : undefined,
    duration: Number(m.duration ?? media?.duration ?? 0),
    thumb: m.parentThumb || m.thumb || m.grandparentThumb,
    codec: media?.audioCodec,
    bitrate: num(media?.bitrate),
    size: num(media?.Part?.[0]?.size),
    year: num(m.parentYear ?? m.year),
    index: num(m.index),
    distance: num(m.distance),
    playlistItemId: m.playlistItemID ? String(m.playlistItemID) : undefined,
  }
}

export function toAlbum(m: Raw): Album {
  return {
    id: String(m.ratingKey),
    title: m.title,
    artist: m.parentTitle ?? '',
    artistId: m.parentRatingKey ? String(m.parentRatingKey) : undefined,
    thumb: m.thumb,
    year: num(m.year),
    trackCount: num(m.leafCount),
    genres: ((m.Genre ?? []) as PlexTag[]).map((g) => g.tag),
  }
}

export function toArtist(m: Raw): Artist {
  return {
    id: String(m.ratingKey),
    title: m.title,
    thumb: m.thumb,
    genres: ((m.Genre ?? []) as PlexTag[]).map((g) => g.tag),
  }
}

export function toPlaylist(m: Raw): Playlist {
  return {
    id: String(m.ratingKey),
    title: m.title,
    thumb: m.composite || m.thumb,
    trackCount: Number(m.leafCount ?? 0),
    duration: num(m.duration),
    smart: !!m.smart,
    summary: m.summary || undefined,
    updatedAt: num(m.updatedAt),
  }
}

/** Track loudness from Plex's loudness analysis (Stream attributes on the audio stream). */
export function loudnessOf(m: Raw): { gain?: number; albumGain?: number; peak?: number; partKey?: string; streamId?: string } {
  const part = m.Media?.[0]?.Part?.[0]
  const stream = ((part?.Stream ?? []) as Raw[]).find((s) => s.streamType === 2) ?? {}
  return {
    gain: num(stream.gain),
    albumGain: num(stream.albumGain),
    peak: num(stream.peak),
    partKey: part?.key,
    streamId: stream.id != null ? String(stream.id) : undefined,
  }
}
