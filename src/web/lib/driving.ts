// Is the car being driven? (Tesla only; watching starts as soon as the app loads.)
//
// GPS speed: the Tesla browser supports Geolocation (one permission prompt). coords.speed when given, else from
// successive fixes. Driving starts above a crawl and ends after a few minutes stopped, so a red light doesn't
// flip the screen back and forth.
//
// No <video> elements on the car, ever: the car shows "Video limited to audio only" for any of them out of Park.
import { useSyncExternalStore } from 'react'
import { isTesla } from './format'

const MOVING_MPS = 2.7 // ≈ 6 mph
const STOPPED_FOR_MS = 3 * 60_000

let driving = false
/** You left Drive while driving: browsing with the compact bar until the car stops (or you open Drive again) */
let dismissed = false
let lastMoving = 0
const listeners = new Set<() => void>()

function update() {
  const next = Date.now() - lastMoving < STOPPED_FOR_MS
  if (next !== driving) {
    driving = next
    if (!driving) dismissed = false
    diag('driving', { driving })
    notify()
  }
}

export const isDriving = () => driving
const notify = () => {
  for (const l of listeners) l()
}
const subscribeDriving = (cb: () => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}
export function useDriving(): boolean {
  return useSyncExternalStore(subscribeDriving, () => driving)
}
/** Should the car be showing Drive right now? (driving, and you haven't stepped out of it) */
export function useDriveMode(): boolean {
  return useSyncExternalStore(subscribeDriving, () => driving && !dismissed)
}
/** Leave Drive while driving: the browsing screens with just the compact player bar, until the car stops. */
export function dismissDrive() {
  if (!driving || dismissed) return
  dismissed = true
  notify()
}
/** Back into Drive (tapping the player bar while driving). */
export function resumeDrive() {
  if (!dismissed) return
  dismissed = false
  notify()
}

// ---------- GPS speed ----------
let last: GeolocationPosition | null = null
function metres(a: GeolocationCoordinates, b: GeolocationCoordinates) {
  const R = 6371e3
  const r = Math.PI / 180
  const dLat = (b.latitude - a.latitude) * r
  const dLon = (b.longitude - a.longitude) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}
function startGps() {
  if (!('geolocation' in navigator)) return
  let reported = false
  navigator.geolocation.watchPosition(
    (pos) => {
      let v = pos.coords.speed
      if ((v === null || Number.isNaN(v)) && last) {
        const dt = (pos.timestamp - last.timestamp) / 1000
        if (dt > 0.5) v = metres(last.coords, pos.coords) / dt
      }
      last = pos
      if (!reported) {
        reported = true
        diag('gps', { ok: true, speed: v })
      }
      if (v !== null && !Number.isNaN(v) && v > MOVING_MPS) lastMoving = Date.now()
      update()
    },
    (e) => diag('gps', { ok: false, code: e.code, msg: e.message }),
    { enableHighAccuracy: false, maximumAge: 5000, timeout: 30000 },
  )
}

// ---------- car diagnostics (server log), so car-only behaviour can be checked remotely ----------
const diagCounts = new Map<string, number>()
export function diag(event: string, data: Record<string, unknown>) {
  const sent = diagCounts.get(event) ?? 0
  if (!isTesla() || sent >= 120) return // each kind has its own limit, so a chatty one can't silence the rest
  diagCounts.set(event, sent + 1)
  void fetch('/api/diag', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-LlamaAmp': '1' },
    body: JSON.stringify({ event, ...data }),
    keepalive: true,
  }).catch(() => {})
}

let started = false
/** Start watching (Tesla only). Called once at startup. */
export function watchDriving() {
  if (started || !isTesla()) return
  started = true
  diag('hello', { ua: navigator.userAgent, w: innerWidth, h: innerHeight, sw: screen.width, sh: screen.height, dpr: devicePixelRatio, touch: navigator.maxTouchPoints })
  startGps()
  setInterval(update, 10_000) // let "stopped for a while" expire
}
