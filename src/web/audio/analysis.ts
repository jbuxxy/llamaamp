// Real-time analysis off the master AnalyserNode: a bass "pulse" for the ambient glows, a beat detector, and
// spectrum bars for the visualizers.
//
// The pulse is RELATIVE: how far the <120 Hz energy jumps above its own recent level, scaled by how big the
// recent jumps have been. Absolute bass level doesn't work: on loud masters it sits pinned near the top of the
// meter, so a glow driven by it just stays on full (no bounce), and a "1.28× the average" beat test never fires.
import { engine } from './engine'

export interface Frame {
  /** 0..1 kick pulse: jumps on each bass hit and decays (relative to the song's own level, so it moves on any track) */
  bass: number
  beat: boolean
  bars: Float32Array
}

const BARS = 48
let freq: Uint8Array<ArrayBuffer> | null = null
const bars = new Float32Array(BARS)
const binLo = new Uint16Array(BARS)
const binHi = new Uint16Array(BARS)
let binsFor = 0
let avgBass = 0
let lastBeat = 0
let smoothBass = 0
let liftPeak = 0.08

let lastAt = -1
let last: Frame = { bass: 0, beat: false, bars }

/** Memoised per animation frame — several visualizers may call it each frame. */
export function analyse(): Frame {
  const t = performance.now()
  if (t - lastAt < 8) return last
  lastAt = t
  last = compute()
  return last
}

function compute(): Frame {
  const a = engine.analyser
  if (!a || !engine.playing) {
    smoothBass *= 0.9
    for (let i = 0; i < BARS; i++) bars[i] *= 0.85
    return { bass: smoothBass, beat: false, bars }
  }
  if (!freq || freq.length !== a.frequencyBinCount) freq = new Uint8Array(a.frequencyBinCount)
  a.getByteFrequencyData(freq)
  const hz = a.context.sampleRate / a.fftSize
  const bassBins = Math.max(2, Math.floor(120 / hz))
  let sum = 0
  for (let i = 1; i <= bassBins; i++) sum += freq[i]
  const bass = sum / bassBins / 255
  // How far this frame's bass is above its recent level (~1/3 s average), relative to recent hits (slow decay)
  const lift = Math.max(0, bass - avgBass)
  liftPeak = Math.max(lift, liftPeak * 0.996, 0.02)
  const kick = Math.min(1, lift / liftPeak)
  avgBass = avgBass * 0.9 + bass * 0.1
  // Beat: a strong kick, at most ~4 per second
  const now = performance.now()
  const beat = bass > 0.05 && kick > 0.7 && now - lastBeat > 250
  if (beat) lastBeat = now
  // Jump up instantly, fall over ~250 ms
  smoothBass = Math.max(kick, smoothBass * 0.86)
  // Log-spaced bars from 30 Hz to 16 kHz (bin ranges only change with the sample rate / FFT size)
  if (binsFor !== hz) {
    binsFor = hz
    for (let i = 0; i < BARS; i++) {
      binLo[i] = Math.max(1, Math.floor((30 * (16000 / 30) ** (i / BARS)) / hz))
      binHi[i] = Math.min(freq.length, Math.max(binLo[i] + 1, Math.floor((30 * (16000 / 30) ** ((i + 1) / BARS)) / hz)))
    }
  }
  for (let i = 0; i < BARS; i++) {
    let m = 0
    for (let b = binLo[i]; b < binHi[i]; b++) m = Math.max(m, freq[b])
    // Contrast curve: quiet bands sit low, peaks shoot up; bars jump instantly and fall quickly
    const raw = m / 255
    const v = Math.min(1, Math.max(0, (raw - 0.1) / 0.82) ** 1.35 * 1.08)
    bars[i] = v > bars[i] ? v : bars[i] * 0.74 + v * 0.26
  }
  return { bass: smoothBass, beat, bars }
}
