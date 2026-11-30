// Writes that must reach the server eventually: book progress and bookmark changes. Each is written here first
// (localStorage, synchronous, so it survives the page being killed mid-request), then sent; it leaves the outbox
// only once the server has it. Out of signal on a hike, they wait and go out when the connection comes back.
//
// Progress is one entry per book (only the newest spot matters; the server keeps the newest by `at`).
import { api } from '../lib/api'
import { isNetworkError, markOnline, onReconnect } from './net'

export interface OutboxEntry {
  key: string
  path: string
  method: 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  /** What the result means to the app (see onSent) */
  kind?: string
  meta?: Record<string, string>
  /** Bumped on every change, so a reply to an older version doesn't remove a newer one */
  v?: number
}

const KEY = 'llamaamp:outbox'
const read = (): OutboxEntry[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as OutboxEntry[]
  } catch {
    return []
  }
}
const write = (list: OutboxEntry[]) => localStorage.setItem(KEY, JSON.stringify(list))

export const pending = () => read()
export const pendingEntry = (key: string) => read().find((e) => e.key === key)

/** Add or replace (same key) an entry, then try to send everything. */
export function enqueue(entry: OutboxEntry, sendNow = true) {
  const list = read()
  const i = list.findIndex((e) => e.key === entry.key)
  const v = (i >= 0 ? (list[i].v ?? 0) : 0) + 1
  if (i >= 0) list[i] = { ...entry, v }
  else list.push({ ...entry, v })
  write(list)
  if (sendNow) void flush()
}

export function updateEntry(key: string, fn: (e: OutboxEntry) => OutboxEntry) {
  write(read().map((e) => (e.key === key ? { ...fn(e), v: (e.v ?? 0) + 1 } : e)))
}

export function drop(key: string) {
  write(read().filter((e) => e.key !== key))
}

const handlers = new Map<string, (result: unknown, e: OutboxEntry) => void>()
export function onSent(kind: string, fn: (result: unknown, e: OutboxEntry) => void) {
  handlers.set(kind, fn)
}

let flushing: Promise<void> | null = null
/** Send queued writes in order. Stops at the first network failure (still offline); drops ones the server refuses. */
export function flush(keepalive = false): Promise<void> {
  flushing ??= (async () => {
    try {
      for (const e of read()) {
        try {
          const result = await api(e.path, { method: e.method, body: e.body === undefined ? undefined : JSON.stringify(e.body), keepalive })
          const now = read()
          if (now.find((x) => x.key === e.key)?.v === e.v) write(now.filter((x) => x.key !== e.key))
          if (e.kind) handlers.get(e.kind)?.(result, e)
        } catch (err) {
          if (isNetworkError(err)) return
          const status = (err as { status?: number }).status ?? 0
          // 4xx: it will never succeed (signed out → it waits for sign-in instead); 5xx: try again later
          if (status >= 400 && status < 500 && status !== 401) drop(e.key)
          else return
        }
      }
    } finally {
      flushing = null
    }
  })()
  return flushing
}

/** For keepalive sends while the page is closing (fire and forget; the entries stay until confirmed). Progress
 *  only: sending it twice is harmless, a bookmark twice would be two bookmarks. */
export function flushOnExit() {
  for (const e of read().filter((x) => x.key.startsWith('progress:'))) {
    fetch(`/api${e.path}`, {
      method: e.method,
      body: e.body === undefined ? undefined : JSON.stringify(e.body),
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-LlamaAmp': '1' },
    }).then(
      (r) => {
        if (!r.ok) return
        const now = read()
        if (now.find((x) => x.key === e.key)?.v === e.v) write(now.filter((x) => x.key !== e.key))
        markOnline(true)
      },
      () => {},
    )
  }
}

onReconnect(() => void flush())
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void flush()
})
setInterval(() => {
  if (read().length) void flush()
}, 30_000)
void flush()
