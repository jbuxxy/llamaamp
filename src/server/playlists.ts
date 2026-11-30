// Playlists live in Plex: LlamaAmp creates, edits and deletes them there, so
// they show up in every Plex app (and DJ Llama) for the same user. Jukebox
// rooms record what they played; the host can turn a session into a playlist.
import type { Hono } from 'hono'
import type { JukeboxPlay, JukeboxSession, Person, Track } from '../shared/types'
import { type Plex, type Raw, toPlaylist } from './plex'
import { db } from './db'
import { dropJukeboxSession, isLiveHistory, JUKEBOX_HISTORY_ROOMS } from './rooms'
import type { Session } from './sessions'

type Env = { Variables: { session: Session; plex: Plex } }

const ID = /^\d+$/
const MAX_ITEMS = 1000

/** Plex addresses library items by a server-scoped URI. */
const itemsUri = (s: Session, ids: string[]) => `server://${s.machineId}/com.plexapp.plugins.library/library/metadata/${ids.join(',')}`

function cleanIds(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null
  const ids = [...new Set(v.map(String))].filter((x) => ID.test(x)).slice(0, MAX_ITEMS)
  return ids.length ? ids : null
}

const cleanTitle = (v: unknown) => String(v ?? '').trim().slice(0, 120)

async function createPlaylist(plex: Plex, s: Session, title: string, ids: string[]) {
  const mc = await plex.send('POST', '/playlists', { type: 'audio', smart: 0, title, uri: itemsUri(s, ids) })
  const created = ((mc.Metadata ?? []) as Raw[])[0]
  if (!created) throw new Error('Plex did not return the new playlist')
  return toPlaylist(created)
}

interface SessionRow {
  id: string
  code: string
  name: string
  startedAt: number
  /** Your own saved playlist: the host's, or a guest's from jukebox_members */
  playlistId: string | null
  /** Null when you hosted it */
  hostedBy: string | null
}

async function playsOf(id: string): Promise<JukeboxPlay[]> {
  const rows = await db.all<{ track: string; requestedBy: string | null; playedAt: number }>(
    'SELECT track, requestedBy, playedAt FROM jukebox_plays WHERE sessionId = ? ORDER BY playedAt',
    id,
  )
  return rows.map((r) => ({ track: JSON.parse(r.track) as Track, requestedBy: r.requestedBy ? (JSON.parse(r.requestedBy) as Person) : null, playedAt: r.playedAt }))
}

/** Rooms you hosted or were in as a signed-in guest, with your own playlist for each. */
const MY_SESSIONS = `SELECT s.id, s.code, s.name, s.startedAt,
    CASE WHEN s.hostAccountId = ?1 THEN s.playlistId ELSE m.playlistId END AS playlistId,
    CASE WHEN s.hostAccountId = ?1 THEN NULL ELSE COALESCE(s.hostName, 'the host') END AS hostedBy
  FROM jukebox_sessions s LEFT JOIN jukebox_members m ON m.sessionId = s.id AND m.accountId = ?1
  WHERE (s.hostAccountId = ?1 OR m.accountId IS NOT NULL)`

const ownSession = (accountId: number, id: string) => db.get<SessionRow>(`${MY_SESSIONS} AND s.id = ?2`, accountId, id)

function setSavedPlaylist(row: SessionRow, accountId: number, playlistId: string | null) {
  if (row.hostedBy === null) return db.run('UPDATE jukebox_sessions SET playlistId = ? WHERE id = ?', playlistId, row.id)
  return db.run('UPDATE jukebox_members SET playlistId = ? WHERE sessionId = ? AND accountId = ?', playlistId, row.id, accountId)
}

