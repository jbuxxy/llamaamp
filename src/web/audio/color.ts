// Ambient colours from the album art, chosen to match the colour the Tesla picks for its lights from the same cover. The
// car's method isn't published: these weights were fitted to covers compared in the car (11 of 11, one of them unseen).
// Every hue competes; more saturated and brighter pixels count for more, and the cover's edge counts 4x, so a teal border
// or a strip of sky beats a bigger area of dull tan, while a few gold coins still beat a pale wall. Colours aren't forced
// to be vivid, because the car keeps pale ones pale. Art is served same-origin by /api/art, so the canvas isn't tainted.
type RGB = [number, number, number]
type Colors = { primary: RGB; secondary: RGB }
const cache = new Map<string, Colors>()

const GRID = 24
const RING = 2 // cells in from the edge
const EDGE_WEIGHT = 4
const MIN_SATURATION = 0.08 // below this a pixel is grey
const MIN_VALUE = 0.27 // below this a pixel is too dark to count. Navy counts (ABBA's border is 0.30), near-black doesn't
const MIN_COLORED = 0.015 // less than this share of pixels with any colour: the art counts as black and white
const HUE_BUCKETS = 12
const BRIGHTNESS = 200
// Black and white art stays dim: brightening grey is what turned near-black covers white
const NEUTRAL: RGB = [96, 96, 104]

type Bucket = { score: number; tint: number; sum: RGB }

/** 0..1 around the color wheel */
export function hue([r, g, b]: RGB) {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  const h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d
  return ((h + 6) % 6) / 6
}

/** Brighten without changing the colour. */
function lift(c: RGB): RGB {
  const k = Math.max(1, BRIGHTNESS / Math.max(...c))
  return c.map((v) => Math.min(255, Math.round(v * k))) as RGB
}

const color = (b: Bucket) => lift(b.sum.map((v) => v / b.tint) as RGB)

/** RGBA pixels of a square grid to colours. Exported for tests. */
export function pickColors(px: ArrayLike<number>): Colors {
  const total = px.length / 4
  const size = Math.round(Math.sqrt(total))
  const buckets = new Map<number, Bucket>()
  let colored = 0
  for (let i = 0; i < total; i++) {
    const c: RGB = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]]
    const max = Math.max(...c)
    const value = max / 255
    const saturation = max === 0 ? 0 : (max - Math.min(...c)) / max
    if (saturation < MIN_SATURATION || value < MIN_VALUE) continue
    colored++
    const x = i % size
    const y = Math.floor(i / size)
    const edge = Math.min(x, y, size - 1 - x, size - 1 - y) < RING
    const score = saturation * saturation * value * (edge ? EDGE_WEIGHT : 1)
    // Within a hue, the richer pixels set the shade: gold coins, not the skin around them
    const tint = score * saturation * saturation
    const key = Math.floor(hue(c) * HUE_BUCKETS) % HUE_BUCKETS
    const b = buckets.get(key) ?? { score: 0, tint: 0, sum: [0, 0, 0] }
    b.score += score
    b.tint += tint
    b.sum = [b.sum[0] + c[0] * tint, b.sum[1] + c[1] * tint, b.sum[2] + c[2] * tint]
    buckets.set(key, b)
  }
  if (colored / total < MIN_COLORED) return { primary: NEUTRAL, secondary: NEUTRAL }
  const ranked = [...buckets.entries()].sort((a, b) => b[1].score - a[1].score)
  const [topKey, top] = ranked[0]
  // A second colour only if it's a clearly different hue with real presence on the cover
  const other = ranked.slice(1).find(([key, b]) => {
    const apart = Math.abs(key - topKey)
    return Math.min(apart, HUE_BUCKETS - apart) >= 2 && b.score >= top.score * 0.15
  })
  const primary = color(top)
  return { primary, secondary: other ? color(other[1]) : primary }
}

export async function extractColors(url: string): Promise<Colors | null> {
  const hit = cache.get(url)
  if (hit) return hit
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  try {
    await img.decode()
  } catch {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = GRID
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, GRID, GRID)
  const out = pickColors(ctx.getImageData(0, 0, GRID, GRID).data)
  cache.set(url, out)
  return out
}
