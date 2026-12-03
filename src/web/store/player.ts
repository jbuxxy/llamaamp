import { create } from 'zustand'
import { reorderUpcoming, resolveNext, shuffledOrder, type SandwichNext, upcomingFromPlaylist, upcomingPos } from '@/shared/queue'
import type { BookDetail, QueueItem, QueueRequest, RoomControl, SkipTarget, Track } from '@/shared/types'
import { engine } from '../audio/engine'
import { latestLocalProgress, loadBook, offlineCover } from '../offline/downloads'
import { Api } from '../lib/api'
import { diag } from '../lib/driving'
import { carCardNewTrack, carCardNudging, carCardPlaying, setCarCard } from '../audio/carCard'
import { artUrl, bookCoverUrl, isTesla } from '../lib/format'
import { hostedRoom, ROOM_CONTROL, ROOM_SKIP, useRoom } from './room'
import { bookSpeedFor, useSettings } from './settings'
import { toast } from './toast'

// Tesla: songs play with no media element on the page (see audio/bufferPlayer.ts)
engine.carMode = isTesla()

type Repeat = 'off' | 'all' | 'one'

interface PlayerStore {
  playlist: Track[]
  order: number[]
  /** Saved index into `order` — doesn't move while guest requests play */
  orderPos: number
  contextTitle: string
  current: QueueItem | null
  /** Host's own "play next" queue when no room is hosted */
  localRequests: QueueRequest[]
  playing: boolean
  buffering: boolean
  position: number
  duration: number
  shuffle: boolean
  repeat: Repeat
  djMode: boolean
  /** 'book' = an audiobook is loaded: no crossfade, no jukebox interleave, chapter-aware controls */
  book: BookDetail | null

  startBook: (detail: BookDetail, at?: { trackId: string; offset: number }, autoplay?: boolean) => void
  /** Skip within the book by seconds of media time (crosses file boundaries) */
  skipBy: (seconds: number) => void
  /** Jump to an absolute position (ms) within the whole book */
  seekBook: (position: number) => void

  /** Plex playlist the queue came from (shown first on Home's quick-launch card next time) */
  playlistId: string | null
  playList: (tracks: Track[], start?: number, title?: string, opts?: { shuffle?: boolean; dj?: boolean; playlistId?: string }) => void
  /** Listen along: load one track at a position (playing or paused) */
  listenAlong: (item: Track, title: string, atMs: number, play: boolean) => void
  playTrack: (t: Track) => void
  addNext: (t: Track) => void
  removeLocal: (id: string) => void
  /** Drop one upcoming playlist entry (an index into `order`) */
  removeUpcoming: (pos: number) => void
  /** Empty Up Next: your Play Next picks, the room's requests (when hosting) and the rest of the playlist */
  clearQueue: () => void
  /** Listening along in someone's room: their device follows the host. Play/pause only holds/resumes this device;
   *  skipping, seeking, shuffle and repeat belong to the host. */
  follow: { toggle: () => void } | null
  toggle: () => void
  next: () => void
  prev: () => void
  seek: (ms: number) => void
  toggleShuffle: () => void
  cycleRepeat: () => void
  setDj: (on: boolean) => void
  startStation: (seed: Track) => Promise<void>
  /** Travel by sound from the song playing to `dest`: the songs between play next, then `dest`, then the rest */
  journeyTo: (dest: Track) => Promise<void>
  jumpTo: (orderPos: number, offset?: number) => void
  peek: () => SandwichNext
}

/** A guest in someone's room plays only the room (listening along): their own music waits until they leave. */
function blockedInRoom(): boolean {
  const r = useRoom.getState()
  if (r.role !== 'guest' || !r.room) return false
  toast(`You're in ${r.room.name}: leave the room to play your own music`, 'info')
  return true
}

const hostRequests = (): QueueRequest[] | null => hostedRoom(useRoom.getState())?.requests ?? null

