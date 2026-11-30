// Playlist editing, pushed straight to Plex: an "Add to Playlist" picker that any
// track list / the queue can open, rename & delete for your own playlists, and
// jukebox room history that the host can save as a playlist.
import { History, ListMusic, Pencil, Plus, Save, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { create } from 'zustand'
import type { JukeboxSession, Playlist, Track } from '@/shared/types'
import { Api } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { toast } from '../store/toast'
import { Cover, cx, Modal, SectionTitle, Spinner } from './ui'

// ---------- picker ----------
interface PickerState {
  tracks: Track[] | null
  suggested: string
  open: (tracks: Track[], suggested?: string) => void
  close: () => void
}

export const usePlaylistPicker = create<PickerState>((set) => ({
  tracks: null,
  suggested: '',
  open: (tracks, suggested = '') => set({ tracks: tracks.filter((t) => /^\d+$/.test(t.id)), suggested }),
  close: () => set({ tracks: null }),
}))

/** Mounted once (App). Lists your own playlists plus "New playlist". */
export function PlaylistPicker() {
  const { tracks, suggested, close } = usePlaylistPicker()
  const open = !!tracks?.length
  return (
    <Modal open={open} onClose={close} className="max-w-md">
      {open && <PickerBody tracks={tracks} suggested={suggested} onDone={close} />}
    </Modal>
  )
}

function PickerBody({ tracks, suggested, onDone }: { tracks: Track[]; suggested: string; onDone: () => void }) {
  const nav = useNavigate()
  const lists = useAsync(() => Api.playlists().then((ps) => ps.filter((p) => !p.smart).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))), [])
  const [name, setName] = useState(suggested)
  const [busy, setBusy] = useState<string | null>(null)
  const ids = tracks.map((t) => t.id)
  const what = tracks.length === 1 ? `“${tracks[0].title}”` : `${tracks.length} tracks`

  const run = async (key: string, fn: () => Promise<{ id?: string; title: string }>) => {
    setBusy(key)
    try {
      const r = await fn()
      toast(`Added ${what} to ${r.title}`, 'success', r.id ? { label: 'Open', run: () => nav(`/playlists/${r.id}`) } : undefined)
      onDone()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="font-display text-3xl">Add to Playlist</div>
        <p className="text-sm text-fg-2">{what} · saved to Plex, so it shows up in every Plex app</p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const title = name.trim()
          if (title) void run('new', async () => Api.createPlaylist(title, ids))
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          placeholder="New playlist name"
          className="touch-lg min-w-0 flex-1 rounded-xl border border-line bg-canvas px-4 py-3 outline-none focus:border-brand"
        />
        <button type="submit" disabled={!name.trim() || !!busy} className="touch-lg flex items-center gap-1.5 rounded-xl bg-brand px-4 font-medium text-black disabled:opacity-50">
          {busy === 'new' ? <Spinner className="h-4 w-4 text-black" /> : <Plus className="h-4 w-4" />} Create
        </button>
      </form>
      <div className="max-h-[50dvh] space-y-1 overflow-y-auto">
        {lists.loading && <Spinner className="mx-auto my-6 h-6 w-6" />}
        {lists.data?.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={!!busy}
            onClick={() => void run(p.id, async () => (await Api.addToPlaylist(p.id, ids), p))}
            className="touch-lg flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-elevated disabled:opacity-60"
          >
            <Cover thumb={p.thumb} size={96} className="h-11 w-11 rounded-md" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{p.title}</span>
              <span className="text-sm text-fg-3">{p.trackCount} tracks</span>
            </span>
            {busy === p.id && <Spinner className="h-4 w-4" />}
          </button>
        ))}
        {lists.data && !lists.data.length && <p className="py-4 text-center text-sm text-fg-3">No playlists yet. Name one above.</p>}
      </div>
    </div>
  )
}

// ---------- rename / delete (your own, non-smart playlists) ----------
export function PlaylistActions({ playlist, onChanged }: { playlist: Playlist; onChanged: () => void }) {
  const nav = useNavigate()
  const [renaming, setRenaming] = useState(false)
  const [title, setTitle] = useState(playlist.title)
  const [confirm, setConfirm] = useState(false)
  if (playlist.smart) return null
  const btn = 'touch-lg flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-sm text-fg-2 hover:border-brand/50 hover:text-fg'
  return (
    <>
      <button type="button" className={btn} onClick={() => setRenaming(true)}>
        <Pencil className="h-4 w-4" /> Rename
      </button>
      <button type="button" className={cx(btn, 'hover:border-red-500/50 hover:text-red-400')} onClick={() => setConfirm(true)}>
        <Trash2 className="h-4 w-4" /> Delete
      </button>
      <Modal open={renaming} onClose={() => setRenaming(false)} className="max-w-md">
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              await Api.renamePlaylist(playlist.id, title.trim())
              setRenaming(false)
              onChanged()
            } catch (err) {
              toast((err as Error).message, 'error')
            }
          }}
        >
          <div className="font-display text-3xl">Rename Playlist</div>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className="touch-lg w-full rounded-xl border border-line bg-canvas px-4 py-3 outline-none focus:border-brand" />
          <button type="submit" disabled={!title.trim()} className="touch-lg font-display w-full rounded-2xl bg-brand py-3 text-xl text-black disabled:opacity-50">
            Save
          </button>
        </form>
      </Modal>
      <Modal open={confirm} onClose={() => setConfirm(false)} className="max-w-md">
        <div className="space-y-4">
          <div className="font-display text-3xl">Delete “{playlist.title}”?</div>
          <p className="text-sm text-fg-2">This removes it from Plex for you everywhere. The songs stay in your library.</p>
          <button
            type="button"
            onClick={async () => {
              try {
                await Api.deletePlaylist(playlist.id)
                toast(`Deleted ${playlist.title}`, 'success')
                nav('/playlists')
              } catch (err) {
                toast((err as Error).message, 'error')
              }
            }}
            className="touch-lg w-full rounded-2xl bg-red-500 py-3 font-medium text-white"
          >
            Delete Playlist
          </button>
        </div>
      </Modal>
    </>
  )
}

