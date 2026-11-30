// Smart crossfades from Plex's loudness analysis.
//
// Plex measures every track's level every 100 ms (/library/streams/{id}/levels, in dB; -40 is its silence floor).
// From that curve: where the sound starts (a silent lead-in to skip), where it ends (dead air to skip), and how long
// the closing fade-out runs. planTransition turns the outgoing and incoming songs' points into one crossfade:
// long overlaps over a fade-out, a short one at a hard ending, none between consecutive songs of the same album.

export interface MixPoints {
  /** Seconds of silence before the music starts (0 when there's nothing worth skipping) */
  lead: number
  /** Seconds: where the last sound ends */
  end: number
  /** Seconds: where the closing fade-out begins (equal to `end` for a hard ending) */
  fadeOut: number
}

export interface MixTrack {
  albumId?: string
  index?: number
}

export interface TransitionPlan {
  /** Seconds into the outgoing song where the crossfade starts */
  at: number
  /** Seconds the two songs overlap; 0 = gapless, at the song's real end */
  overlap: number
  /** Seconds into the incoming song to start from */
  startAt: number
}

const STEP_S = 0.1
/** Plex reports silence as -40 dB; anything above this is sound */
const AUDIBLE_DB = -38
/** This far below the song's typical level, the ending is fading out */
const FADE_DROP_DB = 6
/** Running average (samples each side) for the fade-out search, so a single quiet beat doesn't count */
const SMOOTH = 5
/** Shorter lead-ins aren't worth a seek */
const MIN_LEAD_S = 0.3
/** Longer "lead-ins" are usually a very quiet intro (soft percussion under the -40 dB floor), not silence: keep them */
const MAX_LEAD_S = 5
/** A closing fade shorter than this is a hard ending */
const MIN_FADE_S = 1.5
/** Overlap at a hard ending: the next song comes in on the last beat instead of fading the ending away */
const HARD_OVERLAP_S = 1

export function mixPoints(levels: number[], step = STEP_S): MixPoints | null {
  if (levels.length < 50) return null
  const first = levels.findIndex((v) => v > AUDIBLE_DB)
  if (first < 0) return null
  let last = levels.length - 1
  while (levels[last] <= AUDIBLE_DB) last--
  const sounding = levels.slice(first, last + 1).filter((v) => v > AUDIBLE_DB).sort((a, b) => a - b)
  const typical = sounding[Math.floor(sounding.length / 2)]
  const avg = (i: number) => {
    let sum = 0
    let n = 0
    for (let k = Math.max(first, i - SMOOTH); k <= Math.min(last, i + SMOOTH); k++, n++) sum += levels[k]
    return sum / n
  }
  let i = last
  while (i > first && avg(i) < typical - FADE_DROP_DB) i--
  const lead = first * step
  return {
    lead: lead >= MIN_LEAD_S && lead <= MAX_LEAD_S ? round(lead) : 0,
    end: round((last + 1) * step),
    fadeOut: round(Math.min(last + 1, i + 1) * step),
  }
}

const round = (s: number) => Math.round(s * 10) / 10

/** The next song carries straight on from this one on the same album (a live set, a concept album): no fade. */
export function continuesAlbum(cur: MixTrack, next: MixTrack): boolean {
  return !!cur.albumId && cur.albumId === next.albumId && cur.index != null && next.index === cur.index + 1
}

/**
 * How to move from the song playing (`duration` seconds long) to the next, with the crossfade setting as the most
 * the two may overlap. `smart` off (or no analysis yet) keeps the plain fixed-length fade over the last seconds.
 */
export function planTransition(opts: {
  crossfade: number
  duration: number
  smart: boolean
  cur: MixTrack
  next: MixTrack
  curMix?: MixPoints | null
  nextMix?: MixPoints | null
}): TransitionPlan {
  const { crossfade, duration, smart, cur, next, curMix, nextMix } = opts
  const gapless = { at: duration, overlap: 0, startAt: 0 }
  if (crossfade <= 0) return gapless
  if (!smart) return duration > crossfade * 2 ? { at: duration - crossfade, overlap: crossfade, startAt: 0 } : gapless
  if (continuesAlbum(cur, next)) return gapless
  const startAt = nextMix?.lead ?? 0
  // Analysis that doesn't fit the file (a different edit, a stale scan): fixed fade, but still skip the lead-in
  if (!curMix || curMix.end > duration + 1 || curMix.end < duration / 2) {
    return duration > crossfade * 2 ? { at: duration - crossfade, overlap: crossfade, startAt } : { ...gapless, startAt }
  }
  const end = Math.min(curMix.end, duration)
  const tail = end - curMix.fadeOut
  const overlap = Math.min(crossfade, tail >= MIN_FADE_S ? tail : HARD_OVERLAP_S, end / 2)
  return { at: end - overlap, overlap, startAt }
}
