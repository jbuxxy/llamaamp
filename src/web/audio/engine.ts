// Dual-deck Web Audio engine.
//
//   deck A <audio> → MediaElementSource → rgGain(A) → fadeGain(A) ┐
//   deck B <audio> → MediaElementSource → rgGain(B) → fadeGain(B) ┴→ EQ (10 biquads) → master → analyser → out
//
// Crossfades use an equal-power curve so perceived loudness doesn't dip
// mid-transition:  gOut(t) = cos(t·π/2),  gIn(t) = sin(t·π/2),  t ∈ [0,1]
// (gOut² + gIn² = 1 at every point.) With crossfade = 0 the next deck is
// preloaded and started a few ms before the current one ends ("near-gapless").
import { EQ_BANDS } from '../store/settings'
import { type MixPoints, planTransition, type TransitionPlan } from '@/shared/mix'
import type { QueueItem } from '@/shared/types'
import { BufferPlayer, type MediaLike } from './bufferPlayer'

const UNDECODABLE = new Set(['alac', 'wma', 'wmav2', 'wmapro', 'ape', 'dsd', 'dsf', 'dff', 'wavpack', 'tta', 'mpc'])
const CURVE_STEPS = 64
// Equal-power crossfade: cos/sin quarter waves keep summed power constant
const quarter = (fn: (x: number) => number) => Float32Array.from({ length: CURVE_STEPS }, (_, k) => fn(((k / (CURVE_STEPS - 1)) * Math.PI) / 2))
const FADE_OUT = quarter(Math.cos)
const FADE_IN = quarter(Math.sin)

export function streamUrl(t: { id: string; codec?: string }, forceTranscode = false): string {
  const tx = forceTranscode || UNDECODABLE.has((t.codec ?? '').toLowerCase())
  return `/api/stream/${t.id}${tx ? '?transcode=1' : ''}`
}

// ---------- Whole-song prefetch ----------
// Streaming leaves only a short browser buffer, so a weak signal (the car on LTE) can stall a song mid-play.
// Instead, the next song is downloaded in full well before it's due and played from memory; only the current
// and next songs are kept. Huge files (and the live transcoder) still stream.
const PREFETCH_AHEAD_S = 120
const VOICE_MAKEUP = 1.6
/** A skip should feel immediate, however long the crossfade between songs is */
const MANUAL_FADE_S = 0.4
const MAX_PREFETCH_BYTES = /iPhone|iPad|iPod/.test(navigator.userAgent) ? 60e6 : 150e6
const prefetched = new Map<string, { ctrl: AbortController; url: string | null }>()

function prefetch(item: QueueItem) {
  if (prefetched.has(item.id) || streamUrl(item).includes('transcode')) return
  const entry = { ctrl: new AbortController(), url: null as string | null }
  prefetched.set(item.id, entry)
  void (async () => {
    // A failed or skipped download stays in the map with no url, so it isn't retried every tick (it just streams)
    try {
      const res = await fetch(streamUrl(item), { signal: entry.ctrl.signal })
      const size = Number(res.headers.get('content-length') ?? 0)
      if (!res.ok || size > MAX_PREFETCH_BYTES) return entry.ctrl.abort()
      const blob = await res.blob()
      if (blob.size > MAX_PREFETCH_BYTES || !blob.type.startsWith('audio')) return
      if (prefetched.get(item.id) === entry) entry.url = URL.createObjectURL(blob)
    } catch {
      // aborted or network error: stream instead
    }
  })()
}

/** Downloaded copy if it's ready, else the stream. */
function sourceFor(item: QueueItem) {
  return prefetched.get(item.id)?.url ?? streamUrl(item)
}

/** The browser already holds this whole song, so downloading it again would only cost data. */
function bufferedToEnd(el: HTMLAudioElement) {
  const { buffered, duration } = el
  return Number.isFinite(duration) && buffered.length === 1 && buffered.start(0) === 0 && duration - buffered.end(0) < 1
}

/** Drop downloads for anything that isn't playing or up next. */
function prunePrefetch(keep: (string | undefined)[]) {
  for (const [id, e] of prefetched) {
    if (keep.includes(id)) continue
    e.ctrl.abort()
    if (e.url) URL.revokeObjectURL(e.url)
    prefetched.delete(id)
  }
}

