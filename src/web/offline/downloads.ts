// Audiobooks, albums and playlists on the device, for listening with no signal.
//
//   book audio    OPFS  books/<bookId>/<trackId>   (written by worker.ts, resumable)
//   music audio   OPFS  music/<trackId>            (one file per song, shared by every album/playlist holding it)
//   book details  IndexedDB  book:<bookId> (BookDetail), cover:<bookId> (Blob)
//   music pages   Cache Storage  llamaamp-offline: the album/playlist, each song's loudness and mix points, and
//                 the cover art, as the API serves them; sw.js answers from it when the server can't be reached,
//                 so the normal pages and the player work offline unchanged
//   index         localStorage  llamaamp:downloads (this store), small enough to read synchronously
//
// The player asks offlineSrc(trackId) before streaming: a downloaded file plays from a File-backed blob URL,
// so seeking works and nothing is held in memory. Downloads run one file at a time while the app is open
// (no browser lets a web app download in the background), keeping the screen on meanwhile.
import { create } from 'zustand'
import type { BookDetail, BookProgress, Bookmark, Track } from '@/shared/types'
import { Api } from '../lib/api'
import { bookCoverUrl } from '../lib/format'
import { streamUrl } from '../audio/streamUrl'
import { toast } from '../store/toast'
import { kvDel, kvGet, kvSet } from './kv'
import { isNetworkError, markOnline, onReconnect, useNet } from './net'
import { pendingEntry } from './outbox'

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error'
export type DownloadKind = 'book' | 'album' | 'playlist'

export interface Download {
  /** The book's id for books; `album:<id>` / `playlist:<id>` for music */
  key: string
  kind: DownloadKind
  /** Plex id of the book, album or playlist */
  id: string
  title: string
  /** Author, artist, or "Playlist" */
  subtitle: string
  /** Plex image path (albums and playlists; books have their own cover) */
  thumb?: string
  status: DownloadStatus
  /** Files in play order */
  trackIds: string[]
  done: string[]
  /** Bytes per file: final size when done, else the size the server reported (0 = unknown yet) */
  sizes: Record<string, number>
  /** Bytes of the file being written right now */
  partial: number
  /** Lost the connection: retrying on its own */
  waiting?: boolean
  error?: string
  addedAt: number
  /** Playlists: when the track list was last checked against Plex */
  syncedAt?: number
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
    const raw = JSON.parse(localStorage.getItem(INDEX) ?? '{}') as Record<string, Download & { bookId?: string; author?: string }>
    // The first version held books only, keyed by bookId
    for (const [k, d] of Object.entries(raw)) if (!d.kind) raw[k] = { ...d, key: k, kind: 'book', id: d.bookId ?? k, subtitle: d.author ?? '' }
    return raw
  } catch {
    return {}
  }
}

export const useDownloads = create<DownloadsState>(() => ({ items: loadIndex(), storage: null, persisted: null }))
useDownloads.subscribe((s, p) => {
  if (s.items !== p.items) localStorage.setItem(INDEX, JSON.stringify(s.items))
})

const patch = (key: string, fn: (d: Download) => Partial<Download>) =>
  useDownloads.setState((s) => (s.items[key] ? { items: { ...s.items, [key]: { ...s.items[key], ...fn(s.items[key]) } } } : s))

export const musicKey = (kind: 'album' | 'playlist', id: string) => `${kind}:${id}`
export const downloadedBytes = (d: Download) => d.done.reduce((n, id) => n + (d.sizes[id] ?? 0), 0) + (d.status === 'downloading' ? d.partial : 0)
/** Total size, when the server told us every file's size */
export const totalBytes = (d: Download) => (d.trackIds.every((id) => d.sizes[id]) ? d.trackIds.reduce((n, id) => n + d.sizes[id], 0) : 0)
export const isDownloaded = (key: string) => useDownloads.getState().items[key]?.status === 'done'

const dirsFor = (d: Pick<Download, 'kind' | 'id'>) => (d.kind === 'book' ? ['books', d.id] : ['music'])

// ---------- playback sources ----------
const urls = new Map<string, string>()
const covers = new Map<string, string>()

/** A downloaded file's blob URL, or undefined to stream it. */
export const offlineSrc = (trackId: string) => urls.get(trackId)
export const offlineCover = (bookId: string) => covers.get(bookId)

async function dirHandle(dirs: string[], create = false) {
  let dir = await navigator.storage.getDirectory()
  for (const name of dirs) dir = await dir.getDirectoryHandle(name, { create })
  return dir
}

