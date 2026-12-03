// Audiobookshelf enrichment. Plex is the playback source; ABS (already running
// next to Plex) supplies the good book metadata: subtitle,
// narrators, series + sequence, description, genres, publisher, its curated
// cover, and chapter marks. Books ABS doesn't hold are looked up through ABS's
// metadata providers (Audible by default) instead.
import { containment, dice } from '../shared/fuzzy'
import { env } from './env'
import { db } from './db'
import { seal, unseal } from './sessions'

export interface BookMeta {
  source: 'abs-item' | 'abs-lookup'
  absItemId?: string
  title?: string
  subtitle?: string
  authors?: string[]
  narrators?: string[]
  series?: { name: string; sequence?: string }
  description?: string
  genres?: string[]
  year?: number
  publisher?: string
  /** abs item cover (proxied with the ABS key) or an external provider URL */
  coverUrl?: string
  /** chapter marks in whole-book milliseconds */
  chapters?: { title: string; start: number; end: number }[]
  duration?: number
  /** the ABS item's folder, relative to its library */
  relPath?: string
}

// The server's connection to ABS (an admin API key): reads metadata and mints each user's personal key when they connect
// (abs-sync.ts). It lives encrypted in the database, not in the environment. Setting ABS_API_KEY once stores or replaces
// it, for first setup or a new key; remove the variable again afterwards.
let serverKey = ''
export const absServerKey = () => serverKey

export const absEnabled = () => !!(env.absUrl && serverKey)

/** Every cached lookup, parsed once: the shelf reads them all on every request. Kept current by enrich(). */
const metaCache = new Map<string, BookMeta>()
/** When each book was last looked up (hits and misses), so a miss is only retried after a while. */
const fetchedAt = new Map<string, number>()

/** At start: the server key (ABS_API_KEY stored if given) and the cached lookups. */
export async function initAbs() {
  if (env.absApiKey) {
    await db.run('INSERT INTO abs_server (id, apiKey) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET apiKey = excluded.apiKey', seal(env.absApiKey))
  }
  const stored = await db.get<{ apiKey: string }>('SELECT apiKey FROM abs_server')
  serverKey = stored ? unseal(stored.apiKey) : ''
  for (const r of await db.all<{ plexId: string; data: string | null; fetchedAt: number }>('SELECT plexId, data, fetchedAt FROM abs_meta')) {
    fetchedAt.set(r.plexId, r.fetchedAt)
    if (r.data) metaCache.set(r.plexId, JSON.parse(r.data) as BookMeta)
  }
  // Say whether the connection works (never the key itself)
  if (absEnabled()) {
    void absCall(serverKey, '/api/api-keys').then(({ status }) =>
      console.log(status === 0 ? '[abs] server connection problem: couldn’t reach Audiobookshelf' : `[abs] server connection ${status < 300 ? 'ok, can create user keys' : `problem: Audiobookshelf said ${status}`}`),
    )
  }
}

