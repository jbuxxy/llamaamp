import { Check, Disc, ListMusic, ListMinus, ListPlus, MoreHorizontal, Play, Plus, Radio, Route, User } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Track } from '@/shared/types'
import { Api } from '../lib/api'
import { fmtTime } from '../lib/format'
import { usePlayer } from '../store/player'
import { hostedRoom, useRoom } from '../store/room'
import { PreviewCover } from './PreviewCover'
import { toast } from '../store/toast'
import { usePlaylistPicker } from './Playlists'
import { Cover, cx, FloatingMenu } from './ui'

/** Set when a list shows one of your own playlists, so rows can be removed from it. */
interface PlaylistContext {
  id: string
  onRemoved: () => void
}

function TrackMenu({ track, anchor, onClose, playlist }: { track: Track; anchor: HTMLElement | null; onClose: () => void; playlist?: PlaylistContext }) {
  const nav = useNavigate()
  const hosting = useRoom((s) => !!hostedRoom(s))
  const guestRoom = useRoom((s) => (s.role === 'guest' ? s.room : null))
  // Journey Here needs a song playing to start from (and not this one, and not an audiobook)
  const canJourney = usePlayer((s) => !!s.current && s.current.id !== track.id && !s.book)
  const item = (icon: React.ReactNode, label: string, fn: () => void) => (
    <button
      type="button"
      onClick={() => {
        fn()
        onClose()
      }}
      className="touch-lg flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-fg-2 hover:bg-canvas hover:text-fg"
    >
      {icon}
      {label}
    </button>
  )
  // A guest in someone else's room: playing adds to the HOST's queue; no stations or playlists here
  if (guestRoom) {
    return (
      <FloatingMenu anchor={anchor} onClose={onClose} className="w-64">
        {item(<ListPlus className="h-4 w-4" />, `Add to ${guestRoom.name}`, () => useRoom.getState().request(guestRoom.code, track))}
        {track.albumId && item(<Disc className="h-4 w-4" />, 'Go to Album', () => nav(`/albums/${track.albumId}`))}
        {track.artistId && item(<User className="h-4 w-4" />, 'Go to Artist', () => nav(`/artists/${track.artistId}`))}
      </FloatingMenu>
    )
  }
  return (
    <FloatingMenu anchor={anchor} onClose={onClose} className="w-60">
      {item(<Play className="h-4 w-4" />, 'Play Now', () => usePlayer.getState().playTrack(track))}
      {item(<ListPlus className="h-4 w-4" />, hosting ? 'Add to Jukebox Queue' : 'Play Next', () => usePlayer.getState().addNext(track))}
      {item(<Radio className="h-4 w-4" />, 'Start DJ Station', () => void usePlayer.getState().startStation(track))}
      {canJourney && item(<Route className="h-4 w-4" />, 'Journey Here', () => void usePlayer.getState().journeyTo(track))}
      {item(<ListMusic className="h-4 w-4" />, 'Add to Playlist…', () => usePlaylistPicker.getState().open([track]))}
      {playlist &&
        track.playlistItemId &&
        item(<ListMinus className="h-4 w-4" />, 'Remove From This Playlist', () => {
          Api.removeFromPlaylist(playlist.id, track.playlistItemId as string).then(playlist.onRemoved, (e: Error) => toast(e.message, 'error'))
        })}
      {track.albumId && item(<Disc className="h-4 w-4" />, 'Go to Album', () => nav(`/albums/${track.albumId}`))}
      {track.artistId && item(<User className="h-4 w-4" />, 'Go to Artist', () => nav(`/artists/${track.artistId}`))}
    </FloatingMenu>
  )
}

