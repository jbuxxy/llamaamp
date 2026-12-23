// Plex OAuth v2 PIN flow — same shape as DJ Llama's src/core/auth/plex.ts.
// The browser never sees a Plex token: the server keeps it in the session row
// and proxies every library/stream/art request.
import { env, PLEX_CLIENT_ID, PLEX_PRODUCT } from './env'

const PLEX_TV = 'https://plex.tv'

export function plexHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    Accept: 'application/json',
    'X-Plex-Client-Identifier': PLEX_CLIENT_ID,
    'X-Plex-Product': PLEX_PRODUCT,
    'X-Plex-Version': '1.0',
    'X-Plex-Platform': 'Chrome',
    'X-Plex-Device': 'LlamaAmp',
    ...extra,
  }
}

/** strong: a long code for Plex's sign-in page; otherwise the 4-character one people type at plex.tv/link. */
export async function createPin(strong = true): Promise<{ id: number; code: string }> {
  const res = await fetch(`${PLEX_TV}/api/v2/pins${strong ? '?strong=true' : ''}`, {
    method: 'POST',
    headers: plexHeaders(),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Plex pin creation failed: ${res.status}`)
  const d = (await res.json()) as { id: number; code: string }
  return { id: d.id, code: d.code }
}

/** forwardUrl: where Plex sends the browser afterwards; left out for a phone that scanned the QR code. */
export function authAppUrl(code: string, forwardUrl?: string): string {
  const p = new URLSearchParams({
    clientID: PLEX_CLIENT_ID,
    code,
    'context[device][product]': PLEX_PRODUCT,
    ...(forwardUrl ? { forwardUrl } : {}),
  })
  return `https://app.plex.tv/auth#?${p.toString()}`
}

export async function checkPin(id: number): Promise<string | null> {
  const res = await fetch(`${PLEX_TV}/api/v2/pins/${id}`, {
    headers: plexHeaders(),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Plex pin check failed: ${res.status}`)
  const d = (await res.json()) as { authToken: string | null }
  return d.authToken || null
}

/** The first of these pins someone has signed in with. A pin that has run out doesn't spoil the others. */
export async function checkPins(ids: number[], check = checkPin): Promise<string | null> {
  const all = await Promise.allSettled(ids.map((id) => check(id)))
  for (const r of all) if (r.status === 'fulfilled' && r.value) return r.value
  if (!all.some((r) => r.status === 'fulfilled')) throw new Error('No pin could be checked')
  return null
}

interface PlexAccount {
  id: number
  username: string
  thumb: string | null
}

export async function getAccount(token: string): Promise<PlexAccount> {
  const res = await fetch(`${PLEX_TV}/api/v2/user`, {
    headers: plexHeaders({ 'X-Plex-Token': token }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Plex account lookup failed: ${res.status}`)
  const d = (await res.json()) as { id: number; username: string; title?: string; thumb?: string }
  return { id: d.id, username: d.username || d.title || `plex-${d.id}`, thumb: d.thumb ?? null }
}

interface ResolvedServer {
  name: string
  url: string
  token: string
  machineId: string
}

interface Resource {
  name: string
  provides: string
  product?: string
  owned: boolean
  clientIdentifier: string
  accessToken: string
  connections?: { uri: string; local: boolean; relay: boolean }[]
}

async function probe(url: string, token: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/identity`, {
      headers: plexHeaders({ 'X-Plex-Token': token }),
      signal: AbortSignal.timeout(4000),
    })
    return r.ok
  } catch {
    return false
  }
}

/**
 * A Plex Media Server in plex.tv's resource list. plex.tv sometimes lists a server's
 * provides without "server" (seen as just "sync"), so the product name counts too.
 */
export function isPlexServer(r: { provides?: string; product?: string }): boolean {
  return r.product === 'Plex Media Server' || (r.provides ?? '').split(',').includes('server')
}

/**
 * Find the Plex server this identity should use. Preference: PLEX_URL from the
 * environment (LAN, fastest), then local → direct remote → relay connections,
 * each verified live — plex.tv lists connections it can't always reach.
 */
export async function resolveServer(identityToken: string): Promise<ResolvedServer | null> {
  const res = await fetch(`${PLEX_TV}/api/v2/resources?includeHttps=1&includeRelay=1`, {
    headers: plexHeaders({ 'X-Plex-Token': identityToken }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Plex resource lookup failed: ${res.status}`)
  const all = ((await res.json()) as Resource[]).filter(isPlexServer)
  const server = env.plexMachineId
    ? all.find((r) => r.clientIdentifier === env.plexMachineId)
    : (all.find((r) => r.owned) ?? all[0])
  if (!server) return null
  const token = server.accessToken
  const candidates = [
    ...(env.plexUrl ? [env.plexUrl] : []),
    ...[...(server.connections ?? [])]
      .sort((a, b) => (a.local ? 0 : a.relay ? 2 : 1) - (b.local ? 0 : b.relay ? 2 : 1))
      .map((c) => c.uri),
  ]
  // Probe every candidate at once (unreachable ones each cost a 4 s timeout), then take the most preferred live one
  const live = await Promise.all(candidates.map((url) => probe(url, token)))
  const url = candidates.find((_, i) => live[i])
  return url ? { name: server.name, url, token, machineId: server.clientIdentifier } : null
}
