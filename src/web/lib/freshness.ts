/** What the page is doing, as far as reloading it goes (see autoUpdate) */
export interface PageUse {
  playing: boolean
  buffering: boolean
  /** Hosting a room or a guest in one */
  inRoom: boolean
  /** Play Next picks: they live only in this page, so a reload would lose them */
  playNext: number
  downloading: boolean
  /** The cursor is in a text field */
  typing: boolean
  /** Since the last playback or touch */
  quietMs: number
}

/** Long enough that a short pause isn't cut into: a reloaded page can need a tap before it may play again */
export const QUIET_MS = 5 * 60_000

/** Nothing would be interrupted or lost by reloading now */
export const canReload = (u: PageUse) =>
  !u.playing && !u.buffering && !u.inRoom && !u.playNext && !u.downloading && !u.typing && u.quietMs >= QUIET_MS

/** The server has another build than this page, and reloading for it hasn't been tried (never a reload loop) */
export const isStale = (mine: string, live: string | undefined, tried: string | null) => !!mine && !!live && live !== mine && live !== tried
