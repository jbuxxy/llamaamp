// Audiobooks on the device, for listening with no signal.
//
//   audio    OPFS  books/<bookId>/<trackId>   (written by worker.ts, resumable)
//   details  IndexedDB  book:<bookId> (BookDetail), cover:<bookId> (Blob)
//   index    localStorage  llamaamp:downloads (this store), small enough to read synchronously
//
// The player asks offlineSrc(trackId) before streaming: a downloaded part plays from a File-backed blob URL,
// so seeking works and nothing is held in memory. Downloads run one file at a time while the app is open
// (no browser lets a web app download in the background), keeping the screen on meanwhile.
import { create } from 'zustand'
import type { BookDetail, BookProgress, Bookmark } from '@/shared/types'
import { Api } from '../lib/api'
import { bookCoverUrl } from '../lib/format'
import { streamUrl } from '../audio/streamUrl'
import { toast } from '../store/toast'
import { kvDel, kvGet, kvSet } from './kv'
import { isNetworkError, markOnline, onReconnect, useNet } from './net'
import { pendingEntry } from './outbox'

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error'

export interface Download {
  bookId: string
  title: string
  author: string
  status: DownloadStatus
  /** Parts in play order */
  trackIds: string[]
  done: string[]
  /** Bytes per part: final size when done, else the size the server reported (0 = unknown yet) */
  sizes: Record<string, number>
  /** Bytes of the part being written right now */
  partial: number
  /** Lost the connection: retrying on its own */
  waiting?: boolean
  error?: string
  addedAt: number
}

interface DownloadsState {
  items: Record<string, Download>
  /** Browser storage: used and allowed bytes for this site */
  storage: { usage: number; quota: number } | null
  /** The browser promised not to clear our storage under pressure */
  persisted: boolean | null
}

const INDEX = 'llamaamp:downloads'
const loadIndex = (): Record<string, Download> => {
  try {
    return JSON.parse(localStorage.getItem(INDEX) ?? '{}') as Record<string, Download>
  } catch {
    return {}
  }
}

export const useDownloads = create<DownloadsState>(() => ({ items: loadIndex(), storage: null, persisted: null }))
useDownloads.subscribe((s, p) => {
  if (s.items !== p.items) localStorage.setItem(INDEX, JSON.stringify(s.items))
})

const patch = (bookId: string, fn: (d: Download) => Partial<Download>) =>
  useDownloads.setState((s) => (s.items[bookId] ? { items: { ...s.items, [bookId]: { ...s.items[bookId], ...fn(s.items[bookId]) } } } : s))

export const downloadedBytes = (d: Download) => d.done.reduce((n, id) => n + (d.sizes[id] ?? 0), 0) + (d.status === 'downloading' ? d.partial : 0)
/** Total size, when the server told us every part's size */
export const totalBytes = (d: Download) => (d.trackIds.every((id) => d.sizes[id]) ? d.trackIds.reduce((n, id) => n + d.sizes[id], 0) : 0)
export const isDownloaded = (bookId: string) => useDownloads.getState().items[bookId]?.status === 'done'

// ---------- playback sources ----------
const urls = new Map<string, string>()
const covers = new Map<string, string>()

/** A downloaded part's blob URL, or undefined to stream it. */
export const offlineSrc = (trackId: string) => urls.get(trackId)
export const offlineCover = (bookId: string) => covers.get(bookId)

async function bookDir(bookId: string, create = false) {
  const root = await navigator.storage.getDirectory()
  return (await root.getDirectoryHandle('books', { create })).getDirectoryHandle(bookId, { create })
}

/** Make a finished book playable (blob URLs over its files). A file the browser has since cleared marks it failed. */
async function mount(d: Download) {
  try {
    const dir = await bookDir(d.bookId)
    for (const id of d.trackIds) {
      if (urls.has(id)) continue
      const f = await (await dir.getFileHandle(id)).getFile()
      if (f.size === 0) throw new Error('empty')
      urls.set(id, URL.createObjectURL(f))
    }
  } catch {
    unmount(d)
    patch(d.bookId, () => ({ status: 'error', error: 'The browser cleared this download. Download it again.', done: [] }))
  }
  const cover = await kvGet<Blob>(`cover:${d.bookId}`).catch(() => undefined)
  if (cover && !covers.has(d.bookId)) covers.set(d.bookId, URL.createObjectURL(cover))
}

function unmount(d: Download) {
  for (const id of d.trackIds) {
    const u = urls.get(id)
    if (u) URL.revokeObjectURL(u)
    urls.delete(id)
  }
  const c = covers.get(d.bookId)
  if (c) URL.revokeObjectURL(c)
  covers.delete(d.bookId)
}

const supported = typeof navigator.storage?.getDirectory === 'function' && typeof Worker !== 'undefined'
export const downloadsSupported = () => supported