/** Make one downloaded file playable. False when the browser has since cleared it. */
async function mountTrack(d: Download, trackId: string): Promise<boolean> {
  if (urls.has(trackId)) return true
  try {
    const f = await (await (await dirHandle(dirsFor(d))).getFileHandle(trackId)).getFile()
    if (f.size === 0) return false
    urls.set(trackId, URL.createObjectURL(f))
    return true
  } catch {
    return false
  }
}

/** Everything downloaded so far (a book plays its first parts while the rest downloads). */
async function mount(d: Download) {
  const lost: string[] = []
  for (const id of d.done) if (!(await mountTrack(d, id))) lost.push(id)
  if (lost.length) {
    // Storage cleared under us: fetch those again once there's signal
    patch(d.key, (x) => ({ done: x.done.filter((id) => !lost.includes(id)), status: x.status === 'done' ? 'queued' : x.status }))
    clearedNotice = true
  }
  if (d.kind === 'book' && !covers.has(d.id)) {
    const cover = await kvGet<Blob>(`cover:${d.id}`).catch(() => undefined)
    if (cover) covers.set(d.id, URL.createObjectURL(cover))
  }
}
let clearedNotice = false

function unmountTracks(ids: string[]) {
  for (const id of ids) {
    const u = urls.get(id)
    if (u) URL.revokeObjectURL(u)
    urls.delete(id)
  }
}

const supported = typeof navigator.storage?.getDirectory === 'function' && typeof Worker !== 'undefined'
export const downloadsSupported = () => supported

/** Resolves once downloaded files are playable: the player waits for it before restoring. */
export const offlineReady: Promise<void> = (async () => {
  if (!supported) return
  for (const d of Object.values(useDownloads.getState().items)) await mount(d)
  if (clearedNotice) toast('The browser cleared some downloads: they download again when you have signal', 'info')
})()

// ---------- storage ----------
export async function refreshStorage() {
  const est = await navigator.storage?.estimate?.().catch(() => null)
  const persisted = await navigator.storage?.persisted?.().catch(() => null)
  useDownloads.setState({ storage: est ? { usage: est.usage ?? 0, quota: est.quota ?? 0 } : null, persisted: persisted ?? null })
}

async function roomFor(bytes: number): Promise<boolean> {
  await refreshStorage()
  const st = useDownloads.getState().storage
  if (bytes && st?.quota && bytes > st.quota - st.usage) {
    toast(`Not enough space: this needs ${fmtBytes(bytes)}, ${fmtBytes(Math.max(0, st.quota - st.usage))} is free`, 'error')
    return false
  }
  // Ask the browser to keep our files (installed apps usually get this)
  if (useDownloads.getState().persisted !== true) {
    const ok = await navigator.storage.persist?.().catch(() => false)
    useDownloads.setState({ persisted: !!ok })
  }
  return true
}

// ---------- offline copies of API responses (music) ----------
export const OFFLINE_CACHE = 'llamaamp-offline'
/** The key sw.js looks art up by: the path alone, any width */
export const artKey = (thumb: string) => `/api/art?path=${encodeURIComponent(thumb)}`

async function keep(url: string, key = url) {
  try {
    const cache = await caches.open(OFFLINE_CACHE)
    if (key !== url && (await cache.match(key))) return // art: one copy is enough
    const res = await fetch(url, { credentials: 'same-origin' })
    if (res.ok) await cache.put(key, res)
  } catch {
    // offline right now: the next sync tries again
  }
}

const keepArt = (thumb?: string) => (thumb ? keep(`${artKey(thumb)}&w=600`, artKey(thumb)) : Promise.resolve())

/** What a song needs besides its audio: loudness (ReplayGain), mix points (smart crossfade) and its cover. */
async function keepTrackMeta(t: Pick<Track, 'id' | 'thumb'>) {
  await keep(`/api/tracks/${t.id}`)
  await keep(`/api/tracks/${t.id}/mix`)
  await keepArt(t.thumb)
}

// ---------- the queue ----------
let worker: Worker | null = null
let active: { key: string; trackId: string } | null = null
let retryTimer: ReturnType<typeof setTimeout> | undefined
let retries = 0

/** Is this song's file already whole in another album or playlist? */
const musicHas = (trackId: string, except: string) =>
  Object.values(useDownloads.getState().items).some((d) => d.kind !== 'book' && d.key !== except && d.done.includes(trackId))

