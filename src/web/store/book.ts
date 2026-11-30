// Audiobook player features layered on the shared player: speed, sleep timer,
// chapters, bookmarks, and progress sync (server + Plex).
import { create } from 'zustand'
import type { Bookmark, BookDetail, Chapter } from '@/shared/types'
import { engine } from '../audio/engine'
import { rememberProgress, saveLocalBookmarks } from '../offline/downloads'
import { drop, enqueue, flushOnExit, pendingEntry, updateEntry } from '../offline/outbox'
import { usePlayer } from './player'
import { bookSpeedFor, useSettings } from './settings'
import { toast } from './toast'

export const SPEEDS = [0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.35, 1.5, 1.75, 2, 2.25, 2.5, 3]
export type Sleep = { kind: 'off' } | { kind: 'time'; until: number } | { kind: 'chapter'; chapter: number }

interface BookStore {
  bookmarks: Bookmark[]
  sleep: Sleep
  speed: number
  setSpeed: (r: number) => void
  setSleep: (s: 'off' | 'chapter' | number) => void
  addBookmark: (note?: string) => Promise<Bookmark | null>
  editBookmark: (id: string, note: string) => void
  removeBookmark: (id: string) => void
  open: (detail: BookDetail, opts?: { fromStart?: boolean }) => void
  /** Start a book that isn't playing at a saved spot */
  openAt: (detail: BookDetail, position: number) => void
  jumpToBookmark: (b: Bookmark) => void
  nextChapter: () => void
  prevChapter: () => void
  goToChapter: (c: Chapter) => void
}

/** Position within the whole book (ms) for the current track + offset. */
export function bookPosition(trackId?: string, offset = engine.positionMs): number {
  const p = usePlayer.getState()
  if (!p.book) return 0
  let acc = 0
  for (const t of p.book.tracks) {
    if (t.id === (trackId ?? p.current?.id)) return acc + offset
    acc += t.duration
  }
  return acc
}

/** The chapter a position in the book falls in. */
export const chapterAt = (chapters: Chapter[], position: number) => chapters.filter((c) => c.bookStart <= position).pop()

export function currentChapter(): Chapter | null {
  const p = usePlayer.getState()
  if (!p.book || !p.current) return null
  return chapterAt(p.book.chapters, bookPosition() + 250) ?? p.book.chapters[0] ?? null
}

/** The chapter playing now. Re-renders on a chapter change, not on every position update. */
export const useCurrentChapter = () => usePlayer(() => currentChapter())

export const useBook = create<BookStore>((set, get) => ({
  bookmarks: [],
  sleep: { kind: 'off' },
  speed: 1,

  setSpeed: (r) => {
    const p = usePlayer.getState()
    const s = useSettings.getState()
    if (p.book) s.set({ bookSpeeds: { ...s.bookSpeeds, [p.book.book.id]: r } })
    else s.set({ bookSpeed: r })
    engine.setRate(r)
    set({ speed: r })
  },

  setSleep: (v) => {
    if (v === 'off') set({ sleep: { kind: 'off' } })
    else if (v === 'chapter') {
      const c = currentChapter()
      set({ sleep: { kind: 'chapter', chapter: c?.index ?? 0 } })
      toast('Sleep at the end of this chapter', 'info')
    } else {
      set({ sleep: { kind: 'time', until: Date.now() + v * 60_000 } })
      toast(`Sleep timer: ${v} min`, 'info')
    }
  },

  openAt: (detail, position) => {
    get().open({ ...detail, book: { ...detail.book, progress: undefined } }, { fromStart: true })
    setTimeout(() => usePlayer.getState().seekBook(position), 400)
  },
  open: (detail, opts = {}) => {
    // startBook applies the rate (applyEngineMode → bookSpeedFor)
    set({ bookmarks: detail.bookmarks, speed: bookSpeedFor(detail.book.id, detail.book.progress?.speed) })
    const prog = detail.book.progress
    const at = !opts.fromStart && prog && !prog.finished ? { trackId: prog.trackId, offset: prog.offset } : undefined
    usePlayer.getState().startBook(detail, at)
  },

  addBookmark: async (note = '') => {
    const p = usePlayer.getState()
    if (!p.book || !p.current) return null
    const offset = engine.positionMs
    // Made here, id and all, so it works with no signal: the outbox sends it when it can
    const bm: Bookmark = { id: crypto.randomUUID(), bookId: p.book.book.id, trackId: p.current.id, offset: Math.round(offset), position: Math.round(bookPosition(p.current.id, offset)), note, createdAt: Date.now() }
    set((s) => ({ bookmarks: [...s.bookmarks, bm].sort((a, b) => a.position - b.position) }))
    enqueue({ key: `bm:${bm.id}`, path: `/books/${bm.bookId}/bookmarks`, method: 'POST', body: bm })
    return bm
  },
  editBookmark: (id, note) => {
    set((s) => ({ bookmarks: s.bookmarks.map((b) => (b.id === id ? { ...b, note } : b)) }))
    sendBookmarkNote(id, note)
  },
  removeBookmark: (id) => {
    set((s) => ({ bookmarks: s.bookmarks.filter((b) => b.id !== id) }))
    sendBookmarkDelete(id)
  },
  jumpToBookmark: (b) => usePlayer.getState().seekBook(b.position),

  goToChapter: (c) => usePlayer.getState().seekBook(c.bookStart),
  nextChapter: () => {
    const p = usePlayer.getState()
    const c = currentChapter()
    const next = p.book?.chapters[(c?.index ?? -1) + 1]
    if (next) get().goToChapter(next)
  },
  prevChapter: () => {
    const p = usePlayer.getState()
    const c = currentChapter()
    if (!c || !p.book) return
    // Like a CD player: restart this chapter unless we're within its first few seconds
    const into = bookPosition() - c.bookStart
    const target = into > 4000 ? c : (p.book.chapters[c.index - 1] ?? c)
    get().goToChapter(target)
  },
}))