/** Resolves once downloaded books are playable: the player waits for it before restoring a book. */
export const offlineReady: Promise<void> = (async () => {
  if (!supported) return
  for (const d of Object.values(useDownloads.getState().items)) if (d.status === 'done') await mount(d)
})()

// ---------- storage ----------
export async function refreshStorage() {
  const est = await navigator.storage?.estimate?.().catch(() => null)
  const persisted = await navigator.storage?.persisted?.().catch(() => null)
  useDownloads.setState({ storage: est ? { usage: est.usage ?? 0, quota: est.quota ?? 0 } : null, persisted: persisted ?? null })
}

// ---------- the queue ----------
let worker: Worker | null = null
let active: { bookId: string; trackId: string } | null = null
let retryTimer: ReturnType<typeof setTimeout> | undefined
let retries = 0

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (ev: MessageEvent<{ type: string; trackId: string; received?: number; total?: number; size?: number; message?: string; network?: boolean; aborted?: boolean }>) => {
    const m = ev.data
    const job = active
    if (!job || job.trackId !== m.trackId) return
    if (m.type === 'progress') {
      retries = 0
      markOnline(true)
      patch(job.bookId, (d) => ({ partial: m.received ?? 0, waiting: false, sizes: m.total ? { ...d.sizes, [job.trackId]: m.total } : d.sizes }))
      return
    }
    active = null
    if (m.type === 'done') {
      retries = 0
      patch(job.bookId, (d) => ({ done: [...d.done, job.trackId], sizes: { ...d.sizes, [job.trackId]: m.size ?? 0 }, partial: 0, waiting: false }))
      const d = useDownloads.getState().items[job.bookId]
      if (d && d.trackIds.every((id) => d.done.includes(id))) {
        patch(job.bookId, () => ({ status: 'done' }))
        void mount(useDownloads.getState().items[job.bookId]).then(refreshStorage)
        toast(`“${d.title}” is ready to play offline`, 'success')
      }
    } else if (m.aborted) {
      // paused or removed: whoever aborted set the status
    } else if (m.network) {
      markOnline(false)
      patch(job.bookId, () => ({ waiting: true }))
      // Back off (5 s … 2 min); a reconnect retries at once
      clearTimeout(retryTimer)
      retryTimer = setTimeout(pump, Math.min(120_000, 5000 * 2 ** retries++))
      return
    } else {
      patch(job.bookId, () => ({ status: 'error', error: m.message === 'HTTP 404' ? 'A part is no longer in Plex' : (m.message ?? 'Download failed'), partial: 0 }))
      if (/quota/i.test(m.message ?? '')) toast('Out of storage space on this device', 'error')
    }
    pump()
  }
  return worker
}

/** Start the next part of the first unfinished download, if nothing is running. */
function pump() {
  updateAwake()
  if (active || !supported) return
  const next = Object.values(useDownloads.getState().items)
    .filter((d) => d.status === 'downloading' || d.status === 'queued')
    .sort((a, b) => a.addedAt - b.addedAt)[0]
  if (!next) return updateAwake()
  const trackId = next.trackIds.find((id) => !next.done.includes(id))
  if (!trackId) {
    patch(next.bookId, () => ({ status: 'done' }))
    return pump()
  }
  patch(next.bookId, () => ({ status: 'downloading', error: undefined }))
  active = { bookId: next.bookId, trackId }
  void kvGet<BookDetail>(`book:${next.bookId}`).then((detail) => {
    const t = detail?.tracks.find((x) => x.id === trackId)
    getWorker().postMessage({ type: 'start', bookId: next.bookId, trackId, url: streamUrl(t ?? { id: trackId }) })
  })
  updateAwake()
}

/** A download is running or waiting its turn (wakelock.ts keeps the screen on meanwhile). */
export const useDownloading = create<{ on: boolean }>(() => ({ on: false }))
function updateAwake() {
  const on = Object.values(useDownloads.getState().items).some((d) => d.status === 'downloading' || d.status === 'queued')
  if (useDownloading.getState().on !== on) useDownloading.setState({ on })
}

onReconnect(() => {
  clearTimeout(retryTimer)
  retries = 0
  pump()
})