class Deck {
  /** What plays right now: the <audio> element, or (songs in the car) the Web Audio player. See bufferPlayer.ts. */
  el: MediaLike
  readonly audio: HTMLAudioElement
  readonly buffer = new BufferPlayer()
  rg: GainNode | null = null
  fade: GainNode | null = null
  item: QueueItem | null = null
  transcoded = false
  /** ms to seek to once metadata arrives (resume points) */
  pendingSeek = 0
  /** You scrubbed into the last few seconds: no crossfade this time, just a clean cut when it ends */
  skipFade = false
  /** reconnect attempts for this song (stream dropped: server restart, lost signal) */
  retries = 0
  /** stall watchdog: last playhead seen and when it last moved */
  lastPos = -1
  movedAt = 0
  constructor() {
    this.audio = new Audio()
    this.audio.preload = 'auto'
    this.audio.crossOrigin = 'anonymous'
    this.el = this.audio as unknown as MediaLike
  }
  /** Pick the player for what's about to load, stopping the other one. */
  use(buffered: boolean) {
    const next = buffered ? this.buffer : (this.audio as unknown as MediaLike)
    if (next === this.el) return
    this.el.pause()
    this.el.removeAttribute('src')
    this.el = next
  }
  connect(ctx: AudioContext, dest: AudioNode) {
    this.rg = ctx.createGain()
    this.fade = ctx.createGain()
    ctx.createMediaElementSource(this.audio).connect(this.rg).connect(this.fade).connect(dest)
    this.buffer.connect(ctx, this.rg)
  }
}

export interface EngineCallbacks {
  /** Peek (don't consume) the item that should follow the current one */
  peekNext: () => QueueItem | null
  /** The engine started playing `item` as the result of an automatic or manual advance */
  onAdvance: (item: QueueItem) => void
  onEnd: () => void
  onState: (s: { playing: boolean; position: number; duration: number; buffering: boolean }) => void
  onError: (msg: string) => void
  getGain: (item: QueueItem) => Promise<number>
  /** Where the song's sound starts and ends (Plex's loudness curve), for smart crossfades */
  getMix?: (item: QueueItem) => Promise<MixPoints | null>
}

export class Engine {
  ctx: AudioContext | null = null
  private voiceMakeup: GainNode | null = null
  private voiceLevel = 1
  decks = [new Deck(), new Deck()]
  active = 0
  eqNodes: BiquadFilterNode[] = []
  /** Auto headroom: pulls level down by roughly the biggest boost so a boosted EQ can't clip */
  preamp: GainNode | null = null
  master: GainNode | null = null
  analyser: AnalyserNode | null = null
  crossfade = 6
  /** Fit each crossfade to the songs (see shared/mix.ts); off = the same fixed fade every time */
  smartFade = true
  /** Songs' mix points as they arrive (null = no usable analysis); only the current and next few are kept */
  private mixes = new Map<string, MixPoints | null>()
  volume = 0.85
  /** In the Tesla, songs play with no media element on the page (Light Sync works, no "Video limited" banner) */
  carMode = false
  /** Audiobooks keep the <audio> element: too long to hold decoded in memory, and speed needs pitch correction */
  get bookMode() {
    return this.isBook
  }
  set bookMode(v: boolean) {
    this.isBook = v
    this.routeVoice()
  }
  private isBook = false
  /** Voice Boost's loudness, as a multiple of its normal level. */
  setVoiceLevel(level: number) {
    this.voiceLevel = level
    if (this.voiceMakeup) this.voiceMakeup.gain.value = VOICE_MAKEUP * level
  }

  /** Voice Boost: audiobooks only. Evens out quiet and loud narration, and lifts speech over road noise. */
  setVoiceBoost(on: boolean) {
    this.voiceOn = on
    this.routeVoice()
  }
  private voiceOn = false
  private voiceIn: AudioNode | null = null
  private voiceRouted: boolean | null = null
  private eqOut: AudioNode | null = null
  /** Playback speed (audiobooks); pitch is preserved */
  rate = 1
  /** false until something actually plays this page-load (guards resume points from being overwritten by a restore) */
  hasPlayed = false
  private fading = false
  /** During an automatic crossfade, the outgoing deck: the screen keeps showing it until it actually ends */
  private showing: Deck | null = null
  /** bumps per transition, so a stale end-of-fade timer can't act on a newer one */
  private transition = 0
  private preparedId: string | null = null

