// The Lava Lamp and Aurora ambient styles: a tiny picture, painted per pixel and stretched over the screen by CSS.
// The same painter runs in glowWorker.ts or, where a worker can't own a canvas, on the page.

export type GlowStyle = 'lava' | 'aurora'
type RGB = readonly [number, number, number]

/** Longest side, in pixels. The stretch softens the edges, and this few pixels costs very little to paint. */
const LONG_SIDE = 96
const MIN_SIDE = 40
/** Brightest a pixel gets, so text on top stays readable */
export const PEAK_ALPHA = 0.62
const FRAME_MS = 33

const smooth = (lo: number, hi: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

export function glowSize(width: number, height: number): [number, number] {
  const short = Math.max(MIN_SIDE, Math.round((LONG_SIDE * Math.min(width, height)) / Math.max(width, height, 1)))
  return width >= height ? [LONG_SIDE, short] : [short, LONG_SIDE]
}

// x, y: center of each blob's path. ax, ay: how far it travels. sx, sy: speed. r: radius. mix: 0 = first color, 1 = second.
export const BLOBS = [
  { x: 0.2, y: 0.55, ax: 0.14, ay: 0.55, sx: 0.31, sy: 0.43, px: 0.0, py: 0.0, r: 0.2, mix: 0 },
  { x: 0.42, y: 0.5, ax: 0.18, ay: 0.62, sx: 0.23, sy: 0.33, px: 1.7, py: 2.4, r: 0.25, mix: 1 },
  { x: 0.62, y: 0.5, ax: 0.16, ay: 0.58, sx: 0.37, sy: 0.27, px: 3.1, py: 4.2, r: 0.17, mix: 0 },
  { x: 0.82, y: 0.48, ax: 0.13, ay: 0.6, sx: 0.29, sy: 0.39, px: 4.4, py: 1.1, r: 0.22, mix: 1 },
  { x: 0.5, y: 0.5, ax: 0.32, ay: 0.5, sx: 0.19, sy: 0.51, px: 5.3, py: 3.3, r: 0.15, mix: 0.5 },
] as const

export function blobCenter(i: number, clock: number): [number, number] {
  const b = BLOBS[i]
  return [b.x + b.ax * Math.sin(clock * b.sx + b.px), b.y + b.ay * Math.sin(clock * b.sy + b.py)]
}

/** One blob's pull at squared distance d2. It reaches zero at a set distance, so far-apart blobs stay separate. */
export const blobField = (d2: number, reach2: number) => (d2 >= reach2 ? 0 : (1 - d2 / reach2) ** 2)
/** The field level at the blobs' surface */
export const SURFACE = 0.5
const REACH = 1.6

/** Blobs that merge where they meet: each adds to a shared field, and the surface is where the field passes a level. */
export function paintLava(px: Uint8ClampedArray, w: number, h: number, clock: number, pulse: number, a: RGB, b: RGB) {
  const aspect = w / h
  const grow = 1 + pulse * 0.28
  const centers = BLOBS.map((_, i) => blobCenter(i, clock))
  const reach = BLOBS.map((blob) => (blob.r * grow * REACH) ** 2)
  let o = 0
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w
      let field = 0
      let mix = 0
      for (let i = 0; i < BLOBS.length; i++) {
        const dx = (u - centers[i][0]) * Math.max(aspect, 1)
        const dy = (v - centers[i][1]) / Math.min(aspect, 1)
        const f = blobField(dx * dx + dy * dy, reach[i])
        field += f
        mix += f * BLOBS[i].mix
      }
      const k = field > 0 ? mix / field : 0
      // A bright body with a faint bloom around it
      const alpha = PEAK_ALPHA * (smooth(SURFACE - 0.12, SURFACE + 0.12, field) * 0.82 + smooth(0.01, SURFACE, field) * 0.18)
      px[o++] = a[0] + (b[0] - a[0]) * k
      px[o++] = a[1] + (b[1] - a[1]) * k
      px[o++] = a[2] + (b[2] - a[2]) * k
      px[o++] = alpha * 255
    }
  }
}

