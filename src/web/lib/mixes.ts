// Quick-launch mixes shared by Home's hero cards and Drive's quick picks.
import type { Playlist, Track } from '@/shared/types'
import { usePlayer } from '../store/player'
import { toast } from '../store/toast'
import { Api } from './api'

export type MixKind = 'daily' | 'sonic' | 'dj'

/** DJ Llama writes "Daily Mix 1: Slow Sunday Neon Pop/Rock" … playlists into Plex. */
const DJ_MIX = /^daily mix\s*(\d+)\s*[:\-–—]?\s*(.*)$/i
export const mixNo = (p: Playlist) => Number(DJ_MIX.exec(p.title)?.[1] ?? 0)
export const mixName = (p: Playlist) => DJ_MIX.exec(p.title)?.[2] || 'From DJ Llama'

/** DJ Llama's daily mixes in order. It sometimes leaves yesterday's copy behind, so keep the newest per number. */
export function djDailyMixes(playlists: Playlist[]): Playlist[] {
  const byNo = new Map<number, Playlist>()
  for (const p of playlists) {
    if (!DJ_MIX.test(p.title) || !p.trackCount) continue
    const cur = byNo.get(mixNo(p))
    if (!cur || (p.updatedAt ?? 0) > (cur.updatedAt ?? 0)) byNo.set(mixNo(p), p)
  }
  return [...byNo.values()].sort((a, b) => mixNo(a) - mixNo(b))
}

/**
 * Start a quick-launch mix. Daily = `playlist` (the card's current one: your last playlist or a DJ Llama
 * daily mix), else the first DJ Llama mix, else LlamaAmp's own daily mix (`own`, if already fetched).
 * Sonic Flow seeds from the loaded track; DJ Llama from a random one. Returns false (after a toast) on failure.
 */
export async function playMix(
  kind: MixKind,
  opts: { playlist?: Playlist; playlists?: Playlist[]; own?: { title: string; tracks: Track[] } | null; seed?: string } = {},
): Promise<boolean> {
  const { playList, book, current } = usePlayer.getState()
  try {
    if (kind === 'daily') {
      const mix = opts.playlist ?? (opts.own ? undefined : djDailyMixes(opts.playlists ?? (await Api.playlists()))[0])
      if (mix) {
        const pl = await Api.playlist(mix.id)
        if (!pl.tracks.length) throw new Error('That playlist is empty')
        playList(pl.tracks, 0, mix.title, { shuffle: false, dj: false, playlistId: mix.id })
        return true
      }
    }
    // Sonic Flow follows whatever music is loaded right now (else the server uses your last play)
    // DJ Llama starts from the random song its card is showing (else the server picks one)
    const seed = kind === 'sonic' ? (!book ? current?.id : undefined) : kind === 'dj' ? opts.seed : undefined
    const m = kind === 'daily' && opts.own?.tracks.length ? opts.own : await Api.mix(kind, seed)
    if (!m.tracks.length) throw new Error('Your library looks empty')
    playList(m.tracks, 0, m.title, { shuffle: false, dj: kind !== 'daily' })
    if ('source' in m && m.source === 'metadata') toast('Sonic Analysis still running — using metadata similarity for now', 'info')
    return true
  } catch (e) {
    toast((e as Error).message, 'error')
    return false
  }
}
