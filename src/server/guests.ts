// Guest passes: people without Plex access join a jukebox by scanning the QR
// code, typing a name and waiting for the host to let them in. Passes are kept in
// the database (keyed by a hash of the cookie, like sessions) so a refresh or a
// server restart rejoins an approved guest without asking again; they end when the
// guest leaves, the room closes, or after 12 hours. Approved guests can search the
// host's library, request, vote and remove their own picks for that one room.
import { createHash, randomBytes } from 'node:crypto'
import { db } from './db'

export interface GuestPass {
  id: string
  name: string
  room: string
  status: 'pending' | 'approved' | 'denied'
  createdAt: number
}

export const GUEST_COOKIE = 'llamaamp_guest'
export const GUEST_TTL_MS = 12 * 3600 * 1000
const MAX_PENDING_PER_ROOM = 8

const passes = new Map<string, GuestPass>() // sha256(cookie) → pass
const hash = (raw: string) => createHash('sha256').update(raw).digest('hex')

/** At start: the passes still good. */
export async function initGuests() {
  for (const row of await db.all<{ key: string; data: string }>('SELECT key, data FROM guest_passes')) {
    const p = JSON.parse(row.data) as GuestPass
    if (Date.now() - p.createdAt < GUEST_TTL_MS) passes.set(row.key, p)
    else await db.run('DELETE FROM guest_passes WHERE key = ?', row.key)
  }
}
const store = (key: string, p: GuestPass) => {
  passes.set(key, p)
  db.later('INSERT INTO guest_passes (key, data) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET data = excluded.data', key, JSON.stringify(p))
}
const unstore = (key: string) => {
  passes.delete(key)
  db.later('DELETE FROM guest_passes WHERE key = ?', key)
}

/** Save a pass after changing it (approve/deny). */
export function saveGuest(p: GuestPass) {
  for (const [k, x] of passes) if (x === p) store(k, p)
}

/** Printable, single-line, 1–24 chars. */
export function cleanName(v: unknown): string {
  return String(v ?? '')
    .replace(/[\p{C}<>]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24)
}

export function getGuest(cookie: string | undefined): GuestPass | null {
  if (!cookie) return null
  const key = hash(cookie)
  const p = passes.get(key)
  if (!p) return null
  if (Date.now() - p.createdAt > GUEST_TTL_MS) {
    unstore(key)
    return null
  }
  return p
}

export function roomGuests(room: string): GuestPass[] {
  return [...passes.values()].filter((p) => p.room === room && p.status !== 'denied').sort((a, b) => a.createdAt - b.createdAt)
}

/** New pending pass. `taken`: names already in the room, so nobody can pose as someone else. */
export function createGuest(room: string, name: string, taken: Set<string>): { pass: GuestPass; cookie: string } | { error: string } {
  if (roomGuests(room).filter((p) => p.status === 'pending').length >= MAX_PENDING_PER_ROOM) return { error: 'Too many people are waiting. Try again in a minute.' }
  const lower = new Set([...taken, ...roomGuests(room).map((p) => p.name)].map((n) => n.toLowerCase()))
  let unique = name
  for (let i = 2; lower.has(unique.toLowerCase()); i++) unique = `${name} ${i}`
  const cookie = randomBytes(32).toString('base64url')
  const pass: GuestPass = { id: randomBytes(9).toString('base64url'), name: unique, room, status: 'pending', createdAt: Date.now() }
  store(hash(cookie), pass)
  return { pass, cookie }
}

export function findGuest(room: string, id: string): GuestPass | undefined {
  return [...passes.values()].find((p) => p.room === room && p.id === id)
}

export function dropGuest(cookieOrPass: string | GuestPass) {
  if (typeof cookieOrPass === 'string') unstore(hash(cookieOrPass))
  else for (const [k, p] of passes) if (p === cookieOrPass) unstore(k)
}

export function dropRoomGuests(room: string) {
  for (const [k, p] of passes) if (p.room === room) unstore(k)
}

// Simple per-IP throttle on join attempts (5 per 10 minutes)
const attempts = new Map<string, number[]>()
export function allowAttempt(ip: string): boolean {
  const now = Date.now()
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 10 * 60_000)
  if (recent.length >= 5) return false
  recent.push(now)
  attempts.set(ip, recent)
  if (attempts.size > 5000) attempts.clear()
  return true
}
