import type { QueueItem, QueueRequest, Track } from './types'

/** Priority order for the guest interleave queue: most upvotes first, then oldest first. */
export function sortRequests(requests: QueueRequest[]): QueueRequest[] {
  return [...requests].sort(
    (a, b) => b.voters.length - a.voters.length || a.createdAt - b.createdAt,
  )
}

interface SandwichInput {
  /** Guest/priority requests, already in priority order */
  requests: QueueRequest[]
  /** Host's original playlist */
  playlist: Track[]
  /** Play order over `playlist` (identity or shuffled) */
  order: number[]
  /** Position within `order` of the last playlist track that played (the "saved index") */
  orderPos: number
  repeat: 'off' | 'all' | 'one'
  /** The item currently on deck (needed for repeat-one) */
  current: QueueItem | null
}

export type SandwichNext =
  | { kind: 'request'; item: QueueItem; requestId: string }
  | { kind: 'playlist'; item: QueueItem; orderPos: number }
  | { kind: 'repeat'; item: QueueItem }
  | null

/**
 * The Sandwich Priority Queue decision. Pure: it only peeks — committing
 * (consuming a request / advancing orderPos) is the caller's job once the
 * transition actually happens.
 *
 *   track completes → guest queue empty? → no: shift top request (tagged "Requested by")
 *                                        → yes: playlist[savedIndex + 1]
 *
 * The saved index never moves while requests play, so the original playlist
 * resumes exactly where it left off once the guest queue drains.
 */
export function resolveNext(input: SandwichInput): SandwichNext {
  const { requests, playlist, order, orderPos, repeat, current } = input
  if (repeat === 'one' && current) return { kind: 'repeat', item: current }

  const top = requests[0]
  if (top) {
    return {
      kind: 'request',
      requestId: top.id,
      item: { ...top.track, requestId: top.id, requestedBy: top.requestedBy },
    }
  }

  if (playlist.length === 0) return null
  let nextPos = orderPos + 1
  if (nextPos >= order.length) {
    if (repeat !== 'all') return null
    nextPos = 0
  }
  const track = playlist[order[nextPos]]
  if (!track) return null
  return { kind: 'playlist', item: { ...track }, orderPos: nextPos }
}

/** The next `n` tracks of the original playlist after the saved index (for the "resumes after" preview). */
export function upcomingFromPlaylist(
  playlist: Track[],
  order: number[],
  orderPos: number,
  n: number,
  repeat: 'off' | 'all' | 'one' = 'off',
): Track[] {
  const out: Track[] = []
  if (playlist.length === 0) return out
  for (let i = 1; out.length < n && i <= order.length; i++) {
    let pos = orderPos + i
    if (pos >= order.length) {
      if (repeat !== 'all') break
      pos %= order.length
    }
    const t = playlist[order[pos]]
    if (t) out.push(t)
  }
  return out
}

/** Votes it takes to skip a song: 2 in a room of up to 4 people (the host included), 3 in a bigger one. */
export function skipsNeeded(people: number): number {
  return people <= 4 ? 2 : 3
}

/** Where a playlist song sits in the play order, looking ahead of the current song (and around, when repeating). */
export function upcomingPos(playlist: Track[], order: number[], orderPos: number, trackId: string, repeat: 'off' | 'all' | 'one' = 'off'): number {
  for (let i = 1; i < order.length; i++) {
    let pos = orderPos + i
    if (pos >= order.length) {
      if (repeat !== 'all') break
      pos %= order.length
    }
    if (playlist[order[pos]]?.id === trackId) return pos
  }
  return -1
}

/** Fisher–Yates shuffle of indices, keeping `pinFirst` (if given) at position 0. */
export function shuffledOrder(length: number, pinFirst?: number): number[] {
  const idx = Array.from({ length }, (_, i) => i)
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  if (pinFirst !== undefined && pinFirst >= 0 && pinFirst < length) {
    const at = idx.indexOf(pinFirst)
    ;[idx[0], idx[at]] = [idx[at], idx[0]]
  }
  return idx
}

/** Reorder so the same artist doesn't play back-to-back where avoidable. */
export function spaceArtists<T extends { artist: string }>(tracks: T[]): T[] {
  const pool = [...tracks]
  const out: T[] = []
  while (pool.length) {
    const last = out[out.length - 1]?.artist
    let i = pool.findIndex((t) => t.artist !== last)
    if (i < 0) i = 0
    out.push(pool.splice(i, 1)[0])
  }
  return out
}

/** A shuffled copy (Fisher–Yates; sort(() => Math.random() - 0.5) is biased). */
export function shuffled<T>(a: readonly T[]): T[] {
  return shuffledOrder(a.length).map((i) => a[i])
}

/** `n` items spread evenly across `list` (all of it when it's no longer than that), in order. Thins a long sonic
 *  path so it still drifts step by step from one end to the other, just in bigger steps. */
export function evenly<T>(list: readonly T[], n: number): T[] {
  if (list.length <= n) return [...list]
  if (n <= 0) return []
  return Array.from({ length: n }, (_, i) => list[Math.round(((i + 1) * (list.length + 1)) / (n + 1)) - 1])
}

/** Shuffle switched on or off mid-queue. What has played stays played (no repeats); the playlist's own songs still
 *  to come are shuffled, or put back in playlist order. Songs added since keep their place: a Journey Here stays
 *  next, DJ mode's picks stay after the playlist (DJ only takes over once the playlist is done). */
export function reorderUpcoming(playlist: readonly Pick<Track, 'via'>[], order: readonly number[], orderPos: number, shuffle: boolean): number[] {
  const rest = order.slice(orderPos + 1)
  const own = rest.filter((i) => !playlist[i]?.via)
  return [
    ...order.slice(0, orderPos + 1),
    ...rest.filter((i) => playlist[i]?.via === 'journey'),
    ...(shuffle ? shuffled(own) : [...own].sort((a, b) => a - b)),
    ...rest.filter((i) => playlist[i]?.via === 'dj'),
  ]
}
