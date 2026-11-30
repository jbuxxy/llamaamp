// Tesla, Cover Art mode: the car's media card only picks up new artwork from a playing media element, so one silent
// element loops beside the music, which stays on Web Audio. Pausing it briefly over each song change is what makes the
// card look again. Any playing element stops Light Sync, so Light Sync mode never creates it. Tried in the car: reloading
// it also updates the card but the sound drops out twice; rewinding it or doing nothing leaves the card alone.

import { diag } from '../lib/driving'

const SILENCE = '/media/silence.mp3'
const NUDGE_MS = 300
const NUDGE_ECHO_MS = 2000 // timers in a hidden page can run a second late
let nudgedUntil = 0
let anchor: HTMLAudioElement | null = null
let wanted = false

let logged = 0
function play() {
  anchor?.play().then(
    () => { if (logged++ < 3) diag('card', { ok: true }) },
    (e: Error) => { if (logged++ < 10) diag('card', { ok: false, error: e?.name }) },
  )
}

/** Should the silent element be playing right now? */
export function setCarCard(on: boolean) {
  if (on === wanted) return
  wanted = on
  if (!on) {
    anchor?.pause()
    return
  }
  if (!anchor) {
    anchor = new Audio(SILENCE)
    anchor.loop = true
  }
  play()
}

/** A new song: call just before setting its metadata. */
export function carCardNewTrack() {
  if (!wanted) return // the next play is the nudge
  anchor?.pause()
  nudgedUntil = performance.now() + NUDGE_MS + NUDGE_ECHO_MS
  setTimeout(() => wanted && play(), NUDGE_MS)
}

/** The car may answer our brief pause with a pause command of its own: that one isn't the driver asking. */
export const carCardNudging = () => performance.now() < nudgedUntil

/** Is the silent element playing? For the car log. */
export const carCardPlaying = () => !!anchor && !anchor.paused
