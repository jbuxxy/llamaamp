// Music in the Tesla, with no media element on the page. An <audio> or <video> makes the car show "Video limited to
// audio only" and keeps its ambient lights (Light Sync) from following the sound; pure Web Audio does neither (same
// as FSP). This behaves like an <audio> element as far as the engine is concerned, and plays through an
// AudioBufferSource into the usual gain/EQ chain.
//
// It starts as soon as the first few seconds have arrived, without waiting for the whole song: decodeAudioData accepts
// the start of a file, and gives exactly the same samples as decoding all of it. So it plays that, keeps downloading,
// and swaps to a longer decode at a scheduled moment, with no audible join. Most songs finish downloading well before
// the first piece runs out, so there's usually one swap, to the whole song. (An .m4a with its index at the end can't be
// decoded in part: it starts once it's all here.)
//
// Memory: decoded audio is about 21 MB a minute, so this is only for songs. Audiobooks keep a real <audio> (see Deck).

/** Sound starts once a decode gives this much (less risks running out before the next one) */
const MIN_START_S = 3
const FIRST_TRY_BYTES = 64 * 1024
/** A connection that can't keep up: gather this much more before carrying on */
const REBUFFER_S = 8
/** Playing a part of the song and this close to its end: decode what's arrived since */
const EXTEND_AT_S = 15
/** A decoded part's last moments can differ from the whole song's (the resampler runs out of input): never play them */
const TAIL_S = 0.25
/** A swap is scheduled this far ahead, so both sources are on the audio clock before it happens */
const SWAP_AHEAD_S = 0.2

export interface MediaLike {
  src: string
  paused: boolean
  currentTime: number
  readonly duration: number
  readonly readyState: number
  readonly error: { code: number } | null
  playbackRate: number
  defaultPlaybackRate: number
  preservesPitch: boolean
  load(): void
  play(): Promise<void>
  pause(): void
  removeAttribute(name: 'src'): void
  addEventListener(type: string, listener: () => void): void
  /** Still arriving: the engine's stall watchdog leaves it alone */
  readonly loading?: boolean
}

export class BufferPlayer extends EventTarget implements MediaLike {
  paused = true
  error: { code: number } | null = null
  src = ''
  // Only songs play here, always at normal speed. The engine sets these on whatever each deck holds.
  playbackRate = 1
  defaultPlaybackRate = 1
  preservesPitch = true
  /** The song's length from the library, until the whole file has been decoded (seconds) */
  expectedDuration = 0
  private ctx: AudioContext | null = null
  private out: AudioNode | null = null
  private buffer: AudioBuffer | null = null
  private source: AudioBufferSourceNode | null = null
  private abort: AbortController | null = null
  /** Position in the song while stopped, and where it's anchored while running */
  private offset = 0
  private startedAt = 0
  /** play() calls waiting for sound */
  private waiting: (() => void)[] = []
  private loadWanted = false

  private chunks: Uint8Array[] = []
  private received = 0
  private lastByteAt = 0
  private downloaded = false
  private downloadFailed = false
  /** `buffer` is the whole song */
  private whole = false
  private decoding = false
  private decodedBytes = 0
  private nextTry = FIRST_TRY_BYTES
  /** Playing, but caught up with what's been decoded */
  private stalled = false

  /** Hook up to the audio graph. A load asked for before this (restoring on launch) starts now. */
  connect(ctx: AudioContext, out: AudioNode) {
    this.ctx = ctx
    this.out = out
    if (this.loadWanted) this.load()
  }

  get duration() {
    if (this.buffer && this.whole) return this.buffer.duration
    return this.expectedDuration || Number.NaN
  }
  get readyState() {
    return !this.buffer ? 0 : this.stalled ? 2 : 4
  }
  /** Still arriving (the engine's stall watchdog leaves this alone, unless the bytes have stopped) */
  get loading() {
    return !this.whole && !this.downloadFailed && !!this.abort && (!this.stalled || performance.now() - this.lastByteAt < 8000)
  }
  get currentTime() {
    if (!this.source || !this.ctx) return this.offset
    return Math.min(this.offset + this.ctx.currentTime - this.startedAt, this.buffer?.duration ?? 0)
  }
  set currentTime(t: number) {
    this.offset = Math.max(0, t)
    if (this.paused || !this.buffer) return
    this.stopSource()
    this.startSource()
  }

  load() {
    this.loadWanted = false
    this.stopSource()
    this.abort?.abort()
    this.abort = null
    this.buffer = null
    this.offset = 0
    this.error = null
    this.chunks = []
    this.received = 0
    this.downloaded = false
    this.downloadFailed = false
    this.whole = false
    this.decoding = false
    this.decodedBytes = 0
    this.nextTry = FIRST_TRY_BYTES
    this.stalled = false
    if (!this.src) return
    if (!this.ctx) {
      this.loadWanted = true
      return
    }
    const ctrl = new AbortController()
    this.abort = ctrl
    this.lastByteAt = performance.now()
    void this.download(this.src, ctrl)
  }

  /** Resolves once the song is actually playing, so a crossfade doesn't start until there's something to fade in. */
  play() {
    if (this.paused) {
      this.paused = false
      if (this.buffer) this.startSource()
      else this.fire('waiting')
    }
    if (this.source || !this.src || this.error) return Promise.resolve()
    return new Promise<void>((resolve) => this.waiting.push(resolve))
  }

  pause() {
    if (this.paused) return
    this.offset = this.currentTime
    this.stopSource()
    this.paused = true
    this.stalled = false
    this.settle()
    this.fire('pause')
  }

  removeAttribute(_name: 'src') {
    this.pause()
    this.src = ''
    this.load()
  }

