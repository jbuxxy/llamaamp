// Canvas player for the llama clips in the Tesla, which pauses every <video> element once it's out of Park but leaves
// a canvas alone (same idea as FSP). WebCodecs (the car's hardware H.264 decoder) → WebGL canvas, full resolution at
// 24 fps. Asset: `<base>-alpha.h264`, raw Annex-B H.264 (Main, keyframe every 48) whose frames are the colour picture
// stacked on its alpha matte, plus `<base>-alpha.json` (each frame's byte size, keyframes). A tiny shader recombines
// the halves into a transparent frame.
import { diag } from '../lib/driving'

export interface ClipIndex {
  codec: string
  fps: number
  width: number
  /** full stacked height (picture + matte) */
  height: number
  sizes: number[]
  keys: number[]
}

type VideoDecoderCtor = new (init: { output: (f: VideoFrame) => void; error: (e: DOMException) => void }) => VideoDecoder

/** Decoded frames we may hold, and how many must be ready before drawing starts. Keep these small: a hardware
 *  decoder has a small pool of frames and stops producing until they're released (the Tesla stalls at 5), so
 *  waiting to collect more than that deadlocks. */
const MAX_HELD = 3
const PRIME = 2
/** Chunks waiting in the decoder's own queue */
const MAX_QUEUED = 4

export const canvasClipSupported = () => typeof window !== 'undefined' && 'VideoDecoder' in window && 'EncodedVideoChunk' in window

const cache = new Map<string, Promise<{ index: ClipIndex; data: Uint8Array; offsets: number[] }>>()
function load(base: string, v: string) {
  let p = cache.get(base)
  if (!p) {
    p = Promise.all([fetch(`${base}-alpha.json${v}`).then((r) => r.json() as Promise<ClipIndex>), fetch(`${base}-alpha.h264${v}`).then((r) => r.arrayBuffer())]).then(
      ([index, buf]) => {
        const offsets: number[] = []
        let o = 0
        for (const s of index.sizes) {
          offsets.push(o)
          o += s
        }
        return { index, data: new Uint8Array(buf), offsets }
      },
    )
    p.catch(() => cache.delete(base))
    cache.set(base, p)
  }
  return p
}

// top half = colour, bottom half = alpha matte; output premultiplied (the canvas default)
const STACKED_FRAG = `precision mediump float; varying vec2 uv; uniform sampler2D t;
void main(){ vec3 c = texture2D(t, vec2(uv.x, uv.y*0.5)).rgb; float a = texture2D(t, vec2(uv.x, 0.5+uv.y*0.5)).r;
a = clamp((a-0.04)/0.92, 0.0, 1.0); gl_FragColor = vec4(c*a, a); }`

/**
 * Loop `<base>-alpha.h264` onto `canvas` at its native frame rate while `isOn()` is true. Returns a stop function.
 * `onFail(why)` fires if this device can't decode it (caller falls back); `onFirst` after the first frame.
 */
