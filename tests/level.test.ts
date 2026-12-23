import { describe, expect, test } from 'bun:test'
import { levelGain } from '../src/shared/level'

const db = (lin: number) => 20 * Math.log10(lin)

describe('loudness levelling at Spotify\'s level', () => {
  test('4 dB over Plex\'s gain, so a track lands at -14 LUFS, not -18', () => {
    expect(db(levelGain(-8.73, 0.5))).toBeCloseTo(-4.73, 2) // a -9.27 master: -9.27 - 4.73 = -14
    expect(db(levelGain(-4))).toBeCloseTo(0, 5)
  })
  test('never raised past its peak (no limiter, like Spotify\'s Normal)', () => {
    expect(levelGain(2, 0.9)).toBeCloseTo(1 / 0.9, 5) // +6 dB wanted, only +0.9 fits
    expect(db(levelGain(-3.17, 0.870178))).toBeCloseTo(0.83, 1) // wants +0.83, fits under 1/0.87
  })
  test('no analysis: unchanged; and clamped to 0.05-4', () => {
    expect(levelGain(undefined, 0.5)).toBe(1)
    expect(levelGain(30)).toBe(4)
    expect(levelGain(-60)).toBe(0.05)
  })
})