  private async download(url: string, ctrl: AbortController) {
    try {
      const res = await fetch(url, { signal: ctrl.signal })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        this.chunks.push(value)
        this.received += value.length
        this.lastByteAt = performance.now()
        this.decodeMore()
      }
      this.downloaded = true
      this.decodeMore()
    } catch {
      if (ctrl.signal.aborted) return
      this.downloadFailed = true
      // Connection lost: play on with what's here, and only report it (the engine reconnects) when that runs out
      if (this.buffer && !this.stalled) this.decodeMore()
      else this.fail(2)
    }
  }

  /** Decode more of the song, if that's useful right now. */
  private decodeMore() {
    if (this.decoding || this.whole || !this.received) return
    const ended = this.downloaded || this.downloadFailed
    let bytes = this.received
    if (!this.buffer) {
      // Nothing to play yet: a small piece first, however much is here (a local copy arrives all at once)
      if (bytes < this.nextTry && !ended) return
      bytes = Math.min(bytes, this.nextTry)
    } else if (!this.downloaded) {
      if (bytes <= this.decodedBytes) return
      if (!this.downloadFailed) {
        const running = !this.paused && (this.stalled || this.buffer.duration - this.currentTime < EXTEND_AT_S)
        // Enough new audio to be worth it: on a connection slower than the song, this pauses and gathers a few seconds
        // each time instead of restarting on every scrap (and doesn't redecode a long song for a moment's more)
        const perSecond = this.decodedBytes / this.buffer.duration
        const grown = bytes - this.decodedBytes >= Math.max(perSecond * REBUFFER_S, this.decodedBytes * 0.1)
        if (!running || !grown) return
      }
    }
    void this.decode(bytes)
  }

  private async decode(bytes: number) {
    const ctrl = this.abort
    const ctx = this.ctx
    if (!ctrl || !ctx) return
    this.decoding = true
    const isWhole = this.downloaded && bytes === this.received
    let decoded: AudioBuffer | null = null
    try {
      const data = await new Blob(this.chunks as BlobPart[]).slice(0, bytes).arrayBuffer()
      decoded = await ctx.decodeAudioData(data)
    } catch (e) {
      if (ctrl.signal.aborted) return
      if (isWhole) {
        this.decoding = false
        // A bad response or dropped connection is 2 (network); audio it can't read is 3 (decode)
        return this.fail((e as Error).name === 'EncodingError' ? 3 : 2)
      }
    }
    if (ctrl.signal.aborted) return
    this.decoding = false
    const usable = decoded && (isWhole || !!this.buffer || decoded.duration >= MIN_START_S || this.downloadFailed)
    if (decoded && usable) {
      this.decodedBytes = bytes
      this.whole = isWhole
      this.install(decoded)
      if (isWhole) this.chunks = []
    } else this.nextTry = Math.max(this.nextTry * 2, bytes * 2)
    if (this.downloadFailed && this.stalled && bytes === this.received) return this.fail(2)
    this.decodeMore()
  }

  private install(next: AudioBuffer) {
    const first = !this.buffer
    const playing = this.source
    this.buffer = next
    if (first) this.fire('loadedmetadata')
    if (this.paused) return
    if (playing && this.source === playing) this.swap(playing)
    else if (!this.source) this.startSource()
    this.settle()
  }

  /** Change to the longer decode, sample-accurately: the old source stops exactly where the new one starts. */
  private swap(old: AudioBufferSourceNode) {
    if (!this.ctx) return
    const at = this.ctx.currentTime + SWAP_AHEAD_S
    const pos = this.offset + at - this.startedAt
    old.onended = () => old.disconnect()
    old.stop(at)
    this.begin(at, pos)
  }

  private startSource() {
    if (!this.ctx || !this.out || !this.buffer) return
    if (this.whole && this.offset >= this.buffer.duration) this.offset = 0
    if (!this.whole && this.offset >= this.buffer.duration - TAIL_S) return this.stall()
    this.stalled = false
    this.begin(this.ctx.currentTime, this.offset)
    this.fire('playing')
  }

  private begin(at: number, pos: number) {
    if (!this.ctx || !this.out || !this.buffer) return
    const s = this.ctx.createBufferSource()
    s.buffer = this.buffer
    s.connect(this.out)
    s.onended = () => {
      if (this.source !== s) return // stopped on purpose (pause, seek, new song)
      if (!this.whole) {
        this.offset = this.buffer ? this.buffer.duration - TAIL_S : this.offset
        this.stopSource()
        return this.stall()
      }
      this.offset = this.buffer?.duration ?? 0
      this.stopSource()
      this.paused = true
      this.fire('pause')
      this.fire('ended')
    }
    if (this.whole) s.start(at, pos)
    else s.start(at, pos, Math.max(0, this.buffer.duration - TAIL_S - pos))
    this.startedAt = at
    this.offset = pos
    this.source = s
  }

  /** Caught up with what's decoded (or seeked past it): wait, as a stream would. */
  private stall() {
    this.stalled = true
    this.fire('waiting')
    if (this.downloadFailed && !this.decoding && this.decodedBytes >= this.received) return this.fail(2)
    this.decodeMore()
  }

  private fail(code: number) {
    this.error = { code }
    this.settle()
    this.fire('error')
  }

  private stopSource() {
    const s = this.source
    if (!s) return
    this.source = null
    s.onended = null
    try {
      s.stop()
    } catch {}
    s.disconnect()
  }

  private settle() {
    for (const r of this.waiting.splice(0)) r()
  }

  private fire(type: string) {
    this.dispatchEvent(new Event(type))
  }
}