function TrackRow({
  track,
  index,
  onPlay,
  showArt = true,
  showAlbum = true,
  right,
  playlist,
}: {
  track: Track
  index?: number
  onPlay: () => void
  showArt?: boolean
  showAlbum?: boolean
  right?: React.ReactNode
  playlist?: PlaylistContext
}) {
  const current = usePlayer((s) => s.current?.id === track.id)
  // Only the playing row's bars pause: the other rows have nothing to redraw on play/pause
  const paused = usePlayer((s) => s.current?.id === track.id && !s.playing)
  const [menu, setMenu] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const closeMenu = useCallback(() => setMenu(false), [])
  // In someone else's room: a clear Add button; name-only guests (no playback here) add on tap too
  const guestRoom = useRoom((s) => (s.role === 'guest' ? s.room : null))
  const nameGuest = useRoom((s) => !!s.guest)
  const queued = useRoom((s) => !!s.room?.requests.some((q) => q.track.id === track.id))
  const addToRoom = () => guestRoom && useRoom.getState().request(guestRoom.code, track)
  return (
    <div
      className={cx(
        'group relative flex items-center gap-3 rounded-xl px-2 py-1.5 transition-colors hover:bg-elevated',
        current && 'bg-brand-surface',
        paused && 'paused',
      )}
    >
      {/* In someone's room: tap the cover to hear a bit first (it can't sit inside the row's button) */}
      {showArt && guestRoom && <PreviewCover t={track} code={guestRoom.code} className="h-11 w-11 rounded-md" />}
      <button type="button" onClick={guestRoom ? addToRoom : onPlay} className="touch-lg flex min-w-0 flex-1 items-center gap-3 text-left">
        {index !== undefined && !showArt && (
          <span className="w-6 shrink-0 text-right text-sm tabular-nums text-fg-3">
            {current ? (
              <span className="eq-bars inline-flex items-end">
                <span />
                <span />
                <span />
              </span>
            ) : (
              index
            )}
          </span>
        )}
        {showArt && !guestRoom && <Cover thumb={track.thumb} size={96} className="h-11 w-11 rounded-md" />}
        <span className="min-w-0 flex-1">
          <span className={cx('block truncate text-[15px] font-medium', current ? 'text-amb' : 'text-fg')}>{track.title}</span>
          <span className="block truncate text-sm text-fg-2">
            {track.artist}
            {showAlbum && track.album ? <span className="text-fg-3"> · {track.album}</span> : null}
          </span>
        </span>
      </button>
      {right}
      {guestRoom && (
        <button
          type="button"
          onClick={addToRoom}
          disabled={queued}
          aria-label={`Add to ${guestRoom.name}`}
          className={cx(
            'touch-lg flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-sm font-semibold',
            queued ? 'bg-brand-surface text-brand' : 'bg-brand text-black active:scale-95',
          )}
        >
          {queued ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {queued ? 'Queued' : 'Add'}
        </button>
      )}
      <span className="hidden w-12 shrink-0 text-right text-sm tabular-nums text-fg-3 sm:block">{fmtTime(track.duration)}</span>
      <button
        type="button"
        aria-label="More"
        ref={moreRef}
        onClick={() => setMenu((m) => !m)}
        className="touch-lg grid h-9 w-9 shrink-0 place-items-center rounded-full text-fg-3 hover:bg-canvas hover:text-fg"
      >
        <MoreHorizontal className="h-5 w-5" />
      </button>
      {menu && <TrackMenu track={track} anchor={moreRef.current} playlist={playlist} onClose={closeMenu} />}
    </div>
  )
}

export function TrackList({
  tracks,
  title,
  showArt = true,
  showAlbum = true,
  numbered,
  playlist,
  sourcePlaylistId,
}: {
  tracks: Track[]
  title: string
  showArt?: boolean
  showAlbum?: boolean
  numbered?: boolean
  playlist?: PlaylistContext
  /** The Plex playlist these tracks are (remembered for Home's quick launch) */
  sourcePlaylistId?: string
}) {
  const playList = usePlayer((s) => s.playList)
  return (
    <div className="flex flex-col">
      {tracks.map((t, i) => (
        <TrackRow
          key={`${t.id}-${i}`}
          track={t}
          index={numbered ? (t.index ?? i + 1) : undefined}
          showArt={showArt}
          showAlbum={showAlbum}
          playlist={playlist}
          onPlay={() => playList(tracks, i, title, { playlistId: sourcePlaylistId })}
        />
      ))}
    </div>
  )
}