/** A request to Audiobookshelf. `status` is 0 when it couldn't be reached. */
export async function absCall<T>(token: string, path: string, init?: RequestInit): Promise<{ status: number; data: T | null }> {
  try {
    const r = await fetch(`${env.absUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers as Record<string, string>) },
      signal: AbortSignal.timeout(10000),
    })
    const text = await r.text()
    return { status: r.status, data: r.ok && text ? (JSON.parse(text) as T) : null }
  } catch {
    return { status: 0, data: null }
  }
}

async function abs<T>(path: string): Promise<T | null> {
  return absEnabled() ? (await absCall<T>(serverKey, path)).data : null
}

export function absCoverFetch(itemId: string, width: number) {
  return fetch(`${env.absUrl}/api/items/${encodeURIComponent(itemId)}/cover?width=${width}&format=jpeg`, {
    headers: { Authorization: `Bearer ${serverKey}` },
    signal: AbortSignal.timeout(10000),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: ABS payloads
type Any = any

let bookLibraries: string[] | null = null
async function libraries(): Promise<string[]> {
  if (bookLibraries) return bookLibraries
  const r = await abs<{ libraries: { id: string; mediaType: string }[] }>('/api/libraries')
  bookLibraries = (r?.libraries ?? []).filter((l) => l.mediaType === 'book').map((l) => l.id)
  return bookLibraries
}

export const score = (title: string, author: string, cTitle: string, cAuthor: string) =>
  0.7 * Math.max(dice(title, cTitle), containment(title, cTitle) * 0.95) + 0.3 * Math.max(dice(author, cAuthor), containment(author, cAuthor))

function fromItem(item: Any): BookMeta {
  const m = item.media?.metadata ?? {}
  const s = (m.series ?? [])[0]
  return {
    source: 'abs-item',
    absItemId: item.id,
    title: m.title,
    subtitle: m.subtitle || undefined,
    authors: (m.authors ?? []).map((a: Any) => a.name),
    narrators: m.narrators ?? [],
    series: s ? { name: s.name, sequence: s.sequence || undefined } : undefined,
    description: m.description || undefined,
    genres: m.genres ?? [],
    year: m.publishedYear ? Number(m.publishedYear) : undefined,
    publisher: m.publisher || undefined,
    coverUrl: item.media?.coverPath ? `abs:${item.id}` : undefined,
    chapters: (item.media?.chapters ?? []).map((c: Any) => ({ title: c.title, start: Math.round(c.start * 1000), end: Math.round(c.end * 1000) })),
    duration: item.media?.duration ? Math.round(item.media.duration * 1000) : undefined,
    relPath: item.relPath || undefined,
  }
}

/** Is this ABS folder (relative to its library) the Plex folder? */
const sameFolder = (plexFolder: string | undefined, relPath: string | undefined) => !!plexFolder && !!relPath && (plexFolder === relPath || plexFolder.endsWith(`/${relPath}`))

// Several copies of one book (narrations) have the same title: the one in the same folder as the Plex copy wins.
async function lookupItem(title: string, author: string, folder?: string): Promise<BookMeta | null> {
  let best: { item: Any; s: number; here: boolean } | null = null
  // A version's album carries its label ("The Hobbit (Andy Serkis)"), which ABS's title search doesn't find
  const q = title.replace(/\s*\([^()]*\)\s*$/, '') || title
  for (const lib of await libraries()) {
    const r = await abs<{ book?: { libraryItem: Any }[] }>(`/api/libraries/${lib}/search?q=${encodeURIComponent(q)}&limit=25`)
    for (const { libraryItem } of r?.book ?? []) {
      const m = libraryItem.media?.metadata ?? {}
      const s = score(title, author, m.title ?? '', m.authorName ?? (m.authors ?? []).map((a: Any) => a.name).join(' '))
      const here = sameFolder(folder, libraryItem.relPath)
      if (!best || (here && !best.here) || (here === best.here && s > best.s)) best = { item: libraryItem, s, here }
    }
  }
  if (!best || (!best.here && best.s < 0.62)) return null
  const full = await abs<Any>(`/api/items/${best.item.id}?expanded=1`)
  return fromItem(full ?? best.item)
}

async function lookupProvider(title: string, author: string): Promise<BookMeta | null> {
  const r = await abs<Any[]>(`/api/search/books?provider=${encodeURIComponent(env.absProvider)}&title=${encodeURIComponent(title)}&author=${encodeURIComponent(author)}`)
  let best: { b: Any; s: number } | null = null
  for (const b of r ?? []) {
    const s = score(title, author, b.title ?? '', b.author ?? '')
    if (!best || s > best.s) best = { b, s }
  }
  if (!best || best.s < 0.62) return null
  const b = best.b
  const s = (b.series ?? [])[0]
  return {
    source: 'abs-lookup',
    title: b.title,
    subtitle: b.subtitle || undefined,
    authors: b.author ? String(b.author).split(/,\s*/) : [],
    narrators: b.narrator ? String(b.narrator).split(/,\s*/) : [],
    series: s ? { name: s.series ?? s.name, sequence: s.sequence || undefined } : undefined,
    description: b.description || undefined,
    genres: b.genres ?? [],
    year: b.publishedYear ? Number(b.publishedYear) : undefined,
    publisher: b.publisher || undefined,
    coverUrl: b.cover || undefined,
  }
}

const RETRY_MISS_MS = 7 * 24 * 3600 * 1000
const REFRESH_HIT_MS = 24 * 3600 * 1000
const inflight = new Map<string, Promise<BookMeta | null>>()

/** An ABS item's title and author (server key), for opening it from a link. */
export async function absItemSummary(itemId: string): Promise<{ title: string; author: string } | null> {
  const item = await abs<Any>(`/api/items/${encodeURIComponent(itemId)}`)
  const m = item?.media?.metadata
  if (!m?.title) return null
  return { title: m.title, author: m.authorName ?? (m.authors ?? []).map((a: Any) => a.name).join(', ') }
}

export const allCachedMeta = () => metaCache
export const cachedMeta = (plexId: string) => metaCache.get(plexId) ?? null

/** True when ABS no longer has the item (deleted, or re-created under a new id by a rescan). Not on other failures. */
export async function absItemGone(itemId: string): Promise<boolean> {
  if (!absEnabled()) return false
  return (await absCall(serverKey, `/api/items/${encodeURIComponent(itemId)}`)).status === 404
}

/** Re-read a matched book from ABS. An ABS item is read by its id; when ABS no longer has it, the book is looked for
 *  again (an item re-created by a rescan has a new id); on any other failure the copy we have is kept. */
function refreshKnown(plexId: string, known: BookMeta, title: string, author: string, folder?: string) {
  if (known.source !== 'abs-item' || !known.absItemId) {
    fetchedAt.set(plexId, Date.now())
    return
  }
  const p = (async () => {
    const r = await absCall<Any>(serverKey, `/api/items/${encodeURIComponent(known.absItemId as string)}?expanded=1`)
    if (r.status === 404) {
      inflight.delete(plexId)
      return lookup(plexId, title, author, folder, known)
    }
    const full = r.data
    const meta = full?.media ? fromItem(full) : known
    const now = Date.now()
    fetchedAt.set(plexId, now)
    metaCache.set(plexId, meta)
    db.later('INSERT INTO abs_meta (plexId, data, fetchedAt) VALUES (?, ?, ?) ON CONFLICT (plexId) DO UPDATE SET data = excluded.data, fetchedAt = excluded.fetchedAt', plexId, JSON.stringify(meta), now)
    return meta
  })()
    .catch(() => known)
    .finally(() => inflight.delete(plexId))
  inflight.set(plexId, p)
}

/** ABS's metadata for a Plex book. folder (where Plex has its files) picks the right copy when ABS holds several. */
export function enrich(plexId: string, title: string, author: string, force = false, folder?: string): Promise<BookMeta | null> {
  if (!absEnabled()) return Promise.resolve(null)
  const at = fetchedAt.get(plexId)
  const known = metaCache.get(plexId) ?? null
  // Matched to another copy's ABS item (before copies were told apart, or the book moved): look again
  if (known?.relPath && folder && !sameFolder(folder, known.relPath)) force = true
  if (at !== undefined && !force) {
    // A match older than a day is looked at again in the background, served as-is meanwhile: an ABS item is re-read
    // (series fixed in ABS or by Llibro); one found only through a provider is looked for in ABS again, which may hold
    // the book by now
    if (known && Date.now() - at > REFRESH_HIT_MS && !inflight.has(plexId)) {
      if (known.source === 'abs-lookup') void lookup(plexId, title, author, folder, known).catch(() => null)
      else refreshKnown(plexId, known, title, author, folder)
    }
    if (known || Date.now() - at < RETRY_MISS_MS) return Promise.resolve(known)
  }
  return inflight.get(plexId) ?? lookup(plexId, title, author, folder)
}

/** Find a book in ABS, else through ABS's provider, and remember the answer. keep: the match to hold on to when this
 *  finds nothing. */
function lookup(plexId: string, title: string, author: string, folder?: string, keep: BookMeta | null = null): Promise<BookMeta | null> {
  const p = (async () => {
    const meta = (await lookupItem(title, author, folder)) ?? (await lookupProvider(title.replace(/\s*\([^()]*\)\s*$/, '') || title, author)) ?? keep
    const now = Date.now()
    fetchedAt.set(plexId, now)
    db.later(
      'INSERT INTO abs_meta (plexId, data, fetchedAt) VALUES (?, ?, ?) ON CONFLICT (plexId) DO UPDATE SET data = excluded.data, fetchedAt = excluded.fetchedAt',
      plexId,
      meta ? JSON.stringify(meta) : null,
      now,
    )
    if (meta) metaCache.set(plexId, meta)
    else metaCache.delete(plexId)
    return meta
  })().finally(() => inflight.delete(plexId))
  inflight.set(plexId, p)
  return p
}

/** Set (or clear, with null) an ABS item's series. Other series the item is in are kept; the one replaced is the first,
 *  which is the one LlamaAmp shows. ABS finds the series by name in the item's library or creates it. */
export async function absSetSeries(itemId: string, series: { name: string; sequence?: string } | null): Promise<boolean> {
  if (!absEnabled()) return false
  const item = await abs<Any>(`/api/items/${encodeURIComponent(itemId)}?expanded=1`)
  if (!item) return false
  const current: Any[] = item.media?.metadata?.series ?? []
  const rest = current.slice(1).filter((x) => !series || x.name.toLowerCase() !== series.name.toLowerCase())
  const keep = rest.map((x) => ({ id: x.id, name: x.name, sequence: x.sequence ?? '' }))
  const next = series ? [{ name: series.name, sequence: series.sequence ?? '' }, ...keep] : keep
  const r = await absCall(serverKey, `/api/items/${encodeURIComponent(itemId)}/media`, { method: 'PATCH', body: JSON.stringify({ metadata: { series: next } }) })
  return r.status >= 200 && r.status < 300
}

/** ABS's Quick Match: fills the item's empty fields (series, number, cover…) from the metadata provider (Audible by
 *  default). Fields that already have a value are left alone, as in ABS's own Quick Match. */
export async function absQuickMatch(itemId: string): Promise<boolean> {
  if (!absEnabled()) return false
  const r = await absCall(serverKey, `/api/items/${encodeURIComponent(itemId)}/match`, { method: 'POST', body: JSON.stringify({ provider: env.absProvider }) })
  return r.status >= 200 && r.status < 300
}

/** Warm the cache in the background so the bookshelf fills in series/covers without blocking. */
const queue: { id: string; title: string; author: string; folder?: string }[] = []
const queued = new Set<string>()
let workers = 0
export function enrichInBackground(books: { id: string; title: string; author: string; folder?: string }[]) {
  if (!absEnabled()) return
  for (const b of books) {
    const at = fetchedAt.get(b.id)
    if ((at !== undefined && !(metaCache.has(b.id) && Date.now() - at > REFRESH_HIT_MS)) || queued.has(b.id)) continue
    queued.add(b.id)
    queue.push(b)
  }
  while (workers < 2 && queue.length) {
    workers++
    void (async () => {
      for (let b = queue.shift(); b; b = queue.shift()) {
        await enrich(b.id, b.title, b.author, false, b.folder).catch(() => null)
        queued.delete(b.id)
      }
      workers--
    })()
  }
}

const COVER_HOSTS = new Set(['m.media-amazon.com', 'images-na.ssl-images-amazon.com', 'books.google.com', 'covers.openlibrary.org', 'images.amazon.com', 'storage.googleapis.com'])
export function isAllowedCoverUrl(u: string): boolean {
  try {
    const url = new URL(u)
    return url.protocol === 'https:' && COVER_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}
