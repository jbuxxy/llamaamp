// Where a track streams from. Codecs browsers can't decode go through Plex's transcoder (MP3).
const UNDECODABLE = new Set(['alac', 'wma', 'wmav2', 'wmapro', 'ape', 'dsd', 'dsf', 'dff', 'wavpack', 'tta', 'mpc'])

export function streamUrl(t: { id: string; codec?: string }, forceTranscode = false): string {
  const tx = forceTranscode || UNDECODABLE.has((t.codec ?? '').toLowerCase())
  return `/api/stream/${t.id}${tx ? '?transcode=1' : ''}`
}
