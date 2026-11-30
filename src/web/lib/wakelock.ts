// Keep the screen on while LlamaAmp is open (or only while playing).
//
// Primary: the Screen Wake Lock API (iOS Safari 16.4+, home-screen apps on
// iOS 18.4+, Chromium incl. Tesla). The OS drops the lock whenever the page is
// hidden, so it's re-requested each time the page becomes visible again.
// Fallback for older iOS: a tiny muted inline video looping in the background
// (the NoSleep.js technique) — that needs one user tap to start.
import { useEffect } from 'react'
import { isTesla } from './format'
import { usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import { useDownloading } from '../offline/downloads'

type Sentinel = { released: boolean; release: () => Promise<void>; addEventListener: (t: 'release', cb: () => void) => void }
type WakeLockNav = Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Sentinel> } }

let sentinel: Sentinel | null = null
let video: HTMLVideoElement | null = null
let wanted = false

async function acquire() {
  if (!wanted || document.visibilityState !== 'visible') return
  const nav = navigator as WakeLockNav
  if (nav.wakeLock) {
    if (sentinel && !sentinel.released) return
    try {
      sentinel = await nav.wakeLock.request('screen')
      sentinel.addEventListener('release', () => {
        sentinel = null
      })
      return
    } catch {
      // Not allowed right now (e.g. low-power mode) — fall through to the video trick
    }
  }
  // Never a <video> on the car (it flags any as "Video limited to audio only" in Drive); it has the Wake Lock API
  if (isTesla()) return
  if (!video) {
    video = document.createElement('video')
    video.src = '/media/keepawake.mp4'
    video.muted = true
    video.loop = true
    video.playsInline = true
    video.setAttribute('playsinline', '')
    video.setAttribute('aria-hidden', 'true')
    Object.assign(video.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', left: '0', top: '0' })
    document.body.appendChild(video)
  }
  await video.play().catch(() => {}) // blocked until a user gesture; retried on the next tap
}

function release() {
  void sentinel?.release().catch(() => {})
  sentinel = null
  video?.pause()
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void acquire()
})
// Older iOS needs a gesture before the fallback video may play
for (const ev of ['pointerdown', 'keydown'] as const) document.addEventListener(ev, () => void acquire(), { passive: true })

export function useKeepAwake() {
  const mode = useSettings((s) => s.keepAwake)
  const playing = usePlayer((s) => s.playing)
  // A download only runs while the page does: the screen stays on until it's done
  const downloading = useDownloading((s) => s.on)
  useEffect(() => {
    wanted = mode === 'always' || (mode === 'playing' && playing) || downloading
    if (wanted) void acquire()
    else release()
  }, [mode, playing, downloading])
}