export function playCanvasClip(canvas: HTMLCanvasElement, base: string, v: string, isOn: () => boolean, onFail: (why: string) => void, onFirst?: () => void): () => void {
  let stopped = false
  let drawn = 0
  let decoder: VideoDecoder | null = null
  let raf = 0
  const frames: VideoFrame[] = []
  void (async () => {
    try {
      const { index, data, offsets } = await load(base, v)
      if (stopped) return
      const ok = await VideoDecoder.isConfigSupported({ codec: index.codec, optimizeForLatency: true })
      if (!ok.supported) return onFail(`codec ${index.codec} unsupported`)
      const gl = glFor(canvas, STACKED_FRAG)
      if (!gl) return onFail('no webgl')
      if (stopped) return
      canvas.width = index.width
      canvas.height = index.height / 2
      gl.viewport(0, 0, canvas.width, canvas.height)

      const frameUs = 1e6 / index.fps
      let next = 0 // next frame index to feed
      let ts = 0 // running timestamp (keeps increasing across loops)
      decoder = new (VideoDecoder as unknown as VideoDecoderCtor)({
        output: (f) => (stopped ? f.close() : frames.push(f)),
        error: (e) => !stopped && onFail(`decoder: ${e.message}`),
      })
      decoder.configure({ codec: index.codec, optimizeForLatency: true })
      const feed = () => {
        // Keep a couple of frames ready; the clip loops to frame 0 (a keyframe)
        for (let n = 0; n < MAX_QUEUED && decoder && decoder.state === 'configured' && frames.length < MAX_HELD && decoder.decodeQueueSize < MAX_QUEUED; n++) {
          if (next >= index.sizes.length) next = 0
          decoder.decode(
            new EncodedVideoChunk({
              type: index.keys.includes(next) ? 'key' : 'delta',
              timestamp: ts,
              duration: frameUs,
              data: data.subarray(offsets[next], offsets[next] + index.sizes[next]),
            }),
          )
          next++
          ts += frameUs
        }
      }
      // Steady clock: each frame is due exactly 1/fps after the previous one's due time, so 24 fps on a 60 Hz
      // screen alternates 2/3 refreshes instead of drifting slow and lumpy.
      const frameMs = 1000 / index.fps
      let due = 0
      let primed = false
      let ranDry = 0
      let worstGap = 0
      let lastDrawAt = performance.now()
      let statsAt = lastDrawAt
      const tick = (now: number) => {
        if (stopped) return
        raf = requestAnimationFrame(tick)
        if (!isOn()) {
          due = 0
          return
        }
        feed()
        // Start (and restart after running dry) only once a cushion of frames is ready
        if (!primed) {
          if (frames.length < PRIME) return
          primed = true
        }
        if (due && now < due - 1) return
        const f = frames.shift()
        if (!f) {
          primed = false
          ranDry++
          return
        }
        // Fell well behind (tab hidden, long stall): re-anchor rather than racing to catch up
        due = due && now - due < frameMs * 3 ? due + frameMs : now + frameMs
        // An error in here would otherwise repeat silently every frame: report it so the caller can fall back
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f as unknown as TexImageSource)
          gl.clear(gl.COLOR_BUFFER_BIT)
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
          // Keep this on every frame: besides reporting errors it makes the GPU catch up before the frame is closed
          // below. Checking only now and then made the llama glitch in the car.
          const glError = gl.getError()
          if (glError) throw new Error(`gl error ${glError}`)
        } catch (e) {
          stopped = true
          cancelAnimationFrame(raf)
          onFail(`draw: ${(e as Error).message}`)
          return
        } finally {
          f.close()
        }
        // Car log, about once a minute: is the llama keeping up? (24 fps is full speed)
        drawn++
        worstGap = Math.max(worstGap, now - lastDrawAt)
        lastDrawAt = now
        if (now - statsAt >= 60_000) {
          diag('llama-fps', { base, fps: Math.round((drawn * 1000) / (now - statsAt)), worstGapMs: Math.round(worstGap), ranDry })
          drawn = worstGap = ranDry = 0
          statsAt = now
        }
        if (onFirst) {
          onFirst()
          onFirst = undefined
        }
      }
      raf = requestAnimationFrame(tick)
    } catch (e) {
      if (!stopped) onFail(`error: ${(e as Error).message}`)
    }
  })()
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
    for (const f of frames.splice(0)) f.close()
    if (decoder && decoder.state !== 'closed') decoder.close()
  }
}

const VERT = `attribute vec2 p; varying vec2 uv;
void main(){ uv = vec2((p.x+1.0)*0.5, (1.0-p.y)*0.5); gl_Position = vec4(p,0.0,1.0); }`

// Safari's green-screen clip, keyed on the GPU (same key + despill as the old per-pixel JS loop, which ran on the
// main thread for every frame and starved the audio/UI on iPhones). 28/255 ≈ 0.110, 60/255 ≈ 0.235.
const KEY_FRAG = `precision mediump float; varying vec2 uv; uniform sampler2D t;
void main(){ vec3 c = texture2D(t, uv).rgb; float m = max(c.r, c.b); float k = c.g - m;
float a = 1.0 - clamp((k - 0.110) / 0.235, 0.0, 1.0);
if (c.g > m) c.g = m + (c.g - m) * 0.25;
gl_FragColor = vec4(c * a, a); }`

/** WebGL green-screen keyer for a playing <video>; null if WebGL is unavailable (caller falls back to 2D). */
export function videoKeyer(canvas: HTMLCanvasElement): ((v: HTMLVideoElement) => void) | null {
  const gl = glFor(canvas, KEY_FRAG)
  if (!gl) return null
  return (v) => {
    if (canvas.width !== v.videoWidth || canvas.height !== v.videoHeight) {
      canvas.width = v.videoWidth
      canvas.height = v.videoHeight
      gl.viewport(0, 0, canvas.width, canvas.height)
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
}

function glFor(canvas: HTMLCanvasElement, frag: string) {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false })
  if (!gl) return null
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }
  const prog = gl.createProgram()!
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT))
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, frag))
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null
  gl.useProgram(prog)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'p')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.clearColor(0, 0, 0, 0)
  return gl
}
