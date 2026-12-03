// Audiobooks: a Plex "artist"-type library where artist = author, album = book,
// and tracks = parts (one file per chapter, or one .m4b with embedded chapter
// marks). LlamaAmp keeps its own per-account progress, bookmarks and listening
// stats, and mirrors progress back into Plex so other Plex apps resume too.
import type { Hono } from 'hono'
import type { Book, BookDetail, BookProgress, Bookmark, Chapter, ListeningStats } from '../shared/types'
import { absCoverFetch, absEnabled, absItemGone, absItemSummary, absQuickMatch, absSetSeries, allCachedMeta, cachedMeta, enrich, enrichInBackground, isAllowedCoverUrl, score, type BookMeta } from './abs'
import { Plex, type PlexTag, type Raw, toTrack } from './plex'
import { absAllProgress, absAuth, absItemProgress, absPushProgress, durationsMatch, linkAbs, unlinkAbs } from './abs-sync'
import { allowAttempt } from './guests'
import { db } from './db'
import { isServerOwner } from './nowplaying'
import type { Session } from './sessions'
import { writePlayerState } from './state'
import { bookFolders, cachedFolder, editionName, folderKey, folderLabel, withoutLabel, workKey } from './versions'

type ProgressRow = { bookId: string; trackId: string; offset: number; position: number; duration: number; finished: number; speed: number | null; updatedAt: number }
const toProgress = (r: ProgressRow): BookProgress => ({
  trackId: r.trackId,
  offset: r.offset,
  position: r.position,
  duration: r.duration,
  finished: !!r.finished,
  updatedAt: r.updatedAt,
  speed: r.speed ?? undefined,
})

/** Local calendar day (container TZ), e.g. 2026-11-05. */
export const dayKey = (t = Date.now()) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function bookPlex(s: Session): Plex | null {
  return s.bookSectionId ? Plex.forSession(s, s.bookSectionId) : null
}

/** Whole-book position → the part (track) it falls in and the offset inside it. */
function locate(tracks: Raw[], pos: number): { trackId: string; offset: number } {
  let acc = 0
  for (const t of tracks) {
    const d = Number(t.duration ?? 0)
    if (pos < acc + d) return { trackId: String(t.ratingKey), offset: Math.max(0, pos - acc) }
    acc += d
  }
  const last = tracks[tracks.length - 1]
  return { trackId: String(last?.ratingKey ?? ''), offset: Number(last?.duration ?? 0) }
}

/** Should ABS's progress replace ours? Only a newer AND different one: our own (delayed) writes echo back with a
 *  later timestamp but the same position. */
function absIsNewer(a: { currentTime: number; isFinished: boolean; lastUpdate: number }, ours?: { position: number; finished: boolean; updatedAt: number }) {
  if (!(a.currentTime > 0 || a.isFinished)) return false
  if (!ours) return true
  const differs = Math.abs(a.currentTime * 1000 - ours.position) > 3000 || a.isFinished !== ours.finished
  return differs && a.lastUpdate > ours.updatedAt + 5000
}

