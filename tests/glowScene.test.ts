import { describe, expect, test } from 'bun:test'
import { BLOBS, blobCenter, blobField, clockRate, glowSize, PEAK_ALPHA, paintAurora, paintLava, SURFACE } from '../src/web/audio/glowScene'
import { PulseDelay } from '../src/web/audio/pulseDelay'

const W = 96
const H = 54
const A = [255, 0, 0] as const
const B = [0, 0, 255] as const
const paint = (fn: typeof paintLava, clock: number, pulse: number) => {
  const px = new Uint8ClampedArray(W * H * 4)
  fn(px, W, H, clock, pulse, A, B)
  return px
}
const alphaAt = (px: Uint8ClampedArray, u: number, v: number) => px[(Math.floor(v * H) * W + Math.floor(u * W)) * 4 + 3]
const covered = (px: Uint8ClampedArray) => {
  let n = 0
  for (let i = 3; i < px.length; i += 4) if (px[i] > 80) n++
  return n
}

describe('lava lamp', () => {
  test('bright inside a blob, faint far from every blob', () => {
    const [x, y] = blobCenter(1, 0)
    expect(x > 0 && x < 1 && y > 0 && y < 1).toBe(true)
    const px = paint(paintLava, 0, 0)
    expect(alphaAt(px, x, y)).toBeGreaterThan(120)
    let lowest = 255
    for (let i = 3; i < px.length; i += 4) lowest = Math.min(lowest, px[i])
    expect(lowest).toBeLessThan(30)
  })
  test('two nearby blobs join into one body, where neither alone reaches the surface', () => {
    const reach2 = 0.3 ** 2
    const midpoint = 0.19 ** 2 // halfway between two blobs 0.38 apart
    expect(blobField(midpoint, reach2)).toBeLessThan(SURFACE)
    expect(blobField(midpoint, reach2) * 2).toBeGreaterThan(SURFACE * 0.6)
    expect(blobField(0.4 ** 2, reach2)).toBe(0)
    // And in a real frame, at least one moment shows a lit gap between two separate centers
    let joined = 0
    for (let clock = 0; clock < 400; clock += 0.25) {
      const [ax, ay] = blobCenter(1, clock)
      const [bx, by] = blobCenter(3, clock)
      const mid = [(ax + bx) / 2, (ay + by) / 2]
      if (mid[0] < 0 || mid[0] >= 1 || mid[1] < 0 || mid[1] >= 1) continue
      const d2 = ((ax - bx) * (W / H)) ** 2 / 4 + (ay - by) ** 2 / 4
      const alone = Math.max(blobField(d2, (BLOBS[1].r * 1.6) ** 2), blobField(d2, (BLOBS[3].r * 1.6) ** 2))
      const others = BLOBS.every((b, i) => {
        if (i === 1 || i === 3) return true
        const [x, y] = blobCenter(i, clock)
        return blobField(((x - mid[0]) * (W / H)) ** 2 + (y - mid[1]) ** 2, (b.r * 1.6) ** 2) === 0
      })
      if (others && alone > 0.15 && alone < SURFACE - 0.12 && alphaAt(paint(paintLava, clock, 0), mid[0], mid[1]) > 60) joined++
    }
    expect(joined).toBeGreaterThan(0)
  })
  test('a kick makes the blobs bigger', () => {
    expect(covered(paint(paintLava, 5, 1))).toBeGreaterThan(covered(paint(paintLava, 5, 0)))
  })
  test('never passes the brightness cap', () => {
    for (const fn of [paintLava, paintAurora]) {
      const px = paint(fn, 7, 1)
      for (let i = 3; i < px.length; i += 4) expect(px[i]).toBeLessThanOrEqual(Math.ceil(PEAK_ALPHA * 255))
    }
  })
})

describe('aurora', () => {
  const rowLight = (px: Uint8ClampedArray, v: number) => {
    let sum = 0
    for (let x = 0; x < W; x++) sum += px[(Math.floor(v * H) * W + x) * 4 + 3]
    return sum
  }
  test('fades toward the bottom', () => {
    const px = paint(paintAurora, 2, 0.5)
    expect(rowLight(px, 0.05)).toBeGreaterThan(rowLight(px, 0.4))
    expect(rowLight(px, 0.95)).toBe(0)
  })
  test('a kick makes the curtains hang lower', () => {
    expect(rowLight(paint(paintAurora, 2, 1), 0.5)).toBeGreaterThan(rowLight(paint(paintAurora, 2, 0), 0.5))
  })
})

test('the animation moves faster on a kick', () => {
  expect(clockRate(1)).toBeGreaterThan(clockRate(0) * 3)
})

test('the canvas stays small and follows the screen shape', () => {
  expect(glowSize(1180, 770)).toEqual([96, 63])
  expect(glowSize(390, 844)).toEqual([44, 96])
  expect(glowSize(3000, 400)).toEqual([96, 40])
})

describe('beat offset', () => {
  test('returns the pulse from the delayed moment', () => {
    const d = new PulseDelay()
    d.push(0, 0.1, false)
    d.push(100, 0.9, false)
    d.push(200, 0.3, false)
    expect(d.at(50).bass).toBeCloseTo(0.1)
    expect(d.at(150).bass).toBeCloseTo(0.9)
    expect(d.at(250).bass).toBeCloseTo(0.3)
  })
  test('keeps a beat that lands between two reads, and reports it once', () => {
    const d = new PulseDelay()
    d.push(0, 0, false)
    d.push(10, 1, true)
    d.push(20, 0.5, false)
    expect(d.at(5).beat).toBe(false)
    expect(d.at(30).beat).toBe(true)
    expect(d.at(40).beat).toBe(false)
  })
  test('survives the buffer wrapping', () => {
    const d = new PulseDelay()
    for (let i = 0; i < 2000; i++) d.push(i, i / 2000, false)
    expect(d.at(1990).bass).toBeCloseTo(1990 / 2000, 2)
  })
})