/** The user started something: the app opens the player view (see PlayerOpener). */
export const OPEN_PLAYER = 'llamaamp:open-player'
/** An audiobook played through to its end (see SeriesNext) */
export const BOOK_ENDED = 'llamaamp:book-ended'
const openPlayer = () => window.dispatchEvent(new Event(OPEN_PLAYER))
/** While listening along: the host runs the music (true = blocked here) */
const hostOnly = (s: { follow: unknown }) => {
  if (!s.follow) return false
  toast('The host controls the music while you listen along', 'info')
  return true
}

export const usePlayer = create<PlayerStore>((set, get) => ({
  playlist: [],
  order: [],
  orderPos: -1,
  contextTitle: '',
  current: null,
  localRequests: [],
  playing: false,
  buffering: false,
  position: 0,
  duration: 0,
  shuffle: false,
  repeat: 'off',
  djMode: false,
  book: null,
  playlistId: null,
  follow: null,

  startBook: (detail, at, autoplay = true) => {
    if (autoplay && blockedInRoom()) return
    const tracks = detail.tracks
    if (!tracks.length) return
    let idx = at ? tracks.findIndex((t) => t.id === at.trackId) : 0
    if (idx < 0) idx = 0
    const item = { ...tracks[idx], thumb: tracks[idx].thumb ?? detail.book.thumb }
    set({
      book: detail,
      playlistId: null,
      playlist: tracks,
      order: tracks.map((_, i) => i),
      orderPos: idx,
      contextTitle: detail.book.title,
      current: item,
      shuffle: false,
      repeat: 'off',
      djMode: false,
    })
    applyEngineMode()
    if (autoplay) {
      openPlayer()
      void engine.playNow(item, at?.offset ?? 0)
    } else engine.cue(item, at?.offset ?? 0)
  },

  skipBy: (seconds) => {
    if (hostOnly(get())) return
    const s = get()
    if (!s.current) return
    const pos = engine.positionMs + seconds * 1000
    const dur = s.duration || s.current.duration
    if (pos < 0 && s.orderPos > 0) {
      const prevT = s.playlist[s.order[s.orderPos - 1]]
      get().jumpTo(s.orderPos - 1, Math.max(0, prevT.duration + pos))
    } else if (pos > dur && s.orderPos < s.order.length - 1) {
      get().jumpTo(s.orderPos + 1, pos - dur)
    } else {
      engine.seek(Math.max(0, Math.min(pos, dur - 500)))
    }
  },

  seekBook: (position) => {
    const s = get()
    let acc = 0
    for (let i = 0; i < s.order.length; i++) {
      const t = s.playlist[s.order[i]]
      if (position < acc + t.duration || i === s.order.length - 1) {
        const offset = Math.max(0, position - acc)
        if (i === s.orderPos) engine.seek(offset)
        else get().jumpTo(i, offset)
        return
      }
      acc += t.duration
    }
  },

  peek: () => {
    const s = get()
    return resolveNext({
      requests: s.book ? [] : (hostRequests() ?? s.localRequests),
      playlist: s.playlist,
      order: s.order,
      orderPos: s.orderPos,
      repeat: s.repeat,
      current: s.current,
    })
  },

  listenAlong: (item, title, atMs, play) => {
    set({ playlist: [item], order: [0], orderPos: 0, contextTitle: title, current: { ...item }, shuffle: false, repeat: 'off', djMode: false, book: null, playlistId: null })
    applyEngineMode()
    if (play) void engine.playNow({ ...item }, atMs)
    else engine.cue({ ...item }, atMs)
  },

  playList: (tracks, start = 0, title = '', opts = {}) => {
    if (!tracks.length || blockedInRoom()) return
    const shuffle = opts.shuffle ?? get().shuffle
    const order = shuffle ? shuffledOrder(tracks.length, start) : tracks.map((_, i) => i)
    const orderPos = shuffle ? 0 : start
    const item = { ...tracks[order[orderPos]] }
    set({ playlist: tracks, order, orderPos, contextTitle: title, current: item, shuffle, djMode: opts.dj || get().djMode, book: null, playlistId: opts.playlistId ?? null })
    applyEngineMode()
    openPlayer()
    void engine.playNow(item)
    // DJ is a sticky top-bar switch: a new album/single gets topped up straight away
    void topUpDj()
  },

  playTrack: (t) => {
    // Playing a single track from search starts a station-less one-track context
    // with DJ mode taking over afterwards if it's on.
    get().playList([t], 0, t.album || t.title)
  },

  addNext: (t) => {
    const room = useRoom.getState()
    const hosted = hostedRoom(room)
    if (hosted) {
      room.request(hosted.code, t)
    } else {
      const req: QueueRequest = { id: crypto.randomUUID(), track: t, requestedBy: room.me ?? { username: 'You' }, voters: [], createdAt: Date.now() }
      set((s) => ({ localRequests: [...s.localRequests, req] }))
      toast(`Up next: ${t.title}`, 'success')
    }
    engine.invalidateNext()
  },

  removeLocal: (id) => {
    set((s) => ({ localRequests: s.localRequests.filter((r) => r.id !== id) }))
    engine.invalidateNext()
  },

  removeUpcoming: (pos) => {
    set((s) => {
      if (pos === s.orderPos || pos < 0 || pos >= s.order.length) return s
      return { order: s.order.filter((_, i) => i !== pos), orderPos: pos < s.orderPos ? s.orderPos - 1 : s.orderPos }
    })
    engine.invalidateNext()
  },

  clearQueue: () => {
    const room = useRoom.getState()
    for (const r of hostedRoom(room)?.requests ?? []) room.remove(r.id)
    // Keep what's already played (so Previous still works); nothing after the current song
    set((s) => ({ localRequests: [], order: s.order.slice(0, s.orderPos + 1), repeat: s.repeat === 'all' ? 'off' : s.repeat }))
    engine.invalidateNext()
  },

  toggle: () => {
    const st = get()
    if (st.follow) return st.follow.toggle()
    if (st.book && !st.playing && st.current && lastPausedAt) {
      const pausedAt = lastPausedAt
      const bookId = st.book.book.id
      const before = engine.positionMs
      // Paused a while: you may have listened elsewhere (the Audiobookshelf app, another device). Start right away
      // (iOS needs the tap to start audio), then check the server and jump if it has a newer, different spot.
      if (Date.now() - pausedAt > 2 * 60_000) {
        void Api.book(bookId)
          .then((d) => {
            const p = d.book.progress
            const now = get()
            if (!p || p.finished || now.book?.book.id !== bookId || p.updatedAt <= pausedAt || Math.abs(p.position - before) < 5000) return
            if (now.current?.id === p.trackId) engine.seek(p.offset)
            else now.startBook(d, { trackId: p.trackId, offset: p.offset }, true)
            toast('Picked up where you left off on another device', 'info')
          })
          .catch(() => {})
      }
      // Smart rewind: the longer you were away, the more context you get back
      const away = Date.now() - pausedAt
      const back = away > 30 * 60_000 ? 30 : away > 5 * 60_000 ? 15 : away > 30_000 ? 5 : 0
      if (back) engine.seek(Math.max(0, engine.positionMs - back * 1000))
    }
    if (!get().current) {
      const s = get()
      if (s.playlist.length) s.playList(s.playlist, 0, s.contextTitle)
      return
    }
    void engine.toggle()
  },

  next: () => {
    if (hostOnly(get())) return
    const n = get().peek()
    if (!n) return engine.pause() // past the end, nothing left
    void engine.skipTo(n.item)
  },

  prev: () => {
    if (hostOnly(get())) return
    const s = get()
    const pos = s.orderPos - 1
    if (s.position > 4000 || !s.current || !s.playlist[s.order[pos]]) return engine.seek(0)
    get().jumpTo(pos)
  },

  jumpTo: (pos, offset = 0) => {
    const s = get()
    const t = s.playlist[s.order[pos]]
    if (!t) return
    const item = { ...t, thumb: t.thumb ?? s.book?.book.thumb }
    set({ orderPos: pos, current: item })
    void engine.playNow(item, offset)
  },

  seek: (ms) => {
    if (!hostOnly(get())) engine.seek(ms)
  },

  toggleShuffle: () => {
    if (hostOnly(get())) return
    const s = get()
    // Only what's still to come from the playlist itself: DJ picks stay after it, a journey stays next
    set({ shuffle: !s.shuffle, order: reorderUpcoming(s.playlist, s.order, s.orderPos, !s.shuffle) })
    engine.invalidateNext()
  },

  cycleRepeat: () => {
    if (hostOnly(get())) return
    set((s) => ({ repeat: s.repeat === 'off' ? 'all' : s.repeat === 'all' ? 'one' : 'off' }))
    engine.invalidateNext()
  },

  setDj: (on) => {
    set({ djMode: on })
    if (on) void topUpDj()
  },

  journeyTo: async (dest) => {
    if (blockedInRoom() || hostOnly(get())) return
    const from = get().current
    if (!from || get().book) return get().playTrack(dest)
    if (from.id === dest.id) return
    toast(`Finding a way to ${dest.title}…`, 'info')
    const path = await Api.journey(from.id, dest.id).catch(() => ({ tracks: [] as Track[], total: 0 }))
    // Read fresh: the queue may have changed in the second or two Plex took
    const s = get()
    const tracks = (path.tracks.length ? path.tracks : [dest]).map((t) => ({ ...t, via: 'journey' as const }))
    // Right after the song playing, ahead of the rest of the playlist (your Play Next picks and requests still go first)
    const start = s.playlist.length
    const added = tracks.map((_, i) => start + i)
    set({
      playlist: [...s.playlist, ...tracks],
      order: [...s.order.slice(0, s.orderPos + 1), ...added, ...s.order.slice(s.orderPos + 1)],
    })
    engine.invalidateNext()
    const mins = Math.round(tracks.reduce((sum, t) => sum + (t.duration ?? 0), 0) / 60000)
    if (path.tracks.length) toast(`Journey to ${dest.title}: ${tracks.length - 1} songs on the way, about ${mins} min`, 'success')
    else toast(`No sonic path to ${dest.title}: it plays next`, 'info')
  },

  startStation: async (seed) => {
    try {
      const sim = await Api.similar(seed.id, 30)
      get().playList([seed, ...sim.tracks], 0, `DJ Station · ${seed.title}`, { shuffle: false, dj: true })
      toast(sim.source === 'sonic' ? 'DJ Mode · Plex Sonic Analysis' : 'DJ Mode · metadata similarity (library not sonically analysed)', 'success')
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  },
}))

// ---------- DJ mode: keep the playlist topped up with sonic neighbours ----------
let djBusy = false
async function topUpDj() {
  const s = usePlayer.getState()
  // Repeat-all loops the playlist, so it never runs out for DJ to carry on from
  if (!s.djMode || s.book || djBusy || !s.current || s.repeat === 'all') return
  if (s.order.length - s.orderPos > 4) return
  djBusy = true
  try {
    const sim = await Api.similar(s.current.id, 20)
    const have = new Set(usePlayer.getState().playlist.map((t) => t.id))
    const recentArtists = usePlayer.getState().playlist.slice(-4).map((t) => t.artist)
    const fresh = sim.tracks
      .filter((t) => !have.has(t.id))
      .sort((a, b) => Number(recentArtists.includes(a.artist)) - Number(recentArtists.includes(b.artist)))
      .slice(0, 10)
      .map((t) => ({ ...t, via: 'dj' as const }))
    if (fresh.length) {
      usePlayer.setState((p) => {
        const start = p.playlist.length
        return {
          playlist: [...p.playlist, ...fresh],
          order: [...p.order, ...fresh.map((_, i) => start + i)],
        }
      })
      engine.invalidateNext()
    }
  } catch {
    // try again on the next advance
  } finally {
    djBusy = false
  }
}

// ---------- ReplayGain / loudness normalisation ----------
const gainCache = new Map<string, { gain?: number; albumGain?: number; peak?: number }>()
async function gainFor(item: QueueItem): Promise<number> {
  const mode = useSettings.getState().normalization
  if (mode === 'off') return 1
  let g = gainCache.get(item.id)
  if (!g) {
    g = await Api.track(item.id).catch(() => ({}))
    gainCache.set(item.id, g)
  }
  const db = mode === 'album' ? (g.albumGain ?? g.gain) : g.gain
  if (db === undefined) return 1
  let lin = 10 ** (db / 20)
  if (g.peak && g.peak > 0) lin = Math.min(lin, 1 / g.peak) // never clip
  return Math.max(0.05, Math.min(lin, 4))
}

// ---------- wire the engine to the store ----------
let scrobbled: string | null = null
engine.setCallbacks({
  peekNext: () => usePlayer.getState().peek()?.item ?? null,
  getGain: gainFor,
  getMix: (item) => Api.mixPoints(item.id).then((r) => r.mix),
  onAdvance: (item) => {
    const s = usePlayer.getState()
    const n = s.peek()
    if (item.requestId) {
      const room = useRoom.getState()
      if (hostedRoom(room)) room.send({ t: 'host-consume', requestId: item.requestId })
      else usePlayer.setState({ localRequests: s.localRequests.filter((r) => r.id !== item.requestId) })
      usePlayer.setState({ current: item })
    } else if (n && n.kind === 'playlist' && n.item.id === item.id) {
      usePlayer.setState({ current: item, orderPos: n.orderPos })
    } else {
      usePlayer.setState({ current: item })
    }
    void topUpDj()
  },
  onEnd: () => {
    usePlayer.setState({ playing: false })
    if (usePlayer.getState().book) window.dispatchEvent(new Event(BOOK_ENDED))
  },
  onState: (st) => {
    const cur = usePlayer.getState().current
    if (st.playing === false && usePlayer.getState().playing) lastPausedAt = Date.now()
    if (st.playing) lastPausedAt = 0
    if (!usePlayer.getState().book && cur && st.duration > 0 && st.position / st.duration > 0.9 && scrobbled !== cur.id) {
      scrobbled = cur.id
      void Api.history({ ...cur, requestedBy: cur.requestedBy?.username } as Track & { requestedBy?: string }).catch(() => {})
    }
    usePlayer.setState(st)
  },
  onError: (m) => toast(m, 'error'),
})

// Room queue changes can change what plays next → re-prepare the idle deck
useRoom.subscribe((s, p) => {
  if (s.room?.requests !== p.room?.requests) engine.invalidateNext()
})

// Hosting: the room voted a song out. Only act if it's still the one playing, or still coming up.
window.addEventListener(ROOM_SKIP, (e) => {
  const target = (e as CustomEvent<SkipTarget>).detail
  const s = usePlayer.getState()
  if (target.startsWith('now:')) {
    if (s.current?.id === target.slice(4)) s.next()
  } else if (target.startsWith('up:')) removeUpcomingTrack(target.slice(3))
})

/** Take a playlist song out of what's coming up (the host's own × or a co-host's, or the room's vote). */
export function removeUpcomingTrack(trackId: string) {
  const s = usePlayer.getState()
  const pos = upcomingPos(s.playlist, s.order, s.orderPos, trackId, s.repeat)
  if (pos >= 0) s.removeUpcoming(pos)
}

// Hosting: a co-host pressed play/pause, skip or remove; this device's player does it
window.addEventListener(ROOM_CONTROL, (e) => {
  const { action, trackId } = (e as CustomEvent<{ action: RoomControl; trackId?: string }>).detail
  const s = usePlayer.getState()
  if (!hostedRoom(useRoom.getState())) return
  if (action === 'toggle') s.toggle()
  else if (action === 'next') s.next()
  else if (action === 'remove-upcoming' && trackId) removeUpcomingTrack(trackId)
})

// Settings → engine
let lastPausedAt = 0
// The audio engine's player choice follows what's loaded: audiobooks vs songs
usePlayer.subscribe((s, p) => {
  if (s.book !== p.book) engine.bookMode = !!s.book
})
function applyEngineMode() {
  const st = useSettings.getState()
  const p = usePlayer.getState()
  engine.crossfade = p.book ? 0 : st.crossfade
  engine.smartFade = st.smartFade
  engine.setRate(p.book ? bookSpeedFor(p.book.book.id, p.book.book.progress?.speed) : 1)
}
const applySettings = (st = useSettings.getState(), prev?: ReturnType<typeof useSettings.getState>) => {
  if (!prev || st.volume !== prev.volume) engine.setVolume(st.volume)
  if (!prev || st.eqEnabled !== prev.eqEnabled || st.eq !== prev.eq) engine.setEq(st.eqEnabled, st.eq)
  if (!prev || st.voiceBoost !== prev.voiceBoost) engine.setVoiceBoost(st.voiceBoost)
  if (!prev || st.voiceBoostLevel !== prev.voiceBoostLevel) engine.setVoiceLevel(st.voiceBoostLevel)
  if (!prev || st.crossfade !== prev.crossfade || st.smartFade !== prev.smartFade || st.bookSpeeds !== prev.bookSpeeds || st.bookSpeed !== prev.bookSpeed) applyEngineMode()
}
applySettings()
useSettings.subscribe((st, prev) => applySettings(st, prev))

// ---------- host → room sync ----------
let lastSent = 0
let lastKey = ''
/** What's coming up, worked out again only when the queue changes: position updates arrive 10 times a second */
let aheadFor = { playlist: [] as Track[], order: [] as number[], orderPos: -1, repeat: 'off' as Repeat, ahead: [] as ReturnType<typeof upcomingFromPlaylist> }
let lastPos = 0
usePlayer.subscribe((s) => {
  const room = useRoom.getState()
  if (room.role !== 'host' || !room.room) return
  // Any change to what's coming up (skip, swipe-remove, Clear, shuffle, repeat) re-sends straight away, so
  // guests' "then the playlist continues" never lags behind the host
  if (s.playlist !== aheadFor.playlist || s.order !== aheadFor.order || s.orderPos !== aheadFor.orderPos || s.repeat !== aheadFor.repeat) {
    aheadFor = { playlist: s.playlist, order: s.order, orderPos: s.orderPos, repeat: s.repeat, ahead: upcomingFromPlaylist(s.playlist, s.order, s.orderPos, 10, s.repeat) }
  }
  const { ahead } = aheadFor
  const key = `${s.current?.id}|${s.playing}|${s.orderPos}|${s.repeat}|${ahead.map((t) => t.id).join(',')}`
  const now = Date.now()
  // A seek shows up as the position jumping away from where steady playback would be
  const expected = lastPos + (s.playing ? now - lastSent : 0)
  const seeked = Math.abs(s.position - expected) > 2500
  if (key === lastKey && !seeked && now - lastSent < 5000) return
  lastKey = key
  lastSent = now
  lastPos = s.position
  if (s.book) {
    room.send({ t: 'host-now', nowPlaying: null, paused: true, position: 0, upcoming: [] })
    return
  }
  room.send({
    t: 'host-now',
    nowPlaying: s.current,
    paused: !s.playing,
    position: s.position,
    upcoming: ahead,
  })
})
useRoom.subscribe((s, p) => {
  if (s.role === 'host' && s.room && (!p.room || p.role !== 'host')) lastKey = '' // resend on (re)host
})

// ---------- Media Session (lock screen / steering wheel controls) ----------
// Pictures for the car's media card, kept as data: URLs (it can't fetch our links). The next song's is fetched ahead,
// so a track change sets title + picture in ONE update: the car seems to read the artwork once, when a track starts.
const artCache = new Map<string, Promise<string | null>>()
function artDataUrl(url: string): Promise<string | null> {
  let p = artCache.get(url)
  if (!p) {
    p = fetchDataUrl(url)
    artCache.set(url, p)
    if (artCache.size > 24) artCache.delete(artCache.keys().next().value as string)
  }
  return p
}
async function fetchDataUrl(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { credentials: 'same-origin' })
    if (!r.ok) return null
    const blob = await r.blob()
    return await new Promise((res) => {
      const fr = new FileReader()
      fr.onload = () => res(typeof fr.result === 'string' ? fr.result : null)
      fr.onerror = () => res(null)
      fr.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

/** Log the first few media-key presses from the car, to confirm they arrive */
let keyLogs = 0
const fromCar = (action: string, ignored = false) =>
  keyLogs++ < 30 && diag('media-key', { action, ignored, hidden: document.hidden, playing: usePlayer.getState().playing })

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession
  // Explicit play/pause (a car or headset may send "pause" when we're already paused)
  ms.setActionHandler('play', () => {
    fromCar('play')
    if (!usePlayer.getState().playing) usePlayer.getState().toggle()
  })
  ms.setActionHandler('pause', () => {
    if (carCardNudging()) return void fromCar('pause', true)
    fromCar('pause')
    if (usePlayer.getState().playing) usePlayer.getState().toggle()
  })
  try {
    ms.setActionHandler('stop', () => {
      if (carCardNudging()) return void fromCar('stop', true)
      fromCar('stop')
      if (usePlayer.getState().playing) usePlayer.getState().toggle()
    })
  } catch {}
  ms.setActionHandler('nexttrack', () => {
    fromCar('next')
    usePlayer.getState().next()
  })
  ms.setActionHandler('previoustrack', () => {
    fromCar('previous')
    usePlayer.getState().prev()
  })
  try {
    ms.setActionHandler('seekbackward', (d) => usePlayer.getState().skipBy(-(d.seekOffset ?? 15)))
    ms.setActionHandler('seekforward', (d) => usePlayer.getState().skipBy(d.seekOffset ?? 30))
  } catch {}
  try {
    ms.setActionHandler('seekto', (d) => d.seekTime !== undefined && usePlayer.getState().seek(d.seekTime * 1000))
  } catch {}
  // Position state: lets lock screens, cars (Tesla's media widget) and headsets show progress/scrub
  let posSentAt = 0
  let posSent = 0
  usePlayer.subscribe((s, p) => {
    if (!s.current || !s.duration || !ms.setPositionState) return
    const now = Date.now()
    const jumped = Math.abs(s.position - (posSent + (s.playing ? now - posSentAt : 0))) > 2000
    // The car counts on from the last report; iPhones (and CarPlay) don't, so they get it every second
    const every = engine.carMode ? 10_000 : 1_000
    if (s.current.id === p.current?.id && s.playing === p.playing && !jumped && now - posSentAt < every) return
    posSentAt = now
    posSent = s.position
    try {
      ms.setPositionState({ duration: s.duration / 1000, position: Math.min(s.position, s.duration) / 1000, playbackRate: engine.rate || 1 })
    } catch {}
  })
  // The car: does the page keep running while the browser is down? (it can't be tested off the car)
  if (engine.carMode) {
    const report = (event: string) => {
      const s = usePlayer.getState()
      diag(event, { hidden: document.hidden, playing: s.playing, position: Math.round(s.position / 1000), title: s.current?.title, audio: engine.ctx?.state, card: carCardPlaying() })
    }
    document.addEventListener('visibilitychange', () => report('visibility'))
    setInterval(() => document.hidden && report('hidden-tick'), 20_000)
  }
  // Books already play from a media element, so the card has one to follow
  const updateCarCard = () => {
    const s = usePlayer.getState()
    setCarCard(engine.carMode && useSettings.getState().carDisplay === 'art' && !s.book && s.playing)
  }
  useSettings.subscribe(updateCarCard)
  let lastId = ''
  usePlayer.subscribe((s) => {
    // Re-sent on every update, not just on change: the car card's brief pause at each song change can leave the car
    // believing playback stopped, and in the car this steady reminder was part of the build where song changes played
    // cleanly (trimmed in 061533c, and the dropouts came back).
    ms.playbackState = s.playing ? 'playing' : 'paused'
    // Every update, as setCarCard does nothing when unchanged: the car can be recognized after the music started,
    // and checking only on play/pause then left the silent element off, so the car card (and the lights that follow it) stopped changing with each cover
    updateCarCard()
    if (s.current && s.current.id !== lastId) {
      const id = s.current.id
      lastId = id
      const isBook = !!s.book
      const thumb = isBook ? null : s.current.thumb
      const art = isBook ? (offlineCover(s.book!.book.id) ?? bookCoverUrl(s.book!.book.id, 512, s.book!.book.coverV)) : artUrl(thumb ?? undefined, 512)
      const meta = {
        title: isBook ? s.book!.book.title : s.current.title,
        artist: isBook ? s.book!.book.author : s.current.artist,
        album: isBook ? s.current.title : s.current.album,
      }
      // The car's media card (and other OS widgets) fetch artwork outside the page, without our login cookie, so
      // a link to /api/art is refused: hand them the picture itself, as a data: URL — ready at once if prefetched.
      const set = (src: string | null) => {
        if (lastId !== id) return
        carCardNewTrack()
        ms.metadata = new MediaMetadata({ ...meta, artwork: src ? [{ src, sizes: '512x512', type: 'image/jpeg' }] : [] })
        if (engine.carMode) diag('art', { title: meta.title, kind: src ? src.slice(0, 22) : 'none', chars: src?.length ?? 0, card: carCardPlaying() })
      }
      if (!art) set(null)
      else {
        let done = false
        void artDataUrl(art).then((data) => {
          done = true
          set(data ?? art)
        })
        // Not cached (first song): show the title now, the picture follows
        setTimeout(() => !done && set(null), 0)
      }
      // Get the next song's picture ready
      const next = usePlayer.getState().peek()
      const nextArt = !isBook && next ? artUrl(next.item.thumb, 512) : null
      if (nextArt) void artDataUrl(nextArt)
    }
  })
}

let restored = false
/** On launch: bring back whatever was playing (on any device), paused at the same spot. */
export async function restorePlayer() {
  if (restored || usePlayer.getState().current) return
  restored = true
  let snap = await Api.playerState().catch(() => null)
  // This device listened since (offline, or its saves haven't gone out yet): carry on from here
  const local = latestLocalProgress()
  if (local && !local.progress.finished && (!snap || local.progress.updatedAt > snap.updatedAt)) {
    snap = { mode: 'book', bookId: local.bookId, trackId: local.progress.trackId, offset: local.progress.offset, updatedAt: local.progress.updatedAt }
  }
  if (!snap || usePlayer.getState().current) return
  if (snap.mode === 'book' && snap.bookId) {
    const detail = await loadBook(snap.bookId).catch(() => null)
    if (!detail || usePlayer.getState().current) return
    const prog = detail.book.progress
    const { useBook } = await import('./book')
    useBook.setState({ bookmarks: detail.bookmarks, speed: bookSpeedFor(detail.book.id, prog?.speed) })
    usePlayer.getState().startBook(detail, prog && !prog.finished ? { trackId: prog.trackId, offset: prog.offset } : { trackId: snap.trackId, offset: snap.offset }, false)
    return
  }
  const playlist = snap.playlist ?? []
  const order = snap.order?.length === playlist.length ? snap.order : playlist.map((_, i) => i)
  const current = snap.current ?? playlist.find((t) => t.id === snap.trackId)
  if (!current) return
  usePlayer.setState({
    book: null,
    playlist,
    order,
    orderPos: snap.orderPos ?? 0,
    contextTitle: snap.contextTitle ?? '',
    playlistId: snap.playlistId ?? null,
    shuffle: !!snap.shuffle,
    repeat: snap.repeat ?? 'off',
    djMode: !!snap.djMode,
    current,
  })
  applyEngineMode()
  engine.cue(current, snap.offset)
}
