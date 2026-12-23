// Tells the server what this player is doing, for the now-playing feed dashboards read
// (src/server/nowplaying.ts): at once on play, pause, a new track or book, every 15 s while
// playing, and "stopped" when the app goes away. Tiny requests; nothing is stored.
import { engine } from '../audio/engine'
import { bookPosition } from './book'
import { usePlayer } from './player'

const EVERY_MS = 15_000

/** One id per open player (tab or installed app), so two devices show as two listeners. */
const playerId = (() => {
  try {
    const k = 'llamaamp-player-id'
    let id = sessionStorage.getItem(k)
    if (!id) { id = crypto.randomUUID().replace(/-/g, '').slice(0, 20); sessionStorage.setItem(k, id) }
    return id
  } catch {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 20)
  }
})()

/**
 * One id per device (browser or installed app), kept across launches. Plex knows each
 * player by this, so it's one device in Plex rather than a "new device" every launch.
 */
const deviceId = (() => {
  try {
    const k = 'llamaamp-device-id'
    let id = localStorage.getItem(k)
    if (!id) { id = crypto.randomUUID().replace(/-/g, '').slice(0, 20); localStorage.setItem(k, id) }
    return id
  } catch {
    return playerId
  }
})()

const installed = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

let lastSent = 0
let lastSig = ''

function send(state: 'playing' | 'paused' | 'stopped', keepalive = false) {
  const s = usePlayer.getState()
  const cur = s.current
  if (state !== 'stopped' && (!cur || !engine.hasPlayed)) return
  const body =
    state === 'stopped' || !cur
      ? { player: playerId, device: deviceId, state: 'stopped' }
      : s.book
        ? {
            player: playerId, device: deviceId, state, mode: 'book', id: s.book.book.id,
            title: s.book.book.title, subtitle: s.book.book.author,
            position: bookPosition(), duration: s.book.duration, thumb: s.book.book.thumb,
            // The file playing, so Plex logs the listen like its own players do.
            part: { id: cur.id, position: engine.positionMs, duration: cur.duration },
            client: installed() ? 'LlamaAmp app' : 'LlamaAmp web',
          }
        : {
            player: playerId, device: deviceId, state, mode: 'music', id: cur.id,
            title: cur.title, subtitle: cur.artist,
            position: engine.positionMs, duration: cur.duration, thumb: cur.thumb,
            client: installed() ? 'LlamaAmp app' : 'LlamaAmp web',
          }
  lastSent = Date.now()
  void fetch('/api/now-playing/heartbeat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-LlamaAmp': '1' },
    body: JSON.stringify(body),
    keepalive,
  }).catch(() => {})
}

// Changes: play/pause, a different track or book.
usePlayer.subscribe((s) => {
  const sig = s.current ? `${s.playing ? 'p' : 'z'}|${s.book?.book.id ?? ''}|${s.current.id}` : ''
  if (sig === lastSig) return
  const was = lastSig
  lastSig = sig
  if (!s.current) { if (was) send('stopped'); return }
  send(s.playing ? 'playing' : 'paused')
})

// While playing: keep the position fresh (and the session alive).
setInterval(() => {
  const s = usePlayer.getState()
  if (s.playing && Date.now() - lastSent >= EVERY_MS) send('playing')
}, 3000)

// Closing the tab / app: drop off the list right away.
window.addEventListener('pagehide', () => send('stopped', true))
