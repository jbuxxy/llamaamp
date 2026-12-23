// PLEX TIMELINE: tells Plex what each player is doing, the way Plex's own players do.
//
// Plex only adds a song to its play history (and fires its webhooks, which DJ Llama
// listens to) when a player reports its progress with /:/timeline while the song plays:
// playing / paused every few seconds, then "stopped" where it ended. A bare
// /:/scrobble only bumps the play count -- songs played in LlamaAmp never reached
// Plex's history, DJ Llama's listening stats or Plex's own "recently played".
//
// The player's now-playing heartbeat (src/server/nowplaying.ts: on play, pause, a new
// track, every 15 s while playing, and "stopped" when the app goes away) is forwarded
// here as a timeline report. Plex marks the song played itself once it passes 90%.
// Audiobooks report the file playing (a Plex track) and the position within it, so each
// file of a book is its own entry in Plex's history, the way songs are. Books that only
// exist in Audiobookshelf have no Plex id and aren't reported. Best effort: Plex being
// slow or down never affects playback.
import { plexHeaders } from './plex-auth'

export interface TimelineConn {
  serverUrl: string
  token: string
}

export interface TimelinePlayer {
  /** Stable per player (tab or installed app), so each shows in Plex as its own player. */
  key: string
  /** "LlamaAmp web", "LlamaAmp app" */
  client: string | null
  /** "iPhone", "Mac"... */
  device: string | null
}

export interface TimelineTrack {
  id: string
  state: 'playing' | 'paused' | 'stopped'
  /** ms */
  position: number
  /** ms */
  duration: number
}

type Sender = (url: string, headers: Record<string, string>) => Promise<unknown>

let sender: Sender = (url, headers) =>
  fetch(url, { headers, signal: AbortSignal.timeout(10_000) }).catch(() => null)

/** Tests swap the HTTP call out. */
export function setTimelineSender(fn: Sender | null) {
  sender = fn ?? ((url, headers) => fetch(url, { headers, signal: AbortSignal.timeout(10_000) }).catch(() => null))
}

const RATING_KEY = /^\d{1,12}$/

/** Reports one state of one track to Plex (no-op for anything that isn't a Plex track id). */
export function reportTimeline(conn: TimelineConn, player: TimelinePlayer, t: TimelineTrack) {
  if (!RATING_KEY.test(t.id) || !conn.serverUrl || !conn.token) return
  const duration = Math.max(0, Math.round(t.duration))
  const time = Math.max(0, Math.min(Math.round(t.position), duration || Number.MAX_SAFE_INTEGER))
  const u = new URL('/:/timeline', conn.serverUrl)
  u.search = new URLSearchParams({
    ratingKey: t.id,
    key: `/library/metadata/${t.id}`,
    identifier: 'com.plexapp.plugins.library',
    state: t.state,
    time: String(time),
    duration: String(duration),
  }).toString()
  const name = [player.client || 'LlamaAmp', player.device].filter(Boolean).join(' · ')
  void sender(
    u.toString(),
    plexHeaders({
      'X-Plex-Token': conn.token,
      'X-Plex-Client-Identifier': `llamaamp-${player.key}`,
      'X-Plex-Device-Name': name,
      'X-Plex-Product': 'LlamaAmp',
    }),
  )
}

/**
 * Where a track got to: a playing track kept going since its last heartbeat (up to
 * its end), so a song that played out isn't reported 15 s short of 90%.
 */
export function positionNow(last: { state: string; position: number; duration: number; at: number }, now = Date.now()) {
  const pos = last.state === 'playing' ? last.position + Math.max(0, now - last.at) : last.position
  return last.duration > 0 ? Math.min(pos, last.duration) : pos
}
