import type { PlayerSnapshot } from './types'

/** A music save with no queue carries only the position, so a save every 15 s stays small even with a long queue.
 *  It joins the stored queue, or returns null when that's a different song: another device (or a book) saved last,
 *  and the sender has to send its whole queue. */
export function withStoredQueue(save: PlayerSnapshot, stored: PlayerSnapshot | null): PlayerSnapshot | null {
  if (save.mode !== 'music' || save.playlist) return save
  if (stored?.mode !== 'music' || stored.trackId !== String(save.trackId)) return null
  return { ...save, current: stored.current, playlist: stored.playlist, order: stored.order }
}
