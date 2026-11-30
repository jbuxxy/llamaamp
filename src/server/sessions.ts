import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { db } from './db'
import { env } from './env'

export interface Session {
  /** SHA-256 of the cookie value: the raw session secret is never stored */
  id: string
  accountId: number
  username: string
  thumb: string | null
  serverName: string
  serverUrl: string
  /** Server access token for this user (never sent to the browser; AES-256-GCM encrypted in the db) */
  token: string
  machineId: string
  sectionId: string | null
  /** Audiobook library (an 'artist'-type Plex section) */
  bookSectionId: string | null
  librariesConfirmed: number
  createdAt: number
  lastSeen: number
}

const SESSION_TTL_MS = 180 * 24 * 3600 * 1000

mkdirSync(env.dataDir, { recursive: true, mode: 0o700 })

// ---------- secrets at rest ----------
/** Session ids are stored hashed, so a leaked db (or backup) can't be replayed as a login. */
const hashSessionId = (raw: string) => createHash('sha256').update(raw).digest('hex')

function loadKey(): Buffer {
  const parse = (v: string) => {
    const t = v.trim()
    const b = /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64')
    if (b.length !== 32) throw new Error('LLAMAAMP_SECRET_KEY must be 32 bytes (64 hex chars or base64)')
    return b
  }
  if (env.secretKey) return parse(env.secretKey)
  // Dev / first-run fallback: a key file beside the db (better than plaintext, worse than an env secret)
  const file = join(env.dataDir, 'secret.key')
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  console.warn('[llamaamp] LLAMAAMP_SECRET_KEY not set, using', file)
  return parse(readFileSync(file, 'utf8'))
}
const KEY = loadKey()
const SEALED = 'v1:'

export function seal(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', KEY, iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return SEALED + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')
}

export function unseal(stored: string): string {
  if (!stored.startsWith(SEALED)) return stored
  const b = Buffer.from(stored.slice(SEALED.length), 'base64')
  const d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}

/** Every live session, decrypted, by hashed id (loaded at start by initSessions). Changes are
 *  written to the database in the background. */
const cache = new Map<string, Session>()

/** At start: every live session into memory. Rows from before secrets were protected get a
 *  hashed id and an encrypted token; expired ones go. */
export async function initSessions() {
  await db.run('DELETE FROM sessions WHERE lastSeen < ?', Date.now() - SESSION_TTL_MS)
  for (const r of await db.all<Session>('SELECT * FROM sessions')) {
    const id = /^[0-9a-f]{64}$/.test(r.id) ? r.id : hashSessionId(r.id)
    if (id !== r.id || !r.token.startsWith(SEALED)) {
      await db.run('UPDATE sessions SET id = ?, token = ? WHERE id = ?', id, r.token.startsWith(SEALED) ? r.token : seal(r.token), r.id)
    }
    cache.set(id, { ...r, id, token: unseal(r.token) })
  }
}

/** Returns the session plus the raw cookie value, the only place the raw secret exists. */
export function createSession(s: Omit<Session, 'id' | 'createdAt' | 'lastSeen' | 'librariesConfirmed'>): { session: Session; cookie: string } {
  const cookie = randomBytes(32).toString('base64url')
  const id = hashSessionId(cookie)
  const now = Date.now()
  // Carry library choices over from this account's previous sessions
  const prev = [...cache.values()].filter((x) => x.accountId === s.accountId && x.librariesConfirmed === 1).sort((a, b) => b.lastSeen - a.lastSeen)[0]
  const row: Session = {
    ...s,
    ...(prev ? { sectionId: prev.sectionId, bookSectionId: prev.bookSectionId, librariesConfirmed: 1 } : { librariesConfirmed: 0 }),
    id,
    createdAt: now,
    lastSeen: now,
  }
  db.later(
    `INSERT INTO sessions (id,accountId,username,thumb,serverName,serverUrl,token,machineId,sectionId,bookSectionId,librariesConfirmed,createdAt,lastSeen)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    row.id, row.accountId, row.username, row.thumb, row.serverName, row.serverUrl, seal(row.token), row.machineId,
    row.sectionId, row.bookSectionId, row.librariesConfirmed, row.createdAt, row.lastSeen,
  )
  cache.set(id, row)
  return { session: row, cookie }
}

/** Look up a session by the raw cookie value. */
export function getSession(cookie: string | undefined): Session | null {
  if (!cookie) return null
  const id = hashSessionId(cookie)
  let s = cache.get(id)
  if (!s) return null
  if (Date.now() - s.lastSeen > SESSION_TTL_MS) {
    deleteSession(id)
    return null
  }
  if (Date.now() - s.lastSeen > 3600_000) {
    s = { ...s, lastSeen: Date.now() }
    db.later('UPDATE sessions SET lastSeen = ? WHERE id = ?', s.lastSeen, id)
  }
  cache.set(id, s)
  return s
}

/** A session by its stored (hashed) id: restoring rooms after a restart. */
export function sessionById(id: string): Session | null {
  return cache.get(id) ?? null
}

/** Library choices apply to every session of this Plex account. */
export function setLibraries(accountId: number, sectionId: string | null, bookSectionId: string | null) {
  db.later('UPDATE sessions SET sectionId = ?, bookSectionId = ?, librariesConfirmed = 1 WHERE accountId = ?', sectionId, bookSectionId, accountId)
  for (const [k, s] of cache) if (s.accountId === accountId) cache.set(k, { ...s, sectionId, bookSectionId, librariesConfirmed: 1 })
}

export function deleteSession(id: string) {
  db.later('DELETE FROM sessions WHERE id = ?', id)
  cache.delete(id)
}
