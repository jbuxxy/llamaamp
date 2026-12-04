// Offline listening: the Download button on books, albums and playlists, the "On This Device" rows, the offline
// banner and the Settings card. The machinery is in offline/downloads.ts.
import { AlertTriangle, Check, CloudOff, Download, Pause, Play, Trash2, X } from 'lucide-react'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import type { Book, BookDetail, Track } from '@/shared/types'
import {
  type Download as DownloadEntry,
  downloadBook,
  downloadedBytes,
  downloadMusic,
  downloadsSupported,
  fmtBytes,
  musicKey,
  pauseDownload,
  refreshStorage,
  removeDownload,
  resumeDownload,
  syncMusic,
  totalBytes,
  useDownloads,
} from '../offline/downloads'
import { isTesla } from '../lib/format'
import { useNet } from '../offline/net'
import { BookCover } from './Books'
import { Cover, cx, SectionTitle } from './ui'

const PILL = 'touch-lg flex items-center gap-2 rounded-full border px-4 py-2 text-sm'

function pct(d: DownloadEntry) {
  const total = totalBytes(d)
  if (total) return Math.min(99, Math.floor((downloadedBytes(d) / total) * 100))
  return Math.floor((d.done.length / Math.max(1, d.trackIds.length)) * 100)
}

const confirmRemove = (d: { key: string; title: string }) => {
  if (confirm(`Remove “${d.title}” from this device?`)) void removeDownload(d.key)
}

/** Download, its progress while it runs, or Downloaded (tap to remove). */
function DownloadControl({ dkey, title, size, start }: { dkey: string; title: string; size: number; start: () => void }) {
  const d = useDownloads((s) => s.items[dkey])
  const online = useNet((s) => s.online)
  if (!downloadsSupported()) return null
  if (!d) {
    return (
      <button type="button" disabled={!online} onClick={start} className={cx(PILL, 'border-line text-fg-2 hover:text-fg disabled:opacity-40')}>
        <Download className="h-4 w-4" /> Download{size ? <span className="text-fg-3">· {fmtBytes(size)}</span> : null}
      </button>
    )
  }
  if (d.status === 'done') {
    return (
      <button type="button" onClick={() => confirmRemove({ key: dkey, title })} title="Remove Download" className={cx(PILL, 'group border-brand/40 text-brand')}>
        <Check className="h-4 w-4 group-hover:hidden" />
        <Trash2 className="hidden h-4 w-4 group-hover:block" />
        Downloaded<span className="text-fg-3">· {fmtBytes(downloadedBytes(d))}</span>
      </button>
    )
  }
  const running = d.status === 'downloading' || d.status === 'queued'
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => (running ? pauseDownload(dkey) : resumeDownload(dkey))}
          className={cx(PILL, d.status === 'error' ? 'border-red-500/50 text-red-400' : 'border-brand/40 text-fg')}
        >
          {running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          {d.status === 'error' ? 'Retry Download' : d.waiting ? 'Waiting for Signal' : d.status === 'queued' ? 'Queued' : d.status === 'paused' ? 'Resume Download' : 'Downloading'}
          <span className="tabular-nums text-fg-3">{pct(d)}%</span>
        </button>
        <button type="button" onClick={() => confirmRemove({ key: dkey, title })} aria-label="Cancel Download" className="grid h-9 w-9 place-items-center rounded-full text-fg-3 hover:bg-elevated hover:text-fg">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="h-1 max-w-xs overflow-hidden rounded-full bg-line">
        <div className="h-full bg-brand transition-[width]" style={{ width: `${pct(d)}%` }} />
      </div>
      {d.error ? <p className="text-xs text-red-400">{d.error}</p> : running && <p className="text-xs text-fg-3">Keep LlamaAmp open until it finishes.</p>}
    </div>
  )
}

const sizeOf = (tracks: Track[]) => (tracks.every((t) => t.size) ? tracks.reduce((n, t) => n + (t.size ?? 0), 0) : 0)

/** Under a book's Play buttons. */
// The car has signal wherever it drives and no use for offline copies: no downloading in the Tesla
export function DownloadButton({ detail }: { detail: BookDetail }) {
  if (isTesla()) return null
  return <DownloadControl dkey={detail.book.id} title={detail.book.title} size={sizeOf(detail.tracks)} start={() => void downloadBook(detail)} />
}

/** On an album or playlist page. Also keeps a downloaded playlist in step with Plex each time the page loads. */
export function MusicDownloadButton(p: { kind: 'album' | 'playlist'; id: string; title: string; subtitle: string; thumb?: string; tracks: Track[] }) {
  return isTesla() ? null : <MusicDownload {...p} />
}

function MusicDownload({ kind, id, title, subtitle, thumb, tracks }: { kind: 'album' | 'playlist'; id: string; title: string; subtitle: string; thumb?: string; tracks: Track[] }) {
  const online = useNet((s) => s.online)
  useEffect(() => {
    if (online) void syncMusic(kind, id, tracks)
  }, [kind, id, tracks, online])
  return <DownloadControl dkey={musicKey(kind, id)} title={title} size={sizeOf(tracks)} start={() => void downloadMusic(kind, { id, title, subtitle, thumb }, tracks)} />
}

/** A download as a shelf book (what the shelf needs; progress comes from the server's copy when online). */
const asBook = (d: DownloadEntry): Book => ({ id: d.id, title: d.title, author: d.subtitle, parts: d.trackIds.length })

function ProgressBadge({ d }: { d: DownloadEntry }) {
  if (d.status === 'done') return null
  return (
    <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-xs tabular-nums text-white">
      {d.status === 'error' ? <AlertTriangle className="h-3.5 w-3.5 text-red-400" /> : `${pct(d)}%`}
    </span>
  )
}

