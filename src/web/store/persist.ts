// The single place that decides WHEN to save where you are. Books save their
// resume point (which the server also records as "last played"); music saves a
// player snapshot (queue + position). Either way it only fires after real
// playback, so a restored-but-untouched player never overwrites a good spot.
import { engine } from '../audio/engine'
import { Api } from '../lib/api'
import { saveBookProgress } from './book'
import { usePlayer } from './player'

const EVERY_MS = 15_000
let lastSave = 0
/** The queue the server already has: later saves send only the position until it changes */
let savedQueue: { trackId: string; playlist: unknown; order: unknown } | null = null

function saveNow(keepalive = false) {
  const s = usePlayer.getState()
  if (!s.current || !engine.hasPlayed) return
  lastSave = Date.now()
  if (s.book) {
    void saveBookProgress(undefined, keepalive)
    return
  }
  const queue = { trackId: s.current.id, playlist: s.playlist, order: s.order }
  const whole = savedQueue?.trackId !== queue.trackId || savedQueue.playlist !== queue.playlist || savedQueue.order !== queue.order
  void Api.savePlayerState(
    {
      mode: 'music',
      trackId: s.current.id,
      offset: engine.positionMs,
      ...(whole ? { current: s.current, playlist: s.playlist, order: s.order } : {}),
      orderPos: s.orderPos,
      contextTitle: s.contextTitle,
      playlistId: s.playlistId ?? undefined,
      shuffle: s.shuffle,
      repeat: s.repeat,
      djMode: s.djMode,
      device: navigator.userAgent.slice(0, 60),
    },
    keepalive,
  )
    .then((r) => {
      if (r.needQueue) savedQueue = null
      else if (whole) savedQueue = queue
    })
    .catch(() => {})
}

// While playing: every 15 s
setInterval(() => {
  if (usePlayer.getState().playing && Date.now() - lastSave > EVERY_MS) saveNow()
}, 3000)
// On pause, and when a track/part changes during playback
usePlayer.subscribe((s, p) => {
  if (!s.current) return
  if ((p.playing && !s.playing) || (s.current.id !== p.current?.id && p.current && p.playing)) saveNow()
})
// Leaving / backgrounding the app (keepalive so the request survives the page)
window.addEventListener('pagehide', () => saveNow(true))
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveNow(true))
