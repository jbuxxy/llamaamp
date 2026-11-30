// Audiobookshelf progress sync, per LlamaAmp account.
//
// Who syncs: nobody by default; progress stays in LlamaAmp until an account connects its own ABS login in Settings. We
// check the password once with ABS, then (with the server's connection key, see abs.ts) mint an ABS API key that acts
// only as that ABS user, and store it encrypted. The password itself is never stored. Disconnecting deletes that key
// from ABS too.
//
// What syncs: whole-book position + finished state, for books matched to a real ABS library item whose length
// agrees with Plex's (same files), newest change wins.
import { env } from './env'
import { db } from './db'
import { seal, type Session, unseal } from './sessions'
import { absCall, absEnabled, absServerKey } from './abs'

interface AbsAuth {
  token: string
  username: string
}

interface AbsProgress {
  libraryItemId: string
  currentTime: number
  duration: number
  isFinished: boolean
  lastUpdate: number
}

type LinkRow = { accountId: number; absUserId: string; absUsername: string; keyId: string | null; apiKey: string; linkedAt: number }

/** This account's ABS identity for progress sync, or null (LlamaAmp-only progress). */
export async function absAuth(s: Session): Promise<AbsAuth | null> {
  if (!absEnabled()) return null
  const row = await db.get<LinkRow>('SELECT * FROM abs_links WHERE accountId = ?', s.accountId)
  return row ? { token: unseal(row.apiKey), username: row.absUsername } : null
}

export async function linkAbs(s: Session, username: string, password: string): Promise<{ ok: true; username: string } | { ok: false; error: string }> {
  if (!absEnabled()) return { ok: false, error: 'Audiobookshelf isn’t set up on this server' }
  // 1. Check the password with ABS (this is the only time we see it)
  let user: { id: string; username: string } | null = null
  try {
    const r = await fetch(`${env.absUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(10000),
    })
    if (r.status === 401) return { ok: false, error: 'Wrong Audiobookshelf username or password' }
    if (!r.ok) return { ok: false, error: `Audiobookshelf said ${r.status}` }
    user = ((await r.json()) as { user?: { id: string; username: string } }).user ?? null
  } catch {
    return { ok: false, error: 'Couldn’t reach Audiobookshelf' }
  }
  if (!user) return { ok: false, error: 'Audiobookshelf didn’t return a user' }
  // 2. Mint a key that acts only as that ABS user (needs the server's admin connection)
  const made = await absCall<{ apiKey: { id: string; apiKey: string } }>(absServerKey(), '/api/api-keys', {
    method: 'POST',
    body: JSON.stringify({ name: `LlamaAmp · ${s.username}`, userId: user.id, isActive: true }),
  })
  if (!made.data?.apiKey?.apiKey) return { ok: false, error: 'Couldn’t create an Audiobookshelf key (the server key needs admin rights)' }
  // Replacing an older link: retire its key
  await unlinkAbs(s)
  await db.run(
    `INSERT INTO abs_links (accountId, absUserId, absUsername, keyId, apiKey, linkedAt) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (accountId) DO UPDATE SET absUserId = excluded.absUserId, absUsername = excluded.absUsername, keyId = excluded.keyId,
     apiKey = excluded.apiKey, linkedAt = excluded.linkedAt`,
    s.accountId,
    user.id,
    user.username,
    made.data.apiKey.id,
    seal(made.data.apiKey.apiKey),
    Date.now(),
  )
  progressCache.clear()
  return { ok: true, username: user.username }
}

export async function unlinkAbs(s: Session) {
  const row = await db.get<{ keyId: string | null }>('SELECT keyId FROM abs_links WHERE accountId = ?', s.accountId)
  if (!row) return
  if (row.keyId) await absCall(absServerKey(), `/api/api-keys/${encodeURIComponent(row.keyId)}`, { method: 'DELETE' })
  await db.run('DELETE FROM abs_links WHERE accountId = ?', s.accountId)
  progressCache.clear()
}

// ---------- progress ----------
const progressCache = new Map<string, { at: number; map: Map<string, AbsProgress> }>()

/** All of this ABS user's book progress, by library item id (cached briefly; the shelf asks often). */
export async function absAllProgress(auth: AbsAuth): Promise<Map<string, AbsProgress>> {
  const hit = progressCache.get(auth.token)
  if (hit && Date.now() - hit.at < 20_000) return hit.map
  const r = await absCall<{ mediaProgress?: (AbsProgress & { episodeId?: string | null })[] }>(auth.token, '/api/me')
  const map = new Map<string, AbsProgress>()
  for (const p of r.data?.mediaProgress ?? []) if (!p.episodeId) map.set(p.libraryItemId, p)
  if (r.data) progressCache.set(auth.token, { at: Date.now(), map })
  return map
}

export async function absItemProgress(auth: AbsAuth, itemId: string): Promise<AbsProgress | null> {
  const r = await absCall<AbsProgress>(auth.token, `/api/me/progress/${encodeURIComponent(itemId)}`)
  return r.data
}

/** Same files in both? (Otherwise a position in one isn't the same moment in the other.) */
export const durationsMatch = (plexMs: number, absMs: number) => plexMs > 0 && absMs > 0 && Math.abs(plexMs - absMs) <= Math.max(60_000, absMs * 0.01)

// Writes are throttled per book to one every 30 s, always sending the latest position (trailing), and sent
// immediately when the finished state changes.
const pending = new Map<string, { auth: AbsAuth; itemId: string; ms: number; durMs: number; finished: boolean }>()
const lastPush = new Map<string, number>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()

async function flush(key: string) {
  const p = pending.get(key)
  timers.delete(key)
  if (!p) return
  pending.delete(key)
  lastPush.set(key, Date.now())
  const dur = p.durMs / 1000
  const cur = Math.min(p.ms / 1000, dur)
  await absCall(p.auth.token, `/api/me/progress/${encodeURIComponent(p.itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ currentTime: cur, duration: dur, progress: dur ? cur / dur : 0, isFinished: p.finished }),
  })
  // our own write shouldn't look like a newer change from another app
  const cached = progressCache.get(p.auth.token)?.map.get(p.itemId)
  if (cached) Object.assign(cached, { currentTime: cur, isFinished: p.finished, lastUpdate: Date.now() })
}

export function absPushProgress(accountId: number, auth: AbsAuth, itemId: string, ms: number, durMs: number, finished: boolean, finishedChanged: boolean) {
  const key = `${accountId}:${itemId}`
  pending.set(key, { auth, itemId, ms, durMs, finished })
  const wait = 30_000 - (Date.now() - (lastPush.get(key) ?? 0))
  if (finishedChanged || wait <= 0) {
    clearTimeout(timers.get(key))
    void flush(key)
  } else if (!timers.has(key)) timers.set(key, setTimeout(() => void flush(key), wait))
}
