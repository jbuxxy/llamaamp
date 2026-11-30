import { describe, expect, test } from 'bun:test'
import { continuesAlbum, mixPoints, planTransition } from '../src/shared/mix'

const fill = (n: number, v: number) => Array<number>(n).fill(v)
/** n samples sliding linearly from a to b */
const ramp = (n: number, a: number, b: number) => Array.from({ length: n }, (_, k) => a + ((b - a) * k) / (n - 1))

describe('mixPoints', () => {
  test('finds the silent lead-in, the closing fade and the dead air after it', () => {
    // 0.8 s silence, 60 s of music at -14, a 6 s fade to the floor, 3 s of silence
    const levels = [...fill(8, -40), ...fill(600, -14), ...ramp(60, -14, -39), ...fill(30, -40)]
    const m = mixPoints(levels)!
    expect(m.lead).toBe(0.8)
    expect(m.end).toBe(66.5)
    // the fade counts from 6 dB under the typical level
    expect(m.end - m.fadeOut).toBeGreaterThan(3)
    expect(m.end - m.fadeOut).toBeLessThan(6)
  })

  test('a hard ending has no fade', () => {
    const m = mixPoints([...fill(600, -10), ...fill(5, -40)])!
    expect(m.lead).toBe(0)
    expect(m.end).toBe(60)
    expect(m.end - m.fadeOut).toBeLessThan(1)
  })

  test('one quiet beat right before the end is not a fade-out', () => {
    const m = mixPoints([...fill(600, -10), -25, ...fill(20, -10)])!
    expect(m.end - m.fadeOut).toBeLessThan(1)
  })

  test('tiny or very long lead-ins are left alone', () => {
    expect(mixPoints([...fill(2, -40), ...fill(600, -10)])!.lead).toBe(0)
    expect(mixPoints([...fill(200, -40), ...fill(600, -10)])!.lead).toBe(0)
  })

  test('no usable curve', () => {
    expect(mixPoints([])).toBeNull()
    expect(mixPoints(fill(600, -40))).toBeNull()
  })
})

describe('planTransition', () => {
  const a = { albumId: 'x', index: 3 }
  const b = { albumId: 'y', index: 1 }
  const fadeOut = { lead: 0, end: 200, fadeOut: 195 }

  test('overlaps over the closing fade, capped by the crossfade setting', () => {
    expect(planTransition({ crossfade: 6, duration: 203, smart: true, cur: a, next: b, curMix: fadeOut })).toEqual({ at: 195, overlap: 5, startAt: 0 })
    expect(planTransition({ crossfade: 3, duration: 203, smart: true, cur: a, next: b, curMix: fadeOut })).toEqual({ at: 197, overlap: 3, startAt: 0 })
  })

  test('a hard ending gets a short overlap on its last beat', () => {
    const hard = { lead: 0, end: 180, fadeOut: 179.8 }
    expect(planTransition({ crossfade: 8, duration: 180.4, smart: true, cur: a, next: b, curMix: hard })).toEqual({ at: 179, overlap: 1, startAt: 0 })
  })

  test("skips the next song's silent lead-in", () => {
    const p = planTransition({ crossfade: 6, duration: 203, smart: true, cur: a, next: b, curMix: fadeOut, nextMix: { lead: 0.8, end: 100, fadeOut: 95 } })
    expect(p.startAt).toBe(0.8)
  })

  test('the next song on the same album plays gapless', () => {
    expect(continuesAlbum(a, { albumId: 'x', index: 4 })).toBe(true)
    expect(continuesAlbum(a, { albumId: 'x', index: 7 })).toBe(false)
    expect(planTransition({ crossfade: 6, duration: 203, smart: true, cur: a, next: { albumId: 'x', index: 4 }, curMix: fadeOut })).toEqual({ at: 203, overlap: 0, startAt: 0 })
  })

  test('without analysis, or with smart off, the plain fixed fade', () => {
    expect(planTransition({ crossfade: 6, duration: 200, smart: true, cur: a, next: b })).toEqual({ at: 194, overlap: 6, startAt: 0 })
    expect(planTransition({ crossfade: 6, duration: 200, smart: false, cur: a, next: { albumId: 'x', index: 4 }, curMix: fadeOut })).toEqual({ at: 194, overlap: 6, startAt: 0 })
  })

  test('analysis that does not match the file falls back to the fixed fade', () => {
    expect(planTransition({ crossfade: 6, duration: 120, smart: true, cur: a, next: b, curMix: fadeOut }).overlap).toBe(6)
  })

  test('crossfade off stays gapless', () => {
    expect(planTransition({ crossfade: 0, duration: 200, smart: true, cur: a, next: b, curMix: fadeOut })).toEqual({ at: 200, overlap: 0, startAt: 0 })
  })
})
