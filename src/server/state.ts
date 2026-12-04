// "Pick up where you left off" across devices, plus listening history.
// Per-account rows in the database (db.ts).
import type { Hono } from 'hono'
import { withStoredQueue } from '../shared/playerState'
import type { PlayerSnapshot, Track } from '../shared/types'
import { db } from './db'
import type { Plex } from './plex'
import type { Session } from './sessions'

/** "Last played" for cross-device resume (music snapshots, and every book progress save). In the background. */
export function writePlayerState(accountId: number, snap: PlayerSnapshot) {
  db.later(
    'INSERT INTO player_state (accountId, data, updatedAt) VALUES (?, ?, ?) ON CONFLICT (accountId) DO UPDATE SET data = excluded.data, updatedAt = excluded.updatedAt',
    accountId,
    JSON.stringify(snap),
    Date.now(),
  )
}

// The local date (YYYY-MM-DD) of a time, where the server is (TZ).
const localDay = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))

export function stateRoutes(app: Hono<{ Variables: { session: Session; plex: Plex } }>) {
  app.get('/api/player/state', async (c) => {
    await db.flush() // (a save still on its way counts)
    const row = await db.get<{ data: string; updatedAt: number }>('SELECT data, updatedAt FROM player_state WHERE accountId = ?', c.get('session').accountId)
    return c.json(row ? { ...JSON.parse(row.data), updatedAt: row.updatedAt } : null)
  })

  app.put('/api/player/state', async (c) => {
    const save = await c.req.json<PlayerSnapshot>()
    if (!save?.trackId || (save.mode !== 'music' && save.mode !== 'book')) return c.json({ error: 'Bad state' }, 400)
    const accountId = c.get('session').accountId
    await db.flush()
    const row = await db.get<{ data: string }>('SELECT data FROM player_state WHERE accountId = ?', accountId)
    const b = withStoredQueue(save, row ? JSON.parse(row.data) : null)
    if (!b) return c.json({ ok: true, needQueue: true })
    const snap: PlayerSnapshot = {
      mode: b.mode,
      bookId: b.bookId,
      trackId: String(b.trackId),
      offset: Math.max(0, Number(b.offset) || 0),
      current: b.current,
      playlist: b.mode === 'music' ? (b.playlist ?? []).slice(0, 1000) : undefined,
      order: b.mode === 'music' ? (b.order ?? []).slice(0, 1000) : undefined,
      orderPos: b.orderPos,
      contextTitle: String(b.contextTitle ?? '').slice(0, 200),
      playlistId: b.mode === 'music' && /^\d+$/.test(String(b.playlistId ?? '')) ? String(b.playlistId) : undefined,
      shuffle: !!b.shuffle,
      repeat: b.repeat,
      djMode: !!b.djMode,
      device: String(b.device ?? '').slice(0, 60),
    }
    writePlayerState(accountId, snap)
    return c.json({ ok: true })
  })

  /** Called when a music track passes 90%: LlamaAmp's own play history. (Plex marks it played from the
   *  player's timeline reports, src/server/plex-timeline.ts -- scrobbling here too would count it twice.) */
  app.post('/api/history', async (c) => {
    const s = c.get('session')
    const t = await c.req.json<Track & { requestedBy?: string }>()
    if (!t?.id) return c.json({ error: 'Bad track' }, 400)
    await db.run(
      'INSERT INTO history (accountId, trackId, title, artist, album, artistId, thumb, duration, playedAt, requestedBy) VALUES (?,?,?,?,?,?,?,?,?,?)',
      s.accountId,
      String(t.id),
      String(t.title ?? '').slice(0, 300),
      String(t.artist ?? '').slice(0, 300),
      String(t.album ?? '').slice(0, 300),
      t.artistId ?? null,
      t.thumb ?? null,
      Number(t.duration) || 0,
      Date.now(),
      t.requestedBy ?? null,
    )
    return c.json({ ok: true })
  })

  app.get('/api/stats', async (c) => {
    const a = c.get('session').accountId
    const week = Date.now() - 7 * 86400000
    const month = Date.now() - 30 * 86400000
    const weekMs = (await db.get<{ ms: number }>('SELECT COALESCE(SUM(duration),0) AS ms FROM history WHERE accountId = ? AND playedAt > ?', a, week))?.ms ?? 0
    const totalPlays = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM history WHERE accountId = ?', a))?.n ?? 0
    // (Grouped by the columns listed, as Postgres wants; the picture is any one of the group's)
    const topArtists = await db.all<{ artist: string; artistId: string | null; thumb: string | null; plays: number }>(
      'SELECT artist, MAX(artistId) AS artistId, MAX(thumb) AS thumb, COUNT(*) AS plays FROM history WHERE accountId = ? AND playedAt > ? GROUP BY artist ORDER BY plays DESC, MAX(playedAt) DESC LIMIT 8',
      a,
      month,
    )
    const topTracks = await db.all<{ trackId: string; title: string; artist: string; thumb: string | null; plays: number }>(
      'SELECT trackId, MAX(title) AS title, MAX(artist) AS artist, MAX(thumb) AS thumb, COUNT(*) AS plays FROM history WHERE accountId = ? AND playedAt > ? GROUP BY trackId ORDER BY plays DESC, MAX(playedAt) DESC LIMIT 10',
      a,
      month,
    )
    const recent = await db.all<Track & { playedAt: number; requestedBy: string | null }>(
      'SELECT trackId AS id, title, artist, album, artistId, thumb, duration, playedAt, requestedBy FROM history WHERE accountId = ? ORDER BY playedAt DESC LIMIT 25',
      a,
    )
    // Minutes per local day this week
    const days = new Map<string, number>()
    for (const r of await db.all<{ playedAt: number; duration: number }>('SELECT playedAt, duration FROM history WHERE accountId = ? AND playedAt > ?', a, week)) {
      const day = localDay(r.playedAt)
      days.set(day, (days.get(day) ?? 0) + r.duration)
    }
    const byDay = [...days].map(([day, ms]) => ({ day, ms }))
    return c.json({ music: { weekMs, totalPlays, topArtists, topTracks, recent, byDay } })
  })
}
