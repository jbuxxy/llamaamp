// Loudness levelling, the way Spotify does it, so LlamaAmp and the car's Spotify play
// at the same level. Plex's analysis gives each track (and album) a gain that brings it
// to -18 LUFS; Spotify's Normal setting plays at -14, so 4 dB more on top. Like Spotify's
// Normal (no limiter), a track is never raised past its peak: a quiet, dynamic recording
// stays a little under (about 6% of the library under -16, measured 2026-12-13).
export const PLEX_REFERENCE_LUFS = -18
export const TARGET_LUFS = -14

/** The linear gain for a Plex gain in dB (to -18 LUFS) and the track's sample peak (linear). */
export function levelGain(plexGainDb: number | undefined, peak?: number): number {
  if (plexGainDb === undefined) return 1
  let lin = 10 ** ((plexGainDb + TARGET_LUFS - PLEX_REFERENCE_LUFS) / 20)
  if (peak && peak > 0) lin = Math.min(lin, 1 / peak) // never clip
  return Math.max(0.05, Math.min(lin, 4))
}