// ---------- bookmark changes (queued: they go out when there's signal) ----------
export function sendBookmarkNote(id: string, note: string) {
  // Not sent yet: change what will be
  if (pendingEntry(`bm:${id}`)) return updateEntry(`bm:${id}`, (e) => ({ ...e, body: { ...(e.body as Bookmark), note } }))
  enqueue({ key: `bmnote:${id}`, path: `/bookmarks/${id}`, method: 'PATCH', body: { note } })
}
export function sendBookmarkDelete(id: string) {
  drop(`bmnote:${id}`)
  if (pendingEntry(`bm:${id}`)) return drop(`bm:${id}`)
  enqueue({ key: `bmdel:${id}`, path: `/bookmarks/${id}`, method: 'DELETE' })
}

// A downloaded book's saved copy keeps its bookmarks current, for opening it offline
useBook.subscribe((s, prev) => {
  const id = usePlayer.getState().book?.book.id
  if (id && s.bookmarks !== prev.bookmarks) saveLocalBookmarks(id, s.bookmarks)
})

// ---------- progress ----------
/**
 * Save the loaded book's resume point (the server also records it as "last played"). When to save lives in
 * persist.ts. It's remembered on this device and queued, so a save with no signal goes out once there is.
 */
export async function saveBookProgress(finished?: boolean, keepalive = false) {
  const p = usePlayer.getState()
  if (!p.book || !p.current || !engine.hasPlayed) return
  const offset = Math.round(engine.positionMs)
  const bookId = p.book.book.id
  const at = Date.now()
  const body = {
    trackId: p.current.id,
    offset,
    position: Math.round(bookPosition(p.current.id, offset)),
    duration: p.book.duration,
    finished,
    speed: useBook.getState().speed,
    device: navigator.userAgent.slice(0, 60),
    at,
  }
  rememberProgress(bookId, { trackId: body.trackId, offset, position: body.position, duration: body.duration, finished: !!finished, updatedAt: at, speed: body.speed })
  enqueue({ key: `progress:${bookId}`, path: `/books/${bookId}/progress`, method: 'POST', body }, !keepalive)
  if (keepalive) flushOnExit()
}

// ---------- sleep timer ----------
let fading = false
setInterval(() => {
  const { sleep } = useBook.getState()
  const p = usePlayer.getState()
  if (sleep.kind === 'off' || !p.playing || fading) return
  const fire = () => {
    fading = true
    useBook.setState({ sleep: { kind: 'off' } })
    void engine.fadeOutAndPause(sleep.kind === 'chapter' ? 1.5 : 10).finally(() => {
      fading = false
    })
  }
  if (sleep.kind === 'time' && Date.now() >= sleep.until) fire()
  if (sleep.kind === 'chapter') {
    const c = currentChapter()
    if (c && c.index !== sleep.chapter) {
      // We just crossed into the next chapter: back up to its start so nothing is missed
      usePlayer.getState().seekBook(c.bookStart)
      fire()
    }
  }
}, 500)