function finishTrack(key: string, trackId: string, size: number) {
  patch(key, (d) => ({ done: d.done.includes(trackId) ? d.done : [...d.done, trackId], sizes: { ...d.sizes, [trackId]: size }, partial: 0, waiting: false }))
  const d = useDownloads.getState().items[key]
  if (!d) return
  void mountTrack(d, trackId)
  if (d.trackIds.every((id) => d.done.includes(id))) {
    patch(key, () => ({ status: 'done' }))
    void refreshStorage()
    toast(`“${d.title}” is ready to play offline`, 'success')
  }
}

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
      patch(job.key, (d) => ({ partial: m.received ?? 0, waiting: false, sizes: m.total ? { ...d.sizes, [job.trackId]: m.total } : d.sizes }))
      return
    }
    active = null
    if (m.type === 'done') {
      retries = 0
      finishTrack(job.key, job.trackId, m.size ?? 0)
    } else if (m.aborted) {
      // paused or removed: whoever aborted set the status
    } else if (m.network) {
      markOnline(false)
      patch(job.key, () => ({ waiting: true }))
      // Back off (5 s … 2 min); a reconnect retries at once
      clearTimeout(retryTimer)
      retryTimer = setTimeout(pump, Math.min(120_000, 5000 * 2 ** retries++))
      return
    } else {
      patch(job.key, () => ({ status: 'error', error: m.message === 'HTTP 404' ? 'A file is no longer in Plex' : (m.message ?? 'Download failed'), partial: 0 }))
      if (/quota/i.test(m.message ?? '')) toast('Out of storage space on this device', 'error')
    }
    pump()
  }
  return worker
}

/** Start the next file of the first unfinished download, if nothing is running. */
function pump() {
  updateAwake()
  if (active || !supported) return
  const next = Object.values(useDownloads.getState().items)
    .filter((d) => d.status === 'downloading' || d.status === 'queued')
    .sort((a, b) => a.addedAt - b.addedAt)[0]
  if (!next) return
  const trackId = next.trackIds.find((id) => !next.done.includes(id))
  if (!trackId) {
    patch(next.key, () => ({ status: 'done' }))
    return pump()
  }
  patch(next.key, () => ({ status: 'downloading', error: undefined }))
  // A song another download already holds: nothing to fetch
  if (next.kind !== 'book' && musicHas(trackId, next.key)) {
    const size = Object.values(useDownloads.getState().items).find((d) => d.kind !== 'book' && d.done.includes(trackId))?.sizes[trackId] ?? 0
    finishTrack(next.key, trackId, size)
    return pump()
  }
  const job = { key: next.key, trackId }
  active = job
  void (async () => {
    const tracks = await tracksOf(next)
    const t = tracks.find((x) => x.id === trackId) ?? { id: trackId }
    if (next.kind !== 'book') await keepTrackMeta(t)
    if (active !== job) return // paused or removed meanwhile
    getWorker().postMessage({ type: 'start', dirs: dirsFor(next), trackId, url: streamUrl(t) })
  })()
  updateAwake()
}

/** The tracks behind a download (codec decides direct file vs transcode; thumb for art). */
async function tracksOf(d: Download): Promise<Track[]> {
  if (d.kind === 'book') return (await kvGet<BookDetail>(`book:${d.id}`))?.tracks ?? []
  return (await kvGet<Track[]>(`tracks:${d.key}`)) ?? []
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
  void syncPlaylists()
})

function add(d: Omit<Download, 'status' | 'done' | 'partial' | 'addedAt' | 'sizes'>, tracks: Pick<Track, 'id' | 'size'>[]) {
  useDownloads.setState((s) => ({
    items: { ...s.items, [d.key]: { ...d, status: 'queued', done: [], partial: 0, addedAt: Date.now(), sizes: Object.fromEntries(tracks.map((t) => [t.id, t.size ?? 0])) } },
  }))
  toast('Downloading. Keep LlamaAmp open until it finishes.', 'info')
  pump()
}

const sizeOf = (tracks: Pick<Track, 'size'>[]) => (tracks.every((t) => t.size) ? tracks.reduce((n, t) => n + (t.size ?? 0), 0) : 0)

/** Save a book for offline listening. */
export async function downloadBook(detail: BookDetail) {
  if (!supported) return toast("This browser can't save for offline listening", 'error')
  const id = detail.book.id
  if (!(await roomFor(sizeOf(detail.tracks)))) return
  await kvSet(`book:${id}`, detail)
  const cover = await fetch(bookCoverUrl(id, 600, detail.book.coverV)).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
  if (cover) await kvSet(`cover:${id}`, cover)
  add({ key: id, kind: 'book', id, title: detail.book.title, subtitle: detail.book.author, trackIds: detail.tracks.map((t) => t.id) }, detail.tracks)
}