// ---------- jukebox history ----------
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** "Save as Playlist" for a jukebox session (re-saving appends only what's new). */
export function SaveJukeboxButton({ session, onSaved, className }: { session: Pick<JukeboxSession, 'id' | 'playlistId'>; onSaved?: () => void; className?: string }) {
  const nav = useNavigate()
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          const r = await Api.saveJukebox(session.id)
          const open = { label: 'Open', run: () => nav(`/playlists/${r.playlistId}`) }
          toast(r.created ? `Saved ${r.added} tracks as a playlist` : r.added ? `Added ${r.added} new tracks to the playlist` : 'Playlist is already up to date', 'success', open)
          onSaved?.()
        } catch (e) {
          toast((e as Error).message, 'error')
        } finally {
          setBusy(false)
        }
      }}
      className={cx('touch-lg flex items-center justify-center gap-1.5 rounded-full border border-brand/50 px-4 py-2 text-sm text-brand hover:bg-brand/10 disabled:opacity-60', className)}
    >
      {busy ? <Spinner className="h-4 w-4" /> : <Save className="h-4 w-4" />}
      {session.playlistId ? 'Update Playlist' : 'Save as Playlist'}
    </button>
  )
}

/** Past rooms you hosted and what played in them. */
export function JukeboxHistory() {
  const { data, reload } = useAsync(() => Api.jukeboxSessions(), [])
  const [openId, setOpenId] = useState<string | null>(null)
  if (!data?.length) return null
  return (
    <section>
      <SectionTitle>
        <span className="flex items-center gap-2">
          <History className="h-5 w-5" /> Jukebox History
        </span>
      </SectionTitle>
      <div className="space-y-2">
        {data.map((s) => (
          <div key={s.id} className="rounded-2xl border border-line bg-surface/80 p-3">
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => setOpenId(openId === s.id ? null : s.id)} className="flex min-w-0 flex-[1_1_16rem] items-center gap-3 text-left">
                {/* Four covers make a mosaic; with fewer, the first fills the square instead of leaving gaps */}
                {s.covers.length >= 4 ? (
                  <div className="grid h-14 w-14 shrink-0 grid-cols-2 overflow-hidden rounded-lg bg-elevated">
                    {s.covers.slice(0, 4).map((t) => (
                      <Cover key={t} thumb={t} size={64} className="h-7 w-7" />
                    ))}
                  </div>
                ) : (
                  <Cover thumb={s.covers[0]} size={128} className="h-14 w-14 shrink-0 rounded-lg" />
                )}
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {s.name} <span className="text-fg-3">· {s.code}</span>
                    {s.live && <span className="ml-2 rounded-full bg-brand-surface px-2 py-0.5 text-xs text-brand">Live</span>}
                  </span>
                  <span className="block truncate text-sm text-fg-3">
                    {when(s.startedAt)} · {s.plays} {s.plays === 1 ? 'song' : 'songs'}
                    {s.hostedBy && ` · hosted by ${s.hostedBy}`}
                  </span>
                </span>
              </button>
              {/* Drops below the title when the card is too narrow for both, rather than squeezing it */}
              <div className="ml-auto flex items-center gap-1">
                <SaveJukeboxButton session={s} onSaved={reload} />
                {!s.live && (
                  <button
                    type="button"
                    aria-label={s.hostedBy ? 'Remove from My History' : 'Delete History'}
                    title={s.hostedBy ? 'Remove from my history' : 'Delete this room’s history'}
                    onClick={async () => {
                      await Api.deleteJukebox(s.id).catch((e) => toast((e as Error).message, 'error'))
                      reload()
                    }}
                    className="touch-lg grid h-9 w-9 place-items-center rounded-full text-fg-3 hover:bg-elevated hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
            {openId === s.id && <JukeboxPlays id={s.id} />}
          </div>
        ))}
      </div>
    </section>
  )
}

function JukeboxPlays({ id }: { id: string }) {
  const { data } = useAsync(() => Api.jukeboxSession(id), [id])
  if (!data) return <Spinner className="mx-auto my-4 h-5 w-5" />
  return (
    <ol className="mt-3 space-y-1 border-t border-line pt-3">
      {data.plays.map((p, i) => (
        <li key={`${p.track.id}-${p.playedAt}`} className="flex items-center gap-3 text-sm">
          <span className="w-6 text-right tabular-nums text-fg-3">{i + 1}</span>
          <Cover thumb={p.track.thumb} size={64} className="h-8 w-8 rounded" />
          <span className="min-w-0 flex-1 truncate">
            {p.track.title} <span className="text-fg-3">· {p.track.artist}</span>
          </span>
          {p.requestedBy && <span className="hidden shrink-0 text-xs text-fg-3 sm:inline">{p.requestedBy.username}</span>}
        </li>
      ))}
    </ol>
  )
}

export function SaveQueueButton({ tracks, title }: { tracks: Track[]; title: string }) {
  return (
    <button
      type="button"
      disabled={!tracks.length}
      onClick={() => usePlaylistPicker.getState().open(tracks, title)}
      aria-label="Save as playlist"
      className="touch-lg flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-fg-2 hover:bg-elevated hover:text-fg disabled:opacity-40"
    >
      <ListMusic className="h-4 w-4" /> <span className="max-sm:hidden">Save</span>
    </button>
  )
}