/** Save a book for offline listening. */
export async function downloadBook(detail: BookDetail) {
  if (!supported) return toast("This browser can't save books for offline listening", 'error')
  const id = detail.book.id
  const tracks = detail.tracks
  const sizes = Object.fromEntries(tracks.map((t) => [t.id, t.size ?? 0]))
  const total = tracks.every((t) => t.size) ? tracks.reduce((n, t) => n + (t.size ?? 0), 0) : 0
  await refreshStorage()
  const st = useDownloads.getState().storage
  if (total && st?.quota && total > st.quota - st.usage) {
    return toast(`Not enough space: this book needs ${fmtBytes(total)}, ${fmtBytes(Math.max(0, st.quota - st.usage))} is free`, 'error')
  }
  // Ask the browser to keep our files (installed apps usually get this)
  if (useDownloads.getState().persisted !== true) {
    const ok = await navigator.storage.persist?.().catch(() => false)
    useDownloads.setState({ persisted: !!ok })
  }
  await kvSet(`book:${id}`, detail)
  const cover = await fetch(bookCoverUrl(id, 600)).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
  if (cover) await kvSet(`cover:${id}`, cover)
  useDownloads.setState((s) => ({
    items: {
      ...s.items,
      [id]: { bookId: id, title: detail.book.title, author: detail.book.author, status: 'queued', trackIds: tracks.map((t) => t.id), done: [], sizes, partial: 0, addedAt: Date.now() },
    },
  }))
  toast('Downloading. Keep LlamaAmp open until it finishes.', 'info')
  pump()
}

export function pauseDownload(bookId: string) {
  patch(bookId, () => ({ status: 'paused', waiting: false }))
  if (active?.bookId === bookId) worker?.postMessage({ type: 'abort' })
  updateAwake()
}

export function resumeDownload(bookId: string) {
  patch(bookId, () => ({ status: 'queued', error: undefined }))
  pump()
}

export async function removeDownload(bookId: string) {
  const d = useDownloads.getState().items[bookId]
  if (!d) return
  if (active?.bookId === bookId) {
    worker?.postMessage({ type: 'abort' })
    active = null
  }
  unmount(d)
  useDownloads.setState((s) => {
    const { [bookId]: _, ...rest } = s.items
    return { items: rest }
  })
  // The worker may still hold the file open for a moment
  await new Promise((r) => setTimeout(r, 300))
  const root = await navigator.storage.getDirectory().catch(() => null)
  const books = await root?.getDirectoryHandle('books').catch(() => null)
  await books?.removeEntry(bookId, { recursive: true }).catch(() => {})
  await kvDel(`book:${bookId}`).catch(() => {})
  await kvDel(`cover:${bookId}`).catch(() => {})
  void refreshStorage()
  pump()
}

// ---------- offline-first book details ----------
const LOCAL = 'llamaamp:progress'
const localAll = (): Record<string, BookProgress> => {
  try {
    return JSON.parse(localStorage.getItem(LOCAL) ?? '{}') as Record<string, BookProgress>
  } catch {
    return {}
  }
}

/** Remember the spot on this device (what a book opened offline resumes from). */
export function rememberProgress(bookId: string, p: BookProgress) {
  localStorage.setItem(LOCAL, JSON.stringify({ ...localAll(), [bookId]: p }))
}

/** The book this device played last, and where. */
export function latestLocalProgress(): { bookId: string; progress: BookProgress } | null {
  let best: { bookId: string; progress: BookProgress } | null = null
  for (const [bookId, progress] of Object.entries(localAll())) if (!best || progress.updatedAt > best.progress.updatedAt) best = { bookId, progress }
  return best
}

/** This device's spot when it's newer than what the server sent (listened offline, not synced yet). */
export function withLocalProgress(d: BookDetail): BookDetail {
  const local = localAll()[d.book.id]
  const server = d.book.progress
  if (!local || (server && server.updatedAt >= local.updatedAt)) return d
  return { ...d, book: { ...d.book, progress: local } }
}

/** Bookmarks changed while a downloaded book plays: keep the saved copy current for offline opens. */
export function saveLocalBookmarks(bookId: string, bookmarks: Bookmark[]) {
  if (!useDownloads.getState().items[bookId]) return
  void kvGet<BookDetail>(`book:${bookId}`).then((d) => d && kvSet(`book:${bookId}`, { ...d, bookmarks }))
}

const timeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new DOMException('Timed out', 'TimeoutError')), ms))])

/**
 * A book's details: from the server, or for a downloaded book the saved copy when the server can't be reached
 * quickly (one bar of signal shouldn't keep you from your book). A fresh copy from the server updates the saved one.
 */
export async function loadBook(id: string): Promise<BookDetail> {
  await offlineReady
  const saved = useDownloads.getState().items[id] ? await kvGet<BookDetail>(`book:${id}`).catch(() => undefined) : undefined
  if (!saved) return withLocalProgress(await Api.book(id))
  // Unsent progress for it: the server's copy would be older anyway
  if (!useNet.getState().online || pendingEntry(`progress:${id}`)) {
    void Api.book(id).then((d) => kvSet(`book:${id}`, d)).catch(() => {})
    return withLocalProgress(saved)
  }
  try {
    const d = await timeout(Api.book(id), 4000)
    void kvSet(`book:${id}`, d)
    return withLocalProgress(d)
  } catch (e) {
    if (!isNetworkError(e)) throw e
    return withLocalProgress(saved)
  }
}

export const fmtBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`)

// Pick up unfinished downloads on launch
if (supported) setTimeout(pump, 2000)