export function playlistRoutes(app: Hono<Env>) {
  // ---------- playlists (pushed to Plex) ----------
  app.post('/api/playlists', async (c) => {
    const body = await c.req.json<{ title?: string; trackIds?: unknown }>()
    const title = cleanTitle(body.title)
    const ids = cleanIds(body.trackIds)
    if (!title) return c.json({ error: 'Give the playlist a name' }, 400)
    if (!ids) return c.json({ error: 'Add at least one track' }, 400)
    return c.json(await createPlaylist(c.get('plex'), c.get('session'), title, ids))
  })

  app.post('/api/playlists/:id/items', async (c) => {
    const id = c.req.param('id')
    const ids = cleanIds((await c.req.json<{ trackIds?: unknown }>()).trackIds)
    if (!ID.test(id) || !ids) return c.json({ error: 'Nothing to add' }, 400)
    await c.get('plex').send('PUT', `/playlists/${id}/items`, { uri: itemsUri(c.get('session'), ids) })
    return c.json({ ok: true, added: ids.length })
  })

  app.delete('/api/playlists/:id/items/:itemId', async (c) => {
    const { id, itemId } = c.req.param()
    if (!ID.test(id) || !ID.test(itemId)) return c.json({ error: 'Bad id' }, 400)
    await c.get('plex').send('DELETE', `/playlists/${id}/items/${itemId}`)
    return c.json({ ok: true })
  })

  app.patch('/api/playlists/:id', async (c) => {
    const id = c.req.param('id')
    const title = cleanTitle((await c.req.json<{ title?: string }>()).title)
    if (!ID.test(id) || !title) return c.json({ error: 'Give the playlist a name' }, 400)
    await c.get('plex').send('PUT', `/playlists/${id}`, { title })
    return c.json({ ok: true })
  })

  app.delete('/api/playlists/:id', async (c) => {
    const id = c.req.param('id')
    if (!ID.test(id)) return c.json({ error: 'Bad id' }, 400)
    await c.get('plex').send('DELETE', `/playlists/${id}`)
    const me = c.get('session').accountId
    await db.run('UPDATE jukebox_sessions SET playlistId = NULL WHERE playlistId = ? AND hostAccountId = ?', id, me)
    await db.run('UPDATE jukebox_members SET playlistId = NULL WHERE playlistId = ? AND accountId = ?', id, me)
    return c.json({ ok: true })
  })

  // ---------- jukebox history: rooms you hosted, and ones you were in ----------
  app.get('/api/jukebox/sessions', async (c) => {
    const rows = await db.all<SessionRow & { plays: number }>(
      `SELECT q.*, (SELECT COUNT(*) FROM jukebox_plays p WHERE p.sessionId = q.id) AS plays FROM (${MY_SESSIONS}) q
       WHERE EXISTS (SELECT 1 FROM jukebox_plays p WHERE p.sessionId = q.id) ORDER BY q.startedAt DESC LIMIT ?2`,
      c.get('session').accountId,
      JUKEBOX_HISTORY_ROOMS,
    )
    // Up to four different covers per room, from what it played
    const covers = new Map<string, string[]>()
    if (rows.length) {
      const plays = await db.all<{ sessionId: string; track: string }>(
        `SELECT sessionId, track FROM jukebox_plays WHERE sessionId IN (${rows.map(() => '?').join(',')}) ORDER BY playedAt`,
        ...rows.map((r) => r.id),
      )
      for (const { sessionId, track } of plays) {
        const list = covers.get(sessionId) ?? []
        let t: string | null = null
        try {
          t = (JSON.parse(track) as { thumb?: string | null }).thumb ?? null
        } catch {}
        if (t && list.length < 4 && !list.includes(t)) covers.set(sessionId, [...list, t])
      }
    }
    const out: JukeboxSession[] = rows.map((r) => ({ ...r, covers: covers.get(r.id) ?? [], live: isLiveHistory(r.id) }))
    return c.json(out)
  })

  app.get('/api/jukebox/sessions/:id', async (c) => {
    const row = await ownSession(c.get('session').accountId, c.req.param('id'))
    if (!row) return c.json({ error: 'Not found' }, 404)
    return c.json({ session: { ...row, live: isLiveHistory(row.id) }, plays: await playsOf(row.id) })
  })

  /** Save (or re-save) what a room played as a Plex playlist, in play order without repeats. */
  app.post('/api/jukebox/sessions/:id/playlist', async (c) => {
    const s = c.get('session')
    const row = await ownSession(s.accountId, c.req.param('id'))
    if (!row) return c.json({ error: 'Not found' }, 404)
    const ids = cleanIds((await playsOf(row.id)).map((p) => p.track.id))
    if (!ids) return c.json({ error: 'Nothing has played in this room yet' }, 400)
    const plex = c.get('plex')
    const day = new Date(row.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: process.env.TZ || undefined })
    const title = cleanTitle((await c.req.json<{ title?: string }>().catch(() => ({}) as { title?: string })).title) || `Jukebox · ${row.name} · ${day}`
    // Already saved: append anything new instead of making a second playlist
    if (row.playlistId) {
      const existing = await plex.get(`/playlists/${row.playlistId}/items`).catch(() => null)
      if (existing) {
        const have = new Set(((existing.Metadata ?? []) as Raw[]).map((m) => String(m.ratingKey)))
        const fresh = ids.filter((x) => !have.has(x))
        if (fresh.length) await plex.send('PUT', `/playlists/${row.playlistId}/items`, { uri: itemsUri(s, fresh) })
        return c.json({ playlistId: row.playlistId, added: fresh.length, created: false })
      }
    }
    const pl = await createPlaylist(plex, s, title, ids)
    await setSavedPlaylist(row, s.accountId, pl.id)
    return c.json({ playlistId: pl.id, added: ids.length, created: true })
  })

  app.delete('/api/jukebox/sessions/:id', async (c) => {
    const row = await ownSession(c.get('session').accountId, c.req.param('id'))
    if (!row) return c.json({ error: 'Not found' }, 404)
    // A guest only takes it off their own list; the host deletes the room's history for everyone
    if (row.hostedBy !== null) {
      await db.run('DELETE FROM jukebox_members WHERE sessionId = ? AND accountId = ?', row.id, c.get('session').accountId)
      return c.json({ ok: true })
    }
    if (isLiveHistory(row.id)) return c.json({ error: 'End the room first' }, 409)
    await db.tx((q) => dropJukeboxSession(row.id, q))
    return c.json({ ok: true })
  })
}
