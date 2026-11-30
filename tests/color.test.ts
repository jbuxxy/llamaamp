import { describe, expect, test } from 'bun:test'
import { pickColors } from '../src/web/audio/color'

type RGB = [number, number, number]
const SIZE = 24
const NEUTRAL = [96, 96, 104]
/** A cover: the edge ring (2 cells) in one color, the middle in another. */
const cover = (edge: RGB, middle: RGB) => {
  const px: number[] = []
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) px.push(...(Math.min(x, y, SIZE - 1 - x, SIZE - 1 - y) < 2 ? edge : middle), 255)
  return px
}
const solid = (c: RGB) => cover(c, c)

describe('ambient colors from album art', () => {
  test('near-black art stays dim instead of turning white', () => {
    expect(pickColors(solid([45, 45, 50])).primary).toEqual(NEUTRAL as never)
  })
  test('gray art stays dim', () => {
    expect(pickColors(solid([150, 150, 150])).primary).toEqual(NEUTRAL as never)
  })
  test('the edge color leads, even when the middle has more', () => {
    const { primary, secondary } = pickColors(cover([70, 130, 170], [150, 130, 90]))
    expect(primary[2]).toBeGreaterThan(primary[0])
    expect(secondary[0]).toBeGreaterThan(secondary[2])
  })
  test('with a colorless edge, the color in the middle leads', () => {
    const { primary } = pickColors(cover([20, 20, 20], [30, 60, 200]))
    expect(primary[2]).toBeGreaterThan(primary[0])
  })
  test('a dark navy border beats the red in the middle', () => {
    expect(pickColors(cover([5, 30, 77], [135, 49, 35])).primary).toEqual([13, 78, 200] as never)
  })
  test('pale colors stay pale', () => {
    const { primary } = pickColors(solid([129, 168, 182]))
    expect(primary).toEqual([142, 185, 200] as never)
  })
  test('one color has no separate second color', () => {
    const one = pickColors(solid([30, 60, 200]))
    expect(one.secondary).toEqual(one.primary)
  })
})