/** Curtains of light hanging from the top edge. The pulse makes them hang lower. */
export function paintAurora(px: Uint8ClampedArray, w: number, h: number, clock: number, pulse: number, a: RGB, b: RGB) {
  let o = 0
  const reach = new Float32Array(w)
  for (let x = 0; x < w; x++) reach[x] = 0.36 + 0.16 * Math.sin(((x + 0.5) / w) * 5 + clock * 0.23) + pulse * 0.34
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h
    // The curtains ripple as they hang
    const sway = Math.sin(v * 5 + clock * 0.47) * 0.05
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w + sway
      const warp = Math.sin(u * 3.1 - clock * 0.31) * 1.4
      const ray1 = (0.5 + 0.5 * Math.sin(u * 9.5 + clock * 0.53 + warp)) ** 2
      const ray2 = (0.5 + 0.5 * Math.sin(u * 14 - clock * 0.41 + warp * 1.6 + 2)) ** 2
      const fade = Math.max(0, 1 - v / reach[x]) ** 1.4
      const sum = ray1 + ray2 + 0.0001
      const k = ray2 / sum
      px[o++] = a[0] + (b[0] - a[0]) * k
      px[o++] = a[1] + (b[1] - a[1]) * k
      px[o++] = a[2] + (b[2] - a[2]) * k
      px[o++] = PEAK_ALPHA * Math.min(1, sum * 1.1) * fade * 255
    }
  }
}

/** How far the animation moves per second: it surges on each kick, so the motion follows the song. */
export const clockRate = (pulse: number) => 0.45 + pulse * 3.2

export interface GlowUpdate {
  style?: GlowStyle
  colors?: [RGB, RGB]
  /** 0..1, jumps on each kick */
  pulse?: number
  running?: boolean
  /** Screen size in CSS pixels */
  size?: [number, number]
}

type Canvas = HTMLCanvasElement | OffscreenCanvas

/** Paints a canvas, on whichever thread created this. onFps reports the real frame rate about once a minute. */
export function glowRunner(canvas: Canvas, onFps: (fps: number) => void) {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  let image: ImageData | null = null
  let style: GlowStyle = 'lava'
  let colors: [RGB, RGB] = [
    [34, 197, 94],
    [74, 222, 128],
  ]
  let pulse = 0
  let clock = 0
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastAt = 0
  let frames = 0
  let fpsAt = 0

  const draw = () => {
    if (!ctx || !image) return
    const paint = style === 'lava' ? paintLava : paintAurora
    paint(image.data, image.width, image.height, clock, pulse, colors[0], colors[1])
    ctx.putImageData(image, 0, 0)
  }
  const frame = () => {
    timer = setTimeout(frame, FRAME_MS)
    const now = performance.now()
    clock += (Math.min(now - lastAt, 200) / 1000) * clockRate(pulse)
    lastAt = now
    draw()
    frames++
    if (now - fpsAt >= 60_000) {
      onFps(Math.round((frames * 1000) / (now - fpsAt)))
      frames = 0
      fpsAt = now
    }
  }

  return {
    update(u: GlowUpdate) {
      if (u.pulse !== undefined) pulse = u.pulse
      if (u.style) style = u.style
      if (u.colors) colors = u.colors
      if (u.size) {
        const [w, h] = glowSize(u.size[0], u.size[1])
        canvas.width = w
        canvas.height = h
        image = ctx?.createImageData(w, h) ?? null
      }
      if (u.running !== undefined && u.running !== running) {
        running = u.running
        clearTimeout(timer)
        if (running) {
          lastAt = fpsAt = performance.now()
          frames = 0
          frame()
        }
      }
      // Stopped (paused, or reduced motion): still show the new color or style, once
      if (!running && (u.style || u.colors || u.size)) draw()
    },
    stop() {
      clearTimeout(timer)
      running = false
    },
  }
}