  private cb: EngineCallbacks | null = null
  private eqGains: number[] = EQ_BANDS.map(() => 0)
  private eqOn = false

  setCallbacks(cb: EngineCallbacks) {
    this.cb = cb
    for (const [i, d] of this.decks.entries()) for (const p of [d.audio as unknown as MediaLike, d.buffer]) {
      const isOn = () => p === d.el // the deck's other player is idle: ignore it
      p.addEventListener('ended', () => isOn() && i === this.active && this.handleEnded())
      p.addEventListener('error', () => isOn() && this.handleError(i))
      p.addEventListener('waiting', () => isOn() && i === this.active && this.emit(true))
      p.addEventListener('playing', () => isOn() && i === this.active && this.emit())
      p.addEventListener('pause', () => isOn() && i === this.active && this.emit())
      p.addEventListener('loadedmetadata', () => {
        if (!isOn()) return
        if (d.pendingSeek > 0) {
          d.el.currentTime = d.pendingSeek / 1000
          d.pendingSeek = 0
        }
        if (i === this.active) this.emit()
      })
      p.addEventListener('playing', () => {
        this.hasPlayed = true
      })
    }
  }

  /** Must be called from a user gesture the first time (autoplay policy). */
  ensureContext() {
    if (this.ctx) {
      // iOS also has an 'interrupted' state (a call, Siri, another app's audio); anything but running → resume
      if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {})
      return
    }
    // iPhone/iPad (Safari 17+): a "playback" audio session keeps Web Audio running with the screen locked or
    // another app in front (and ignores the silent switch), like a music app. Without it iOS suspends the
    // AudioContext when the page goes to the background, and the EQ/crossfade graph falls silent.
    const nav = navigator as Navigator & { audioSession?: { type: string } }
    if (nav.audioSession) nav.audioSession.type = 'playback'
    const ctx = new AudioContext({ latencyHint: 'playback' })
    this.ctx = ctx
    // If iOS still interrupts it (a call, Siri, locking on older versions), pick back up when we're allowed to
    const revive = () => {
      if (ctx.state !== 'running' && this.playing) void ctx.resume().catch(() => {})
    }
    ctx.addEventListener('statechange', revive)
    document.addEventListener('visibilitychange', revive)
    window.addEventListener('pageshow', revive)
    window.addEventListener('focus', revive)
    this.master = ctx.createGain()
    this.master.gain.value = this.mutes.size ? 0 : this.volume
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 2048
    // Snappier and wider-ranged than the defaults so the visualizers move with the music
    this.analyser.smoothingTimeConstant = 0.6
    this.analyser.minDecibels = -88
    this.analyser.maxDecibels = -22
    // preamp → EQ chain → master → analyser → speakers
    this.eqNodes = makeEqFilters(ctx)
    this.preamp = ctx.createGain()
    this.preamp.connect(this.eqNodes[0])
    for (let i = 0; i < this.eqNodes.length - 1; i++) this.eqNodes[i].connect(this.eqNodes[i + 1])
    this.eqOut = this.eqNodes[this.eqNodes.length - 1]
    // Voice Boost path: rumble off → speech presence up → level evened out → back up to the same loudness
    const rumble = ctx.createBiquadFilter()
    rumble.type = 'highpass'
    rumble.frequency.value = 90
    const presence = ctx.createBiquadFilter()
    presence.type = 'peaking'
    presence.frequency.value = 2500
    presence.Q.value = 0.8
    presence.gain.value = 4
    const leveler = ctx.createDynamicsCompressor()
    leveler.threshold.value = -30
    leveler.knee.value = 18
    leveler.ratio.value = 5
    leveler.attack.value = 0.005
    leveler.release.value = 0.25
    const makeup = ctx.createGain()
    this.voiceMakeup = makeup
    makeup.gain.value = VOICE_MAKEUP * this.voiceLevel
    rumble.connect(presence).connect(leveler).connect(makeup).connect(this.master)
    this.voiceIn = rumble
    this.routeVoice()
    this.master.connect(this.analyser)
    this.analyser.connect(ctx.destination)
    for (const d of this.decks) d.connect(ctx, this.preamp)
    this.pin(this.decks[this.active], 1)
    this.pin(this.decks[1 - this.active], 0)
    // A song cued before audio could start (restored on launch) never got its loudness matching: apply it now
    for (const d of this.decks) if (d.item) void this.applyGain(d, d.item)
    this.applyEq()
    window.setInterval(() => this.tick(), 100) // cheap no-op while paused
  }

  /** Set a deck's fade level right now. Assigning .value is ignored by some browsers once a param has
   *  automation (the crossfade curves), which can leave a deck at a leftover level, so cancel and set. */
  private pin(d: Deck, v: number) {
    if (!this.ctx || !d.fade) return
    const t = this.ctx.currentTime
    d.fade.gain.cancelScheduledValues(t)
    d.fade.gain.setValueAtTime(v, t)
  }

  get deck() {
    return this.decks[this.active]
  }
  get idle() {
    return this.decks[1 - this.active]
  }
  get playing() {
    return !this.deck.el.paused
  }

  setVolume(v: number) {
    this.volume = v
    this.applyMaster()
  }

  /** Silenced for a reason (listen-along's mute, a song preview) without touching the volume setting. */
  private mutes = new Set<string>()
  setMuted(reason: string, on: boolean) {
    if (on) this.mutes.add(reason)
    else this.mutes.delete(reason)
    this.applyMaster()
  }
  get muted() {
    return this.mutes.size > 0
  }
  private applyMaster() {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.mutes.size ? 0 : this.volume, this.ctx.currentTime, 0.03)
  }

  setEq(enabled: boolean, gains: number[]) {
    this.eqOn = enabled
    this.eqGains = gains
    this.applyEq()
  }
  private routeVoice() {
    if (!this.eqOut || !this.voiceIn || !this.master) return
    const boosted = this.voiceOn && this.isBook
    if (boosted === this.voiceRouted) return
    this.voiceRouted = boosted
    this.eqOut.disconnect()
    this.eqOut.connect(boosted ? this.voiceIn : this.master)
  }

  private applyEq() {
    if (!this.ctx) return
    this.eqNodes.forEach((n, i) => n.gain.setTargetAtTime(this.eqOn ? (this.eqGains[i] ?? 0) : 0, this.ctx!.currentTime, 0.05))
    const headroomDb = this.eqOn ? eqPeakDb(this.eqGains) : 0
    this.preamp?.gain.setTargetAtTime(10 ** (-headroomDb / 20), this.ctx.currentTime, 0.05)
  }

  private async applyGain(deck: Deck, item: QueueItem) {
    if (!this.ctx || !deck.rg) return
    const g = await this.cb?.getGain(item).catch(() => 1)
    if (deck.item?.id === item.id) deck.rg.gain.setTargetAtTime(g ?? 1, this.ctx.currentTime, 0.05)
  }

  setRate(r: number) {
    this.rate = r
    for (const d of this.decks) {
      d.el.defaultPlaybackRate = r
      d.el.playbackRate = r
      d.el.preservesPitch = true
    }
  }

  get positionMs() {
    return this.deck.pendingSeek || this.deck.el.currentTime * 1000
  }

  /** Smoothly duck to silence (sleep timer), then pause and restore volume. */
  async fadeOutAndPause(seconds = 8) {
    if (!this.ctx || !this.master) return this.pause()
    const g = this.master.gain
    const t = this.ctx.currentTime
    g.cancelScheduledValues(t)
    g.setValueAtTime(g.value, t)
    g.linearRampToValueAtTime(0.0001, t + seconds)
    await new Promise((r) => setTimeout(r, seconds * 1000))
    this.pause()
    g.cancelScheduledValues(this.ctx.currentTime)
    g.setValueAtTime(this.volume, this.ctx.currentTime)
  }

  private load(deck: Deck, item: QueueItem, startMs = 0) {
    deck.item = item
    deck.transcoded = false
    deck.retries = 0
    deck.lastPos = -1
    deck.use(this.carMode && !this.bookMode)
    deck.buffer.expectedDuration = (item.duration ?? 0) / 1000
    deck.el.src = sourceFor(item)
    deck.el.defaultPlaybackRate = this.rate
    deck.el.playbackRate = this.rate
    deck.el.load()
    deck.pendingSeek = startMs
    deck.skipFade = false
    void this.applyGain(deck, item)
    this.wantMix(item)
  }

  /** Ask for a song's mix points once; they're there by the time it ends (or the next one starts). */
  private wantMix(item: QueueItem) {
    if (!this.cb?.getMix || this.bookMode || this.mixes.has(item.id)) return
    this.mixes.set(item.id, null)
    this.cb
      .getMix(item)
      .then((m) => {
        if (this.mixes.has(item.id)) this.mixes.set(item.id, m)
      })
      .catch(() => {})
    // Keep the newest few: the song playing, the one cued, and whatever was just skipped past
    while (this.mixes.size > 8) this.mixes.delete(this.mixes.keys().next().value as string)
  }

  /** How the song playing hands over to `next` (when the fade starts, how long it runs, where `next` starts). */
  private planFor(next: QueueItem, duration: number): TransitionPlan {
    const cur = this.deck.item
    return planTransition({
      crossfade: this.crossfade,
      duration,
      smart: this.smartFade,
      cur: cur ?? {},
      next,
      curMix: cur ? this.mixes.get(cur.id) : null,
      nextMix: this.mixes.get(next.id),
    })
  }

  /** Start the incoming deck past a silent lead-in, unless it's already under way. */
  private skipLead(deck: Deck, seconds: number) {
    if (seconds <= 0 || !deck.el.paused || deck.el.currentTime > 0.05) return
    if (deck.el.readyState >= 1) deck.el.currentTime = seconds
    else deck.pendingSeek = seconds * 1000
  }

  /** Hard-start an item on the active deck (user picked a track). */
  async playNow(item: QueueItem, startMs = 0) {
    // Previous, a tapped song or a new playlist: the same reload-then-pause moment as a skip
    this.skipping++
    try {
      await this.playNowInner(item, startMs)
    } finally {
      this.skipping--
      this.emit()
    }
  }

  private async playNowInner(item: QueueItem, startMs: number) {
    this.ensureContext()
    this.cancelFade()
    this.idle.el.pause()
    this.idle.el.removeAttribute('src')
    this.idle.item = null
    this.preparedId = null
    this.load(this.deck, item, startMs)
    this.pruneDownloads()
    this.pin(this.deck, 1)
    try {
      await this.deck.el.play()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') this.cb?.onError('Playback was blocked — tap play')
    }
    this.emit()
  }

  /** Load an item paused at an offset (restoring a previous session). */
  cue(item: QueueItem, startMs = 0) {
    this.cancelFade()
    this.preparedId = null
    this.load(this.deck, item, startMs)
    this.emit()
  }

  async toggle() {
    this.ensureContext()
    if (!this.deck.item) return
    if (this.deck.el.paused) {
      // The stream broke while paused (e.g. the server restarted): reconnect where it was instead of playing a
      // few buffered ms and stopping again
      if (this.deck.el.error) return this.recover(this.deck, this.active, true)
      await this.deck.el.play().catch(() => {})
      if (this.fading) await this.idle.el.play().catch(() => {})
    } else {
      this.deck.el.pause()
      this.idle.el.pause()
    }
    this.emit()
  }

  pause() {
    this.deck.el.pause()
    this.idle.el.pause()
    this.emit()
  }

  seek(ms: number) {
    // Scrubbing the song on screen mid-crossfade: stay on it (undo the fade), the next one waits its turn
    if (this.showing) this.abortTransition()
    else this.cancelFade()
    const d = this.deck
    if (d.el.readyState < 1) d.pendingSeek = Math.max(1, ms)
    else d.el.currentTime = ms / 1000
    // Landed inside the crossfade window: skip the fade and cut cleanly to the next song at the end
    const dur = Number.isFinite(d.el.duration) ? d.el.duration : (d.item?.duration ?? 0) / 1000
    d.skipFade = this.crossfade > 0 && dur > 0 && dur - ms / 1000 <= this.crossfade + 0.5
    this.emit()
  }

  /** Put an automatic crossfade back: the outgoing song becomes the active one again at full level. */
  private abortTransition() {
    const from = this.showing
    if (!from || !this.ctx) return
    const to = this.deck
    this.transition++
    this.active = this.decks.indexOf(from)
    this.pin(from, 1)
    this.pin(to, 0)
    to.el.pause()
    to.el.currentTime = 0
    this.preparedId = to.item?.id ?? null
    this.showing = null
    this.fading = false
  }

  /** Manual skip: quick fade if crossfade is on, else hard cut. */
  async skipTo(item: QueueItem) {
    this.skipping++
    try {
      await this.skipInner(item)
    } finally {
      this.skipping--
      this.emit()
    }
  }

  /** A skip is under way: still playing, as far as anyone outside is told. The new deck reports paused (and the
   *  reload fires a pause) for the moment before its sound starts; passed on as `ms.playbackState = 'paused'` right
   *  over the car card's nudge, that made the car drop the next song's audio. A song ending by itself never did it. */
  private skipping = 0

  private async skipInner(item: QueueItem) {
    this.ensureContext()
    // Next pressed while an automatic crossfade is under way: that song is already coming in, so land it now
    if (this.showing && this.deck.item?.id === item.id) {
      this.cancelFade()
      this.cb?.onAdvance(item)
      this.emit()
      return
    }
    if (!this.deck.item || this.deck.el.paused || this.crossfade === 0) {
      // The screen changes right away, not when the sound arrives
      this.cb?.onAdvance(item)
      await this.playNow(item)
      return
    }
    const lead = this.smartFade ? (this.mixes.get(item.id)?.lead ?? 0) : 0
    await this.startTransition(item, Math.min(this.crossfade, MANUAL_FADE_S), false, lead)
  }

  private cancelFade() {
    if (!this.fading || !this.ctx) return
    // Finish the fade instantly toward the active deck
    this.pin(this.deck, 1)
    this.pin(this.idle, 0)
    this.idle.el.pause()
    this.fading = false
    this.showing = null
    this.transition++
  }

  /** `auto` = the song is running out by itself: the screen keeps showing it until it ends (the fade lasts
   *  exactly the time left), then switches. Manual skips switch the screen straight away. */
  private async startTransition(item: QueueItem, seconds: number, auto = false, startAt = 0) {
    if (!this.ctx) return
    const from = this.deck
    const to = this.idle
    if (to.item?.id !== item.id) this.load(to, item)
    this.skipLead(to, startAt)
    this.fading = true
    const dur = Math.max(0.05, seconds)
    this.pin(to, 0)
    const id = ++this.transition
    // A manual skip shows the new song right away; the old one keeps playing until there's sound to fade to
    if (!auto) {
      this.active = this.decks.indexOf(to)
      this.preparedId = null
      this.cb?.onAdvance(item)
      this.emit(true)
    }
    const startFresh = () => {
      this.fading = false
      if (auto) return this.playNow(item).then(() => this.cb?.onAdvance(item))
      return this.playNow(item)
    }
    try {
      await to.el.play()
    } catch {
      if (id !== this.transition) return
      return startFresh()
    }
    if (id !== this.transition) return // you skipped again while this one was on its way
    // The next song couldn't load: don't fade into silence and get stuck; start it fresh from the stream
    if (to.el.error) {
      to.el.removeAttribute('src')
      to.item = null
      this.preparedId = null
      return startFresh()
    }
    const t0 = this.ctx.currentTime
    from.fade!.gain.cancelScheduledValues(t0)
    to.fade!.gain.cancelScheduledValues(t0)
    from.fade!.gain.setValueCurveAtTime(FADE_OUT, t0, dur)
    to.fade!.gain.setValueCurveAtTime(FADE_IN, t0, dur)
    if (auto) {
      this.active = this.decks.indexOf(to)
      this.preparedId = null
      this.showing = from
    }
    this.emit()
    window.setTimeout(() => {
      if (id !== this.transition) return // cancelled or superseded
      // Land both decks exactly: the new one at full, the old one silent
      if (to === this.deck) this.pin(to, 1)
      if (from !== this.deck) {
        this.pin(from, 0)
        from.el.pause()
        // Unloaded, not just paused: a paused element still holding the old song is what iOS (and CarPlay) can
        // go on showing as the one playing
        from.el.removeAttribute('src')
        from.item = null
      }
      this.fading = false
      if (this.showing) {
        this.showing = null
        this.cb?.onAdvance(item)
        this.emit()
      }
      this.pruneDownloads()
    }, dur * 1000 + 80)
  }

  /** Called whenever the "next" decision may have changed (queue edits, votes). */
  invalidateNext() {
    if (!this.fading && this.idle.item && this.cb?.peekNext()?.id !== this.idle.item.id) {
      this.idle.el.removeAttribute('src')
      this.idle.item = null
      this.preparedId = null
    }
    this.pruneDownloads()
  }

  /** Free any downloaded song that's no longer playing or next (a removed/reordered song, a new pick). The
   *  tick then fetches whatever is next now. Runs on every queue change, paused or not. */
  private pruneDownloads() {
    prunePrefetch([this.deck.item?.id, this.idle.item?.id, this.cb?.peekNext()?.id])
  }

  private tick() {
    const el = this.deck.el
    if (!this.deck.item || el.paused) return
    // Stall watchdog: "playing" but the playhead hasn't moved for 8 s (a dead connection Safari won't retry)
    const now = performance.now()
    if (el.currentTime !== this.deck.lastPos) {
      this.deck.lastPos = el.currentTime
      this.deck.movedAt = now
    } else if (now - this.deck.movedAt > 8000 && el.readyState < 3 && this.deck.retries < 5 && !el.loading) {
      this.deck.movedAt = now
      this.recover(this.deck, this.active, true)
      return
    }
    if (!Number.isFinite(el.duration)) return
    this.emit()
    if (this.fading) return
    const remaining = el.duration - el.currentTime
    // Start downloading the next song in full ~2 min out (or now, for short songs). The car's player already
    // holds the next song in memory once it's cued below, so a second copy would only cost data.
    const download = remaining <= PREFETCH_AHEAD_S && this.deck.el !== this.deck.buffer
    const prepAt = Math.max(this.crossfade + 12, 20)
    // Cued as soon as this song is running, so Next has sound ready to go (the browser holds a little of the stream).
    // Not chapters: a book's next part is rarely skipped to, and it's a big file.
    const cueNow = !this.bookMode || remaining <= prepAt
    if (!download && !cueNow) return
    const next = this.cb?.peekNext() ?? null
    if (download && next && !(this.idle.item?.id === next.id && !prefetched.has(next.id) && bufferedToEnd(this.idle.audio))) {
      prefetch(next)
      // Already cued from the stream before the download finished: switch the waiting deck to the local copy
      const ready = prefetched.get(next.id)?.url
      if (ready && this.idle.item?.id === next.id && this.idle.el.paused && this.idle.el.src !== ready) {
        this.idle.el.src = ready
        this.idle.el.load()
      }
    }
    if (cueNow) {
      if (next && this.preparedId !== next.id) {
        this.preparedId = next.id
        this.load(this.idle, next)
        this.pin(this.idle, 0)
      }
      // (Checked all through the song, not just the last seconds: a long silent tail can put the fade well before them)
      if (!next) return
      // When to fade and for how long, fitted to the two songs: over a closing fade, briefly at a hard ending, not
      // at all into the next song of the same album. The outgoing song is let go where its sound ends.
      const plan = this.deck.skipFade ? null : this.planFor(next, el.duration)
      if (plan && plan.overlap > 0 && el.currentTime >= plan.at) {
        void this.startTransition(next, plan.at + plan.overlap - el.currentTime, true, plan.startAt)
      } else if (!(plan && plan.overlap > 0) && remaining <= 0.12) {
        void this.startTransition(next, 0.05, false, plan?.startAt ?? 0)
      }
    }
  }

  private handleEnded() {
    if (this.fading) return
    const next = this.cb?.peekNext() ?? null
    if (next) {
      void this.playNow(next).then(() => this.cb?.onAdvance(next))
    } else {
      this.cb?.onEnd()
      this.emit()
    }
  }

  private handleError(i: number) {
    const d = this.decks[i]
    if (!d.item) return
    // Failed after it had been playing → the connection dropped, not the codec: reconnect at the same spot
    if (d.el.currentTime > 0.5 && d.retries < 5) return this.recover(d, i, i === this.active && !d.el.paused)
    // Direct play failed (codec the browser can't decode) → retry through the transcoder once
    if (!d.transcoded) {
      d.transcoded = true
      const at = d.el.currentTime
      d.el.src = streamUrl(d.item, true)
      d.el.load()
      if (i === this.active) {
        if (at > 1) d.el.currentTime = at
        void d.el.play().catch(() => {})
      }
      return
    }
    if (i === this.active) {
      this.cb?.onError(`Couldn't play “${d.item.title}” — skipping`)
      this.handleEnded()
    }
  }

  /** Reload the same song (the downloaded copy if there is one) and pick up where it stopped. */
  private recover(d: Deck, i: number, play: boolean) {
    const item = d.item
    if (!item) return
    d.retries++
    const at = Math.max(d.el.currentTime * 1000, d.pendingSeek)
    this.emit(true)
    window.setTimeout(
      () => {
        if (d.item !== item) return
        d.el.src = d.transcoded ? streamUrl(item, true) : sourceFor(item)
        d.el.load()
        d.pendingSeek = at
        d.lastPos = -1
        if (play && i === this.active) {
          if (this.ctx && this.ctx.state !== 'running') void this.ctx.resume().catch(() => {})
          void d.el.play().catch(() => {})
        }
      },
      d.retries === 1 ? 0 : 1000 * d.retries,
    )
  }

  private emit(buffering = false) {
    // Mid auto-crossfade the clock and scrubber follow the song still on screen (the outgoing one)
    const d = this.showing ?? this.deck
    const el = d.el
    this.cb?.onState({
      playing: this.skipping > 0 || !this.deck.el.paused,
      position: d.pendingSeek || el.currentTime * 1000,
      duration: (Number.isFinite(el.duration) ? el.duration * 1000 : d.item?.duration) ?? 0,
      buffering,
    })
  }
}