/** Save an album or playlist for offline listening. Songs it shares with another download are stored once. */
export async function downloadMusic(kind: 'album' | 'playlist', c: { id: string; title: string; subtitle: string; thumb?: string }, tracks: Track[]) {
  if (!supported) return toast("This browser can't save for offline listening", 'error')
  const key = musicKey(kind, c.id)
  const fresh = tracks.filter((t) => !musicHas(t.id, key))
  if (!(await roomFor(sizeOf(fresh)))) return
  await kvSet(`tracks:${key}`, tracks)
  // The page itself and its cover, for opening it offline
  await keep(`/api/${kind === 'album' ? 'albums' : 'playlists'}/${c.id}`)
  await keepArt(c.thumb)
  add({ key, kind, id: c.id, title: c.title, subtitle: c.subtitle, thumb: c.thumb, trackIds: tracks.map((t) => t.id), syncedAt: Date.now() }, tracks)
}

/**
 * A downloaded playlist changed in Plex (songs added, removed, reordered): follow it. New songs download,
 * removed ones are deleted unless another download holds them. Called with the list whenever it's fetched.
 */
export async function syncMusic(kind: 'album' | 'playlist', id: string, tracks: Track[]) {
  const key = musicKey(kind, id)
  const d = useDownloads.getState().items[key]
  if (!d) return
  const ids = tracks.map((t) => t.id)
  patch(key, () => ({ syncedAt: Date.now() }))
  if (ids.length === d.trackIds.length && ids.every((x, i) => x === d.trackIds[i])) return
  await kvSet(`tracks:${key}`, tracks)
  await keep(`/api/${kind === 'album' ? 'albums' : 'playlists'}/${id}`)
  const gone = d.trackIds.filter((x) => !ids.includes(x))
  const added = ids.some((x) => !d.done.includes(x))
  patch(key, (x) => ({
    trackIds: ids,
    done: x.done.filter((t) => ids.includes(t)),
    sizes: { ...Object.fromEntries(tracks.map((t) => [t.id, t.size ?? 0])), ...Object.fromEntries(Object.entries(x.sizes).filter(([t]) => ids.includes(t))) },
    status: added && x.status === 'done' ? 'queued' : x.status,
  }))
  await deleteMusicFiles(gone, key)
  if (added) pump()
}

/** Check downloaded playlists against Plex now and then (smart playlists change on their own). */
async function syncPlaylists() {
  if (!useNet.getState().online) return
  for (const d of Object.values(useDownloads.getState().items)) {
    if (d.kind !== 'playlist' || Date.now() - (d.syncedAt ?? 0) < 6 * 3600_000) continue
    const p = await Api.playlist(d.id).catch(() => null)
    if (p) await syncMusic('playlist', d.id, p.tracks)
  }
}

/** Delete songs' files no other album or playlist holds. */
async function deleteMusicFiles(ids: string[], except: string) {
  const orphans = ids.filter((id) => !Object.values(useDownloads.getState().items).some((d) => d.kind !== 'book' && d.key !== except && d.trackIds.includes(id)))
  if (!orphans.length) return
  unmountTracks(orphans)
  const dir = await dirHandle(['music']).catch(() => null)
  for (const id of orphans) await dir?.removeEntry(id).catch(() => {})
}

export function pauseDownload(key: string) {
  patch(key, () => ({ status: 'paused', waiting: false }))
  if (active?.key === key) {
    worker?.postMessage({ type: 'abort' })
    active = null
  }
  pump()
}

export function resumeDownload(key: string) {
  patch(key, () => ({ status: 'queued', error: undefined }))
  pump()
}

export async function removeDownload(key: string) {
  const d = useDownloads.getState().items[key]
  if (!d) return
  if (active?.key === key) {
    worker?.postMessage({ type: 'abort' })
    active = null
  }
  useDownloads.setState((s) => {
    const { [key]: _, ...rest } = s.items
    return { items: rest }
  })
  // The worker may still hold the file open for a moment
  await new Promise((r) => setTimeout(r, 300))
  if (d.kind === 'book') {
    unmountTracks(d.trackIds)
    const c = covers.get(d.id)
    if (c) URL.revokeObjectURL(c)
    covers.delete(d.id)
    const books = await dirHandle(['books']).catch(() => null)
    await books?.removeEntry(d.id, { recursive: true }).catch(() => {})
    await kvDel(`book:${d.id}`).catch(() => {})
    await kvDel(`cover:${d.id}`).catch(() => {})
  } else {
    await deleteMusicFiles(d.trackIds, key)
    await kvDel(`tracks:${key}`).catch(() => {})
    const cache = await caches.open(OFFLINE_CACHE).catch(() => null)
    await cache?.delete(`/api/${d.kind === 'album' ? 'albums' : 'playlists'}/${d.id}`)
  }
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

// Pick up unfinished downloads on launch, and check playlists for changes
if (supported) {
  setTimeout(() => {
    pump()
    void syncPlaylists()
  }, 2000)
}