/** Books saved on this device, at the top of the bookshelf. Offline it's the whole shelf. */
export function OnDeviceShelf({ books }: { books?: Book[] }) {
  const items = useDownloads((s) => s.items)
  const list = Object.values(items).filter((d) => d.kind === 'book').sort((a, b) => b.addedAt - a.addedAt)
  if (!list.length) return null
  const byId = new Map((books ?? []).map((b) => [b.id, b]))
  return (
    <section>
      <h2 className="font-display mb-3 flex items-center gap-2 text-2xl">
        <Download className="h-5 w-5 text-brand" /> On This Device
      </h2>
      <div className="no-scrollbar -mx-1 flex gap-4 overflow-x-auto px-1 pb-2">
        {list.map((d) => (
          <Link key={d.key} to={`/books/${d.id}`} className="w-[94px] shrink-0 sm:w-[128px]">
            <div className="relative">
              <BookCover book={byId.get(d.id) ?? asBook(d)} w={280} className={cx('w-full rounded-lg', d.status !== 'done' && 'opacity-60')} />
              <ProgressBadge d={d} />
            </div>
            <div className="mt-2 truncate text-[13px] font-medium leading-tight">{d.title}</div>
            <div className="truncate text-xs text-fg-3">{d.subtitle}</div>
          </Link>
        ))}
      </div>
    </section>
  )
}

/** Albums and playlists saved on this device (Home and Library). */
export function OnDeviceMusic() {
  const items = useDownloads((s) => s.items)
  const list = Object.values(items).filter((d) => d.kind !== 'book').sort((a, b) => b.addedAt - a.addedAt)
  if (!list.length) return null
  return (
    <section>
      <SectionTitle>
        <span className="flex items-center gap-2"><Download className="h-5 w-5 text-brand" /> On This Device</span>
      </SectionTitle>
      <div className="no-scrollbar -mx-1 flex gap-4 overflow-x-auto px-1 pb-2">
        {list.map((d) => (
          <Link key={d.key} to={d.kind === 'album' ? `/albums/${d.id}` : `/playlists/${d.id}`} className="group block w-[150px] shrink-0 sm:w-[170px]">
            <div className="relative">
              <Cover thumb={d.thumb} size={360} className={cx('aspect-square w-full rounded-xl shadow-lg', d.status !== 'done' && 'opacity-60')} />
              <ProgressBadge d={d} />
            </div>
            <div className="mt-2 truncate text-sm font-medium">{d.title}</div>
            <div className="truncate text-xs text-fg-2">{d.subtitle} · {d.trackIds.length} songs</div>
          </Link>
        ))}
      </div>
    </section>
  )
}

/** Shown while the server can't be reached. */
export function OfflineBanner() {
  const online = useNet((s) => s.online)
  if (online) return null
  return (
    <div className="mb-4 flex items-center gap-2 rounded-2xl border border-line bg-surface/80 px-4 py-2.5 text-sm text-fg-2 backdrop-blur-xl">
      <CloudOff className="h-4 w-4 shrink-0 text-fg-3" />
      <span>Offline. Downloads still play, and your place syncs when you're back in signal.</span>
    </div>
  )
}

const KIND_LABEL = { book: 'Audiobook', album: 'Album', playlist: 'Playlist' } as const
const linkFor = (d: DownloadEntry) => (d.kind === 'book' ? `/books/${d.id}` : d.kind === 'album' ? `/albums/${d.id}` : `/playlists/${d.id}`)

/** Settings: what's saved, how much room it takes, and whether the browser may clear it. */
export function DownloadsSettings() {
  const items = useDownloads((s) => s.items)
  const storage = useDownloads((s) => s.storage)
  const persisted = useDownloads((s) => s.persisted)
  useEffect(() => void refreshStorage(), [])
  if (!downloadsSupported()) return <p className="text-sm text-fg-3">This browser can't save music or books for offline listening.</p>
  const list = Object.values(items).sort((a, b) => b.addedAt - a.addedAt)
  return (
    <div className="space-y-3">
      <p className="text-sm text-fg-2">
        Download an audiobook, album or playlist from its page to listen with no signal. Downloads run while LlamaAmp is open; downloaded playlists follow
        changes made in Plex, and your place and bookmarks sync once you're back online.
      </p>
      {list.map((d) => (
        <div key={d.key} className="flex items-center justify-between gap-3">
          <Link to={linkFor(d)} className="min-w-0">
            <div className="truncate font-medium">{d.title}</div>
            <div className="text-xs text-fg-3">
              {KIND_LABEL[d.kind]} ·{' '}
              {d.status === 'done' ? fmtBytes(downloadedBytes(d)) : d.status === 'error' ? (d.error ?? 'Failed') : `${d.status === 'paused' ? 'Paused' : 'Downloading'} · ${pct(d)}%`}
            </div>
          </Link>
          <button
            type="button"
            aria-label={`Remove ${d.title}`}
            onClick={() => confirmRemove(d)}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-fg-3 hover:bg-elevated hover:text-fg"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      ))}
      {!list.length && <p className="text-sm text-fg-3">Nothing downloaded yet.</p>}
      {storage && storage.quota > 0 && (
        <p className="text-xs text-fg-3">
          Using {fmtBytes(storage.usage)} of the {fmtBytes(storage.quota)} this browser allows LlamaAmp.
        </p>
      )}
      {persisted === false && (
        <p className="text-xs text-amber-400">
          The browser may clear downloads when the device runs low on space. Installing LlamaAmp to your home screen makes them last.
        </p>
      )}
    </div>
  )
}