export const engine = new Engine()

// ---------- EQ response (shared by the engine's headroom and the EQ curve UI) ----------
const EQ_Q = 1.1

/** The 10-band chain: low shelf, peaking mids, high shelf. Used live and by the response probe. */
function makeEqFilters(ctx: BaseAudioContext): BiquadFilterNode[] {
  return EQ_BANDS.map((f, i) => {
    const n = ctx.createBiquadFilter()
    n.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'
    n.frequency.value = f
    n.Q.value = EQ_Q
    n.gain.value = 0
    return n
  })
}
let offline: OfflineAudioContext | null = null
let probe: BiquadFilterNode[] = []

/** Combined magnitude response in dB at each frequency, using the same filter types as the engine. */
export function eqResponse(gains: number[], freqs: Float32Array): Float32Array {
  const out = new Float32Array(freqs.length)
  if (typeof OfflineAudioContext === 'undefined') return out
  offline ??= new OfflineAudioContext(1, 128, 44100)
  if (!probe.length) probe = makeEqFilters(offline)
  const mag = new Float32Array(freqs.length)
  const phase = new Float32Array(freqs.length)
  probe.forEach((n, i) => {
    n.gain.value = gains[i] ?? 0
    n.getFrequencyResponse(freqs as Float32Array<ArrayBuffer>, mag, phase)
    for (let k = 0; k < freqs.length; k++) out[k] += 20 * Math.log10(Math.max(mag[k], 1e-6))
  })
  return out
}

const PEAK_FREQS = new Float32Array(Array.from({ length: 64 }, (_, i) => 20 * 1000 ** (i / 63)))
/** The biggest boost anywhere in the curve (dB, ≥ 0) — used for auto headroom. */
export function eqPeakDb(gains: number[]): number {
  if (!gains.some((g) => g > 0)) return 0
  return Math.max(0, ...eqResponse(gains, PEAK_FREQS))
}