/** A short tag for where a book's cover comes from (see Book.coverV) */
const coverTag = (meta: BookMeta | null) => {
  const u = meta?.coverUrl
  if (!u) return undefined
  let h = 0
  for (let i = 0; i < u.length; i++) h = (h * 31 + u.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function withMeta(b: Book, meta: BookMeta | null): Book {
  if (!meta) return b
  return {
    ...b,
    coverV: coverTag(meta),
    subtitle: meta.subtitle ?? b.subtitle,
    narrator: meta.narrators?.length ? meta.narrators.join(', ') : b.narrator,
    series: meta.series ?? b.series,
    year: b.year ?? meta.year,
  }
}

function toBook(m: Raw, progress?: BookProgress): Book {
  return {
    id: String(m.ratingKey),
    title: m.title,
    author: m.parentTitle ?? '',
    authorId: m.parentRatingKey ? String(m.parentRatingKey) : undefined,
    thumb: m.thumb,
    year: m.year ? Number(m.year) : undefined,
    addedAt: m.addedAt ? Number(m.addedAt) * 1000 : undefined,
    parts: Number(m.leafCount ?? 0),
    progress,
  }
}

/** Embedded chapter marks for single-file books (m4b / mp3 with CHAP frames). */
async function buildChapters(plex: Plex, tracks: Raw[]): Promise<Chapter[]> {
  const out: Chapter[] = []
  let bookStart = 0
  const detailed = tracks.length <= 4 ? await Promise.all(tracks.map((t) => plex.metadata(String(t.ratingKey), { includeChapters: 1 }).catch(() => null))) : []
  tracks.forEach((t, i) => {
    const dur = Number(t.duration ?? 0)
    const marks = ((detailed[i]?.Chapter ?? []) as Raw[]).filter((c) => c.endTimeOffset > c.startTimeOffset)
    if (marks.length > 1) {
      for (const c of marks) {
        out.push({
          index: out.length,
          title: c.tag || `Chapter ${out.length + 1}`,
          trackId: String(t.ratingKey),
          start: Number(c.startTimeOffset),
          duration: Number(c.endTimeOffset) - Number(c.startTimeOffset),
          bookStart: bookStart + Number(c.startTimeOffset),
        })
      }
    } else {
      out.push({ index: out.length, title: t.title || `Part ${i + 1}`, trackId: String(t.ratingKey), start: 0, duration: dur, bookStart })
    }
    bookStart += dur
  })
  return out
}

const lastPlexSync = new Map<string, number>()

/** The shelf can be thousands of albums: keep the fields toBook needs for a minute per account+sort. */
const SHELF_MS = 60_000
const SHELF_SORTS = new Set(['titleSort', 'artist.titleSort,titleSort', 'addedAt:desc', 'year:desc'])
const shelfCache = new Map<string, { at: number; items: Raw[] }>()
const shelfFields = ({ ratingKey, title, parentTitle, parentRatingKey, thumb, year, addedAt, leafCount }: Raw): Raw => ({ ratingKey, title, parentTitle, parentRatingKey, thumb, year, addedAt, leafCount })
const progressRow = (accountId: number, bookId: string) => db.get<ProgressRow>('SELECT * FROM book_progress WHERE accountId = ? AND bookId = ?', accountId, bookId)
function saveProgressRow(accountId: number, bookId: string, p: { trackId: string; offset: number; position: number; duration: number; finished: boolean; speed?: number | null; updatedAt: number }) {
  return db.run(
    `INSERT INTO book_progress (accountId, bookId, trackId, offset, position, duration, finished, speed, updatedAt) VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(accountId, bookId) DO UPDATE SET trackId=excluded.trackId, offset=excluded.offset, position=excluded.position,
     duration=excluded.duration, finished=excluded.finished, speed=excluded.speed, updatedAt=excluded.updatedAt`,
    accountId, bookId, p.trackId, Math.round(p.offset), Math.round(p.position), Math.round(p.duration), p.finished ? 1 : 0, p.speed ?? null, p.updatedAt,
  )
}
/** Plex thumb per book, learnt from the shelf list, so cover requests skip a metadata round-trip. */
const coverThumb = new Map<string, string>()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The folder a book's files are in (from its tracks), for telling copies apart. */
const folderOf = (tracks: Raw[]): string | undefined => {
  const f: string | undefined = tracks[0]?.Media?.[0]?.Part?.[0]?.file
  return f ? f.slice(0, f.lastIndexOf('/')) : undefined
}

/** Stack versions of one book (versions.ts): titles lose their version label, and each copy in a stack of two or more
 *  gets the stack's key, and the one opened or listened to last is in front. */
async function stackShelf(accountId: number, books: Book[], folders: Map<string, string>) {
  // Albums sharing one folder are books in a collection, not copies: those go by their own titles
  const perFolder = new Map<string, number>()
  for (const b of books) {
    const f = folders.get(b.id)
    if (f) perFolder.set(f, (perFolder.get(f) ?? 0) + 1)
  }
  const byKey = new Map<string, Book[]>()
  for (const b of books) {
    const f = folders.get(b.id)
    const { title, label } = withoutLabel(b.title, b.narrator?.split(/,\s*/) ?? [])
    b.title = title
    // What sets it apart: an edition ("Full Cast"), else its narrator as its album or folder names them
    b.version = editionName(title, f?.split('/').slice(-2).join(' ')) ?? label ?? folderLabel(f, title)
    const key = (f && perFolder.get(f) === 1 ? folderKey(f, b.author) : '') || workKey(title, b.author, b.series?.sequence)
    if (!key) continue
    const list = byKey.get(key)
    if (list) list.push(b)
    else byKey.set(key, [b])
  }
  const stacks = [...byKey].filter(([, l]) => l.length > 1)
  if (!stacks.length) return
  const opened = new Map(
    (await db.all<{ bookId: string; openedAt: number }>('SELECT bookId, openedAt FROM book_opens WHERE accountId = ?', accountId)).map((r) => [r.bookId, r.openedAt]),
  )
  const last = (b: Book) => Math.max(opened.get(b.id) ?? 0, b.progress?.updatedAt ?? 0)
  for (const [key, list] of stacks) {
    const front = list.reduce((a, b) => (last(b) > last(a) ? b : a))
    for (const b of list) {
      b.stack = key
      if (b === front) b.stackFront = true
    }
  }
}

export function bookRoutes(app: Hono<{ Variables: { session: Session; plex: Plex } }>) {
  app.get('/api/books', async (c) => {
    const s = c.get('session')
    const plex = bookPlex(s)
    if (!plex) return c.json({ items: [], configured: false })
    const asked = c.req.query('sort') ?? ''
    const sort = SHELF_SORTS.has(asked) ? asked : 'titleSort'
    const key = `${s.accountId}:${s.bookSectionId}:${sort}`
    let raw = shelfCache.get(key)
    if (!raw || Date.now() - raw.at > SHELF_MS) {
      raw = { at: Date.now(), items: (await plex.list(9, { sort, size: 5000 })).items.map(shelfFields) }
      for (const [k, v] of shelfCache) if (Date.now() - v.at > SHELF_MS) shelfCache.delete(k)
      shelfCache.set(key, raw)
      for (const m of raw.items) if (m.thumb) coverThumb.set(String(m.ratingKey), m.thumb)
    }
    const rows = await db.all<ProgressRow>('SELECT * FROM book_progress WHERE accountId = ?', s.accountId)
    const prog = new Map(rows.map((x) => [x.bookId, toProgress(x)]))
    const metas = allCachedMeta()
    // Synced with Audiobookshelf: show where you got to in ABS when that's newer (opening the book adopts it)
    const auth = await absAuth(s)
    const [absProg, folders] = await Promise.all([
      auth ? absAllProgress(auth) : null,
      bookFolders(plex, s.bookSectionId as string).catch(() => new Map<string, string>()),
    ])
    const items = raw.items.map((m) => {
      const id = String(m.ratingKey)
      const meta = metas.get(id) ?? null
      let p = prog.get(id)
      const a = meta?.source === 'abs-item' && meta.absItemId ? absProg?.get(meta.absItemId) : undefined
      if (a && absIsNewer(a, p) && (!p || durationsMatch(p.duration, a.duration * 1000))) {
        p = { trackId: p?.trackId ?? '', offset: 0, position: Math.round(a.currentTime * 1000), duration: p?.duration ?? Math.round(a.duration * 1000), finished: a.isFinished, updatedAt: a.lastUpdate, speed: p?.speed }
      }
      return withMeta(toBook(m, p), meta)
    })
    enrichInBackground(items.map((b) => ({ id: b.id, title: b.title, author: b.author, folder: folders.get(b.id) })))
    await stackShelf(s.accountId, items, folders)
    return c.json({ configured: true, items })
  })

  // An Audiobookshelf item id -> this library's book, so links from other apps (Marquee's
  // "open audiobooks with LlamaAmp") can open a book by its ABS id. Books already matched
  // to ABS are found in the metadata cache; otherwise the ABS title/author is matched
  // against the shelf, the same way enrichment matches them.
  app.get('/api/books/by-abs/:absId', async (c) => {
    const s = c.get('session')
    const absId = c.req.param('absId')
    if (!/^[A-Za-z0-9-]{1,64}$/.test(absId)) return c.json({ error: 'Bad id' }, 400)
    for (const [id, m] of allCachedMeta()) if (m.absItemId === absId) return c.json({ id })
    const plex = bookPlex(s)
    if (!plex || !absEnabled()) return c.json({ error: 'Not found' }, 404)
    const info = await absItemSummary(absId)
    if (!info) return c.json({ error: 'Not found' }, 404)
    const shelf = (await plex.list(9, { sort: 'titleSort', size: 5000 })).items
    let best: { m: Raw; s: number } | null = null
    for (const m of shelf) {
      const sc = score(info.title, info.author, m.title ?? '', m.parentTitle ?? '')
      if (!best || sc > best.s) best = { m, s: sc }
    }
    if (!best || best.s < 0.62) return c.json({ error: 'Not in this library' }, 404)
    const id = String(best.m.ratingKey)
    enrich(id, best.m.title ?? '', best.m.parentTitle ?? '').catch(() => {})
    return c.json({ id })
  })

  app.get('/api/books/stats', async (c) => {
    const s = c.get('session')
    const rows = await db.all<{ day: string; ms: number }>('SELECT day, ms FROM listening WHERE accountId = ? ORDER BY day DESC LIMIT 400', s.accountId)
    const byDay = new Map(rows.map((r) => [r.day, r.ms]))
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = dayKey(Date.now() - (6 - i) * 86400000)
      return { date, ms: byDay.get(date) ?? 0 }
    })
    // Streak: consecutive days with >1 min listening, counting back from today (or yesterday if not yet today)
    let streak = 0
    for (let i = (byDay.get(dayKey()) ?? 0) > 60000 ? 0 : 1; i < 400; i++) {
      if ((byDay.get(dayKey(Date.now() - i * 86400000)) ?? 0) > 60000) streak++
      else break
    }
    const counts = await db.get<{ f: number | null; p: number | null }>('SELECT SUM(finished) AS f, SUM(1 - finished) AS p FROM book_progress WHERE accountId = ?', s.accountId)
    const stats: ListeningStats = { days, weekMs: days.reduce((a, d) => a + d.ms, 0), streak, finished: counts?.f ?? 0, inProgress: counts?.p ?? 0 }
    return c.json(stats)
  })

  app.get('/api/books/:id', async (c) => {
    const s = c.get('session')
    const plex = bookPlex(s)
    if (!plex) return c.json({ error: 'No audiobook library selected' }, 409)
    const id = c.req.param('id')
    const [meta0, kids] = await Promise.all([plex.metadata(id), plex.children(id)])
    if (!meta0) return c.json({ error: 'Not found' }, 404)
    // Opened: the front of its stack of versions on the shelf (versions.ts)
    db.later(
      'INSERT INTO book_opens (accountId, bookId, openedAt) VALUES (?, ?, ?) ON CONFLICT (accountId, bookId) DO UPDATE SET openedAt = excluded.openedAt',
      s.accountId,
      id,
      Date.now(),
    )
    const tracks = kids.filter((k) => k.type === 'track')
    const [built, meta] = await Promise.all([
      buildChapters(plex, tracks),
      Promise.race([enrich(id, meta0.title, meta0.parentTitle ?? '', false, folderOf(tracks)), new Promise<null>((r) => setTimeout(() => r(null), 6000))]),
    ])
    const duration = tracks.reduce((a, t) => a + Number(t.duration ?? 0), 0)
    let chapters = built
    // Plex only knows file boundaries? Use ABS's chapter marks if they describe the same audio.
    const embedded = built.length > tracks.length
    if (!embedded && meta?.chapters && meta.chapters.length > tracks.length && (!meta.duration || Math.abs(meta.duration - duration) / duration < 0.02)) {
      const starts: number[] = []
      let acc = 0
      for (const t of tracks) {
        starts.push(acc)
        acc += Number(t.duration ?? 0)
      }
      chapters = meta.chapters.map((ch, i) => {
        let ti = 0
        while (ti + 1 < starts.length && starts[ti + 1] <= ch.start) ti++
        return { index: i, title: ch.title || `Chapter ${i + 1}`, trackId: String(tracks[ti].ratingKey), start: ch.start - starts[ti], duration: ch.end - ch.start, bookStart: ch.start }
      })
    }
    const row = await progressRow(s.accountId, id)
    let progress = row ? toProgress(row) : undefined
    if (!progress) {
      // No LlamaAmp history: fall back to where Plex (or Prologue, Plexamp…) left off
      let pos = 0
      for (const t of tracks) {
        const off = Number(t.viewOffset ?? 0)
        if (off > 0) {
          progress = { trackId: String(t.ratingKey), offset: off, position: pos + off, duration, finished: false, updatedAt: Number(t.lastViewedAt ?? 0) * 1000 }
          break
        }
        if (!t.viewCount) {
          if (pos > 0) progress = { trackId: String(t.ratingKey), offset: 0, position: pos, duration, finished: false, updatedAt: 0 }
          break
        }
        pos += Number(t.duration ?? 0)
      }
    }
    // Audiobookshelf has a newer position (you listened in the ABS app)? Adopt it, and remember it as ours.
    const auth = meta?.source === 'abs-item' && meta.absItemId ? await absAuth(s) : null
    const a = auth && meta?.absItemId ? await absItemProgress(auth, meta.absItemId) : null
    if (a && tracks.length && absIsNewer(a, row ? toProgress(row) : undefined) && durationsMatch(duration, a.duration * 1000)) {
      const pos = Math.min(Math.round(a.currentTime * 1000), duration)
      const at = locate(tracks, pos)
      progress = { ...at, position: pos, duration, finished: a.isFinished, updatedAt: a.lastUpdate, speed: progress?.speed }
      await saveProgressRow(s.accountId, id, { trackId: at.trackId, offset: at.offset, position: pos, duration, finished: a.isFinished, speed: progress.speed, updatedAt: a.lastUpdate })
    }
    const bookmarks = await db.all<Bookmark & { accountId?: number }>('SELECT * FROM bookmarks WHERE accountId = ? AND bookId = ? ORDER BY position', s.accountId, id)
    const plexNarrator = ((meta0.Writer ?? meta0.Director ?? []) as PlexTag[]).map((t) => t.tag).join(', ') || undefined
    const base = withMeta({ ...toBook(meta0, progress), narrator: plexNarrator }, meta)
    const { title: plainTitle, label } = withoutLabel(base.title, [...(base.narrator?.split(/,\s*/) ?? []), ...(meta?.narrators ?? [])])
    const detail: BookDetail = {
      book: {
        ...base,
        title: plainTitle,
        version: label,
        summary: meta?.description || meta0.summary || undefined,
        genres: meta?.genres?.length ? meta.genres : ((meta0.Genre ?? []) as PlexTag[]).map((g) => g.tag),
        publisher: meta?.publisher || meta0.studio || undefined,
        metaSource: meta?.source ?? 'plex',
      },
      canEditSeries: meta?.source === 'abs-item' && !!meta.absItemId && (await isServerOwner(s)),
      tracks: tracks.map(toTrack),
      chapters,
      duration,
      bookmarks: bookmarks.map(({ accountId: _a, ...b }) => b),
    }
    return c.json(detail)
  })

  /** Best cover: Audiobookshelf's (curated) → provider lookup → Plex's. */
  app.get('/api/books/:id/cover', async (c) => {
    const s = c.get('session')
    const id = c.req.param('id')
    const w = Math.min(1200, Math.max(60, Number(c.req.query('w') ?? 400) || 400))
    let meta = cachedMeta(id)
    // Not matched yet (a book just added, or a version just split out of a merged album): wait a moment for the
    // Audiobookshelf lookup, which the shelf has usually started already, rather than hand out Plex's art. A book ABS
    // has no match for answers at once (misses are remembered).
    if (!meta && absEnabled()) {
      const plex = bookPlex(s)
      const m = plex ? await plex.metadata(id).catch(() => null) : null
      if (m) meta = await Promise.race([enrich(id, m.title, m.parentTitle ?? '', false, cachedFolder(id)).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 5000))])
    }
    let res: Response | null = null
    if (meta?.coverUrl?.startsWith('abs:')) res = await absCoverFetch(meta.coverUrl.slice(4), w).catch(() => null)
    else if (meta?.coverUrl && isAllowedCoverUrl(meta.coverUrl)) res = await fetch(meta.coverUrl, { signal: AbortSignal.timeout(8000) }).catch(() => null)
    if (!res?.ok) {
      const plex = bookPlex(s)
      const thumb = coverThumb.get(id) ?? (plex ? ((await plex.metadata(id).catch(() => null))?.thumb as string | undefined) : undefined)
      // Plex's own art: only until the book is matched (its cover URL changes then, see Book.coverV), or briefly when the
      // match's cover didn't load, so a phone doesn't keep it for a day
      if (plex && thumb) return plex.artResponse(thumb, w, meta?.coverUrl ? 300 : 3600)
    }
    if (!res?.ok || !res.body) return c.body(null, 404)
    return new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') ?? 'image/jpeg', 'cache-control': 'private, max-age=86400' } })
  })

  /** Re-run the Audiobookshelf match / metadata lookup for one book. */
  app.post('/api/books/:id/refresh-metadata', async (c) => {
    const plex = bookPlex(c.get('session'))
    const id = c.req.param('id')
    const [m, kids] = plex ? await Promise.all([plex.metadata(id), plex.children(id).catch(() => [] as Raw[])]) : [null, [] as Raw[]]
    if (!m) return c.json({ error: 'Not found' }, 404)
    const meta = await enrich(id, m.title, m.parentTitle ?? '', true, folderOf(kids.filter((k) => k.type === 'track')))
    return c.json({ ok: true, source: meta?.source ?? null })
  })

  /** The ABS item behind a book the session may edit (the server owner only), or an error response. */
  const editable = async (c: { get: (k: 'session') => Session; req: { param: (k: 'id') => string } }) => {
    const s = c.get('session')
    if (!(await isServerOwner(s))) return { error: 'Only the server owner can edit books', status: 403 as const }
    const id = c.req.param('id')
    let meta = cachedMeta(id)
    // ABS no longer has the item it was matched to (a rescan re-created it under a new id): find it again first
    if (meta?.source === 'abs-item' && meta.absItemId && (await absItemGone(meta.absItemId))) meta = await reEnrich(s, id)
    if (meta?.source !== 'abs-item' || !meta.absItemId) return { error: 'This book isn’t matched to an Audiobookshelf item', status: 409 as const }
    return { s, itemId: meta.absItemId }
  }
  const reEnrich = async (s: Session, id: string) => {
    const plex = bookPlex(s)
    const [m, kids] = plex ? await Promise.all([plex.metadata(id), plex.children(id).catch(() => [] as Raw[])]) : [null, [] as Raw[]]
    return m ? await enrich(id, m.title, m.parentTitle ?? '', true, folderOf(kids.filter((k) => k.type === 'track'))) : null
  }

  /** ABS Quick Match for one book: fills its missing series, number and other details from Audible. */
  app.post('/api/books/:id/quick-match', async (c) => {
    const e = await editable(c)
    if ('error' in e) return c.json({ error: e.error }, e.status)
    if (!(await absQuickMatch(e.itemId))) return c.json({ error: 'Audiobookshelf couldn’t match this book' }, 502)
    const fresh = await reEnrich(e.s, c.req.param('id'))
    return c.json({ ok: true, series: fresh?.series ?? null })
  })

  /** Fix a book's series and number (the server owner only). Written to Audiobookshelf, so the ABS apps agree. */
  app.put('/api/books/:id/series', async (c) => {
    const e = await editable(c)
    if ('error' in e) return c.json({ error: e.error }, e.status)
    const id = c.req.param('id')
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; sequence?: unknown }
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : ''
    const sequence = typeof body.sequence === 'string' ? body.sequence.trim().slice(0, 20) : ''
    if (sequence && !/^\d+(\.\d+)?$/.test(sequence)) return c.json({ error: 'The number should be like 4 or 4.5' }, 400)
    if (!(await absSetSeries(e.itemId, name ? { name, sequence } : null))) return c.json({ error: 'Audiobookshelf didn’t accept the change' }, 502)
    const fresh = await reEnrich(e.s, id)
    return c.json({ ok: true, series: fresh?.series ?? null })
  })

  // ---------- Audiobookshelf progress sync (per account; see abs-sync.ts) ----------
  app.get('/api/abs', async (c) => {
    const auth = await absAuth(c.get('session'))
    return c.json({ enabled: absEnabled(), linked: auth ? { username: auth.username } : null })
  })
  app.post('/api/abs/link', async (c) => {
    const s = c.get('session')
    // 5 tries per 10 minutes per account: it's a password check against ABS
    if (!allowAttempt(`abs:${s.accountId}`)) return c.json({ error: 'Too many tries, wait a few minutes' }, 429)
    const b = await c.req.json<{ username?: string; password?: string }>().catch(() => ({}) as { username?: string; password?: string })
    const username = String(b.username ?? '').trim().slice(0, 100)
    const password = String(b.password ?? '').slice(0, 500)
    if (!username || !password) return c.json({ error: 'Enter your Audiobookshelf username and password' }, 400)
    const r = await linkAbs(s, username, password)
    return r.ok ? c.json({ ok: true, username: r.username }) : c.json({ error: r.error }, 400)
  })
  app.delete('/api/abs/link', async (c) => {
    await unlinkAbs(c.get('session'))
    return c.json({ ok: true })
  })

  app.post('/api/books/:id/progress', async (c) => {
    const s = c.get('session')
    const id = c.req.param('id')
    const b = await c.req.json<{ trackId: string; offset: number; position: number; duration: number; finished?: boolean; speed?: number; device?: string; at?: number }>()
    const prev = await progressRow(s.accountId, id)
    // `at`: when the player was at this spot. Saves made offline arrive late, so the newest listening wins,
    // not the newest request (a phone back in signal mustn't rewind what another device played since).
    const now = Number.isFinite(b.at) && (b.at as number) > 0 ? Math.min(Number(b.at), Date.now()) : Date.now()
    if (prev && prev.updatedAt > now) return c.json({ ok: true, finished: !!prev.finished, stale: true })
    // Listening stats: count forward progress, capped so seeks don't inflate it
    if (prev && !b.finished) {
      const delta = b.position - prev.position
      const wall = now - prev.updatedAt
      if (delta > 0 && delta <= Math.max(wall, 1000) * 3.5 + 5000) {
        const listened = Math.min(delta / (b.speed || 1), wall + 5000)
        await db.run(
          'INSERT INTO listening (accountId, day, ms) VALUES (?, ?, ?) ON CONFLICT(accountId, day) DO UPDATE SET ms = listening.ms + excluded.ms',
          s.accountId,
          dayKey(now),
          Math.round(listened),
        )
      }
    }
    const finished = b.finished ?? (prev?.finished && b.position >= prev.position ? true : b.duration > 0 && b.position >= b.duration - 30000)
    await saveProgressRow(s.accountId, id, { trackId: String(b.trackId), offset: b.offset, position: b.position, duration: b.duration, finished: !!finished, speed: b.speed, updatedAt: now })

    // Mirror into Plex (throttled): per-part resume point, and played state for the book
    const plex = bookPlex(s)
    const key = `${s.accountId}:${id}`
    if (plex && (now - (lastPlexSync.get(key) ?? 0) > 30000 || b.finished !== undefined)) {
      lastPlexSync.set(key, now)
      void plex.raw('/:/progress', { key: b.trackId, identifier: 'com.plexapp.plugins.library', time: Math.round(b.offset), state: 'stopped' }).catch(() => null)
      if (b.finished === true) void plex.scrobble(id)
      if (b.finished === false && prev?.finished) void plex.scrobble(id, false)
    }
    // Mirror into Audiobookshelf when this account is linked and it's the same audio there
    const meta = cachedMeta(id)
    if (meta?.source === 'abs-item' && meta.absItemId && meta.duration && durationsMatch(b.duration, meta.duration)) {
      const auth = await absAuth(s)
      if (auth) absPushProgress(s.accountId, auth, meta.absItemId, b.position, b.duration, !!finished, !!prev && !!prev.finished !== !!finished)
    }
    writePlayerState(s.accountId, { mode: 'book', bookId: id, trackId: String(b.trackId), offset: Math.max(0, Math.round(b.offset)), device: String(b.device ?? '').slice(0, 60) })
    return c.json({ ok: true, finished })
  })


  app.post('/api/books/:id/bookmarks', async (c) => {
    const s = c.get('session')
    const b = await c.req.json<{ id?: string; trackId: string; offset: number; position: number; note?: string; createdAt?: number }>()
    const bm: Bookmark = {
      // The app picks the id (a bookmark added offline is sent later, maybe twice): the same id is the same bookmark
      id: typeof b.id === 'string' && UUID.test(b.id) ? b.id.toLowerCase() : crypto.randomUUID(),
      bookId: c.req.param('id'),
      trackId: String(b.trackId),
      offset: Math.round(b.offset),
      position: Math.round(b.position),
      note: String(b.note ?? '').slice(0, 500),
      createdAt: Number.isFinite(b.createdAt) && (b.createdAt as number) > 0 ? Math.min(Number(b.createdAt), Date.now()) : Date.now(),
    }
    await db.run(
      'INSERT INTO bookmarks (id, accountId, bookId, trackId, offset, position, note, createdAt) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING',
      bm.id, s.accountId, bm.bookId, bm.trackId, bm.offset, bm.position, bm.note, bm.createdAt,
    )
    return c.json(bm)
  })

  app.get('/api/bookmarks/counts', async (c) => {
    const rows = await db.all<{ bookId: string; n: number }>('SELECT bookId, COUNT(*) AS n FROM bookmarks WHERE accountId = ? GROUP BY bookId', c.get('session').accountId)
    return c.json(Object.fromEntries(rows.map((r) => [r.bookId, r.n])))
  })

  app.patch('/api/bookmarks/:id', async (c) => {
    const { note } = await c.req.json<{ note: string }>()
    await db.run('UPDATE bookmarks SET note = ? WHERE id = ? AND accountId = ?', String(note).slice(0, 500), c.req.param('id'), c.get('session').accountId)
    return c.json({ ok: true })
  })

  app.delete('/api/bookmarks/:id', async (c) => {
    await db.run('DELETE FROM bookmarks WHERE id = ? AND accountId = ?', c.req.param('id'), c.get('session').accountId)
    return c.json({ ok: true })
  })
}
