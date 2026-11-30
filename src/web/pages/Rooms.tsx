import { ArrowLeft, Check, ChevronUp, Headphones, Pause, Play, Plus, Search, SkipForward, Sparkles, Users, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { Artist, RoomState, RoomSummary, Track } from '@/shared/types'
import { RequestList, SkipVoteButton } from '../components/QueuePanel'
import { JukeboxHistory, SaveJukeboxButton } from '../components/Playlists'
import { RoomPeopleButton } from '../components/People'
import { HostPanel, LeaveRoomButton } from '../components/Room'
import { ClearButton, Cover, cx, ErrorNote, Loading, Marquee, Modal, SectionTitle, Spinner, JukeboxIcon } from '../components/ui'
import { LikeStar } from '../components/LikeStar'
import { PreviewCover } from '../components/PreviewCover'
import { stopPreview } from '../audio/preview'
import { Api } from '../lib/api'
import { fmtTime } from '../lib/format'
import { useAsync, useDebounced } from '../lib/hooks'
import { canRunRoom, useRoom } from '../store/room'
import { useSettings } from '../store/settings'
import { toast } from '../store/toast'
import { useListen } from '../store/listen'
import { removeUpcomingTrack, usePlayer } from '../store/player'


function RoomCard({ r }: { r: RoomSummary }) {
  return (
    <Link to={`/room/${r.code}`} className="touch-lg flex items-center gap-4 rounded-2xl border border-line bg-surface p-4 transition-colors hover:border-brand/50">
      <Cover thumb={r.nowPlaying?.thumb} size={160} room={r.code} className="h-16 w-16 rounded-xl" />
      <div className="min-w-0 flex-1">
        <div className="font-display text-2xl">{r.name}</div>
        <div className="truncate text-sm text-fg-2">{r.nowPlaying ? `${r.nowPlaying.title} · ${r.nowPlaying.artist}` : 'Waiting to start'}</div>
        <div className="mt-1 flex items-center gap-3 text-xs text-fg-3">
          <span className="font-display text-sm tracking-[0.15em] text-brand">{r.code}</span>
          <span className="flex items-center gap-1"><Users className="h-3.5 w-3.5" /> {r.guestCount}</span>
          <span>hosted by {r.host.username}</span>
          {!r.hostOnline && <span className="text-amber-400">host away</span>}
        </div>
      </div>
    </Link>
  )
}

export function RoomsPage() {
  const rooms = useRoom((s) => s.rooms)
  const nav = useNavigate()
  const [code, setCode] = useState('')
  const [host, setHost] = useState(false)
  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <div>
        <h1 className="font-display text-5xl">Jukebox Rooms</h1>
        <p className="mt-1 text-fg-2">Join a room to add songs to whatever's playing — in the car, the living room, anywhere.</p>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (code.trim().length === 4) nav(`/room/${code.trim().toUpperCase()}`)
        }}
        className="flex gap-3"
      >
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
          placeholder="CODE"
          inputMode="text"
          autoCapitalize="characters"
          className="touch-lg font-display w-full flex-1 rounded-2xl border border-line bg-surface px-5 py-3 text-center text-4xl tracking-[0.35em] outline-none placeholder:text-fg-3/50 focus:border-brand"
        />
        <button type="submit" disabled={code.length !== 4} className="touch-lg font-display rounded-2xl bg-brand px-6 text-2xl text-black disabled:opacity-40">
          Join
        </button>
      </form>
      <section>
        <SectionTitle>Rooms Available</SectionTitle>
        <div className="space-y-3">
          {rooms.map((r) => <RoomCard key={r.code} r={r} />)}
          {!rooms.length && <p className="rounded-2xl border border-dashed border-line p-6 text-center text-fg-3">No rooms are live right now.</p>}
        </div>
      </section>
      <button type="button" onClick={() => setHost(true)} className="touch-lg font-display flex w-full items-center justify-center gap-2 rounded-2xl border border-line py-4 text-2xl text-fg-2 hover:border-brand/50 hover:text-fg">
        <JukeboxIcon className="h-6 w-6" /> Host a Room From This Device
      </button>
      <JukeboxHistory />
      <Modal open={host} onClose={() => setHost(false)}>
        <HostPanel onClose={() => setHost(false)} />
      </Modal>
    </div>
  )
}

export function useLivePosition(position: number, updatedAt: number, paused: boolean, duration: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (paused) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [paused])
  return Math.min(duration, paused ? position : position + (now - updatedAt))
}

/** Guest view: search the host's library, add songs, upvote, vote to skip. No playback controls. */
/** `guest`: a name-only guest (no Plex sign-in): no way out to the rest of the app. */
export function GuestRoomPage({ guest = false }: { guest?: boolean }) {
  const { code: raw = '' } = useParams()
  const code = raw.toUpperCase()
  const { room, role, connected, join, leave, rejoin: rejoinState, ended } = useRoom()
  const rejoin = rejoinState?.code === code ? rejoinState.status : null
  const nav = useNavigate()
  const inThisRoom = room?.code === code ? room : null
  const hostingThis = role === 'host' && inThisRoom
  const cohost = useRoom(canRunRoom) && role === 'guest' && !!inThisRoom
  const check = useAsync(() => Api.room(code), [code])

  // Set while leaving: the room clears a moment before we navigate away, which would otherwise re-join it
  const leaving = useRef(false)
  useEffect(() => {
    // Name-only guests are placed in the room by the server once the host lets them in
    // …but not back into a room that just ended (the page says so instead)
    if (!guest && connected && !leaving.current && !rejoin && ended?.code !== code && !(role === 'host' && room?.code === code)) join(code)
  }, [guest, connected, code, join, role, room?.code, rejoin, ended?.code])


  const st = inThisRoom ?? check.data

  if (rejoin)
    return (
      <div className="mx-auto max-w-md space-y-4 px-4 pt-16 text-center">
        <h1 className="font-display text-4xl">{rejoin === 'waiting' ? 'Asking the Host' : 'You Were Removed'}</h1>
        <p className="text-fg-2">
          {rejoin === 'booted' && 'The host removed you from this room. You can ask to come back.'}
          {rejoin === 'waiting' && 'Waiting for the host to let you back in.'}
          {rejoin === 'refused' && 'The host didn’t let you back in. You can join again when they start a new room.'}
        </p>
        {rejoin === 'waiting' && <Spinner className="mx-auto" />}
        <div className="flex justify-center gap-3">
          {rejoin === 'booted' && (
            <button type="button" onClick={() => join(code)} className="touch-lg font-display rounded-full bg-brand px-6 py-2.5 text-lg text-black">
              Ask to Rejoin
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              leaving.current = true
              leave()
              useRoom.setState({ rejoin: null })
              nav('/rooms', { replace: true })
            }}
            className="touch-lg rounded-full border border-line px-5 py-2.5 text-fg-2"
          >
            {rejoin === 'waiting' ? 'Cancel' : 'Back to Rooms'}
          </button>
        </div>
      </div>
    )
  if (ended?.code === code && !inThisRoom) return <RoomEnded ended={ended} />
  if (check.loading && !inThisRoom) return <Loading />
  if (!st)
    return (
      <div className="p-4">
        <ErrorNote message={`Room ${code} isn't active. Check the code on the host's screen.`} retry={() => nav('/rooms')} />
      </div>
    )


  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 pb-10 pt-3">
      <div className="flex items-center gap-2">
        {!guest && (
          <Link to="/rooms" aria-label="Rooms" className="touch-lg grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-elevated">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        )}
        <div className="font-display flex min-w-0 flex-1 items-center gap-1.5 text-sm text-brand">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-brand" />
          </span>
          <span className="truncate">Live · {st.code}</span>
        </div>
        <RoomPeopleButton host={st.host} guests={st.guests} cohosts={st.cohosts} canGrant={!!hostingThis} />
        {!guest && inThisRoom && role === 'guest' && (
          <LeaveRoomButton
            onLeave={() => {
              leaving.current = true
              useRoom.getState().leave()
              useSettings.getState().set({ lastRoom: null })
              toast(`Left ${st.name}`, 'info')
              nav('/rooms', { replace: true })
            }}
          />
        )}
      </div>
      {/* The room's name gets the full width under the controls */}
      <h1 className="font-display -mt-4 truncate text-4xl">{st.name}</h1>

      {hostingThis && <div className="rounded-xl border border-brand/40 bg-brand-surface p-3 text-sm text-brand">You're hosting: the song playing now is yours to pause or skip. Songs still to come get skipped by vote, yours included.</div>}
      {cohost && <div className="rounded-xl border border-brand/40 bg-brand-surface p-3 text-sm text-brand">You're a co-host: you can pause or skip the song playing, remove any song and let people in. The music still plays on {st.host.username}'s device.</div>}

      <RoomBody st={st} code={code} live={!!inThisRoom} hosting={!!hostingThis} mod={!!hostingThis || cohost} nameGuest={guest} />
    </div>
  )
}

/** The room itself: search to add, the queue under a now-playing card, and suggestions. The room page shows it
 *  under its header; the host also gets it as a slide-out in every player (`compact`: no Listen Along, and no
 *  search while driving). */
/** A signed-in guest's room page after the host ends the room: a proper goodbye, and what played can be kept. */
function RoomEnded({ ended }: { ended: { code: string; name: string; historyId?: string } }) {
  return (
    <div className="mx-auto max-w-md space-y-5 px-4 pt-16 text-center">
      <JukeboxIcon className="mx-auto h-12 w-12 text-brand" />
      <div>
        <h1 className="font-display text-4xl">{ended.name} Has Ended</h1>
        <p className="mt-2 text-fg-2">The host ended the room. Your own music is back, and the songs that played stay in your Jukebox History.</p>
      </div>
      <div className="flex flex-col gap-2">
        {ended.historyId && <SaveJukeboxButton session={{ id: ended.historyId, playlistId: null }} className="w-full py-3" />}
        <div className="flex gap-2">
          <Link to="/rooms" className="touch-lg font-display flex flex-1 items-center justify-center rounded-full border border-line py-3 text-fg-2 hover:text-fg">
            Back to Rooms
          </Link>
          <Link to="/" className="touch-lg font-display flex flex-1 items-center justify-center rounded-full border border-line py-3 text-fg-2 hover:text-fg">
            Home
          </Link>
        </div>
      </div>
    </div>
  )
}

/** `hosting`: this device is the host (the music plays here); `mod`: the host or a co-host, who run the room. */
export function RoomBody({ st, code, live, hosting, mod, nameGuest, compact = false, search = true }: { st: RoomState; code: string; live: boolean; hosting: boolean; mod: boolean; nameGuest: boolean; compact?: boolean; search?: boolean }) {
  const request = useRoom((s) => s.request)
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 300)
  const [added, setAdded] = useState<Set<string>>(new Set())
  const results = useAsync(() => (dq.trim().length < 2 ? Promise.resolve(null) : Api.roomSearch(code, dq)), [dq, code])
  // Suggestions follow the room: asked again whenever the song changes
  const suggest = useAsync(() => (live ? Api.roomSuggest(code) : Promise.resolve(null)), [code, live, st.nowPlaying?.id])
  const add = (t: Track) => {
    request(code, t)
    setAdded((s) => new Set(s).add(t.id))
  }
  const queuedIds = new Set([...st.requests.map((r) => r.track.id), ...added])
  // Everyone in the room, the host too, votes on songs still to come; the playing song is the host's to control
  const canVote = live
  const suggestions = (suggest.data?.tracks ?? []).filter((t) => !queuedIds.has(t.id))
  useEffect(() => stopPreview, [])
  return (
    <div className="space-y-6">
      {search && (
      <div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-fg-3" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={hosting ? 'Add a song or name an artist' : 'Add a song or name an artist (tap a cover to hear it)'}
            enterKeyHint="search"
            className="touch-lg h-14 w-full rounded-2xl border border-line bg-surface pl-12 pr-12 text-lg outline-none placeholder:text-fg-3 focus:border-brand"
          />
          <ClearButton show={!!q} onClear={() => setQ('')} className="right-3" />
        </div>
        {results.loading && dq && <Spinner className="mx-auto mt-4" />}
        {results.data && (
          <div className="mt-2 flex flex-col">
            {results.data.artists.map((a) => (
              <ArtistPick key={a.id} code={code} artist={a} onPicked={add} disabled={!live} />
            ))}
            {results.data.tracks.map((t) => (
              <AddRow key={t.id} t={t} code={code} done={queuedIds.has(t.id)} onAdd={() => add(t)} preview={!hosting} />
            ))}
            {!results.data.tracks.length && !results.data.artists.length && <p className="p-3 text-sm text-fg-3">Not in the library.</p>}
          </div>
        )}
      </div>
      )}

      {!nameGuest && !hosting && live && !compact && <ListenAlongToggle />}

      <section>
        <h2 className="font-display mb-3 text-2xl">
          Up Next {!!st.requests.length && <span className="text-fg-3">· {st.requests.length} {st.requests.length === 1 ? 'request' : 'requests'}</span>}
        </h2>
        <NowPlayingCard st={st} code={code} canVote={canVote} mod={mod} signedIn={!nameGuest} />
        <div className="mt-3">
          {st.requests.length ? (
            <RequestList requests={st.requests} room={code} isHost={mod} />
          ) : (
            <p className="rounded-xl border border-dashed border-line p-4 text-sm text-fg-3">Be the first: search above and tap Add. Songs with the most <ChevronUp className="inline h-4 w-4" /> play first.</p>
          )}
        </div>
        {st.upcoming.length > 0 && (
          <>
            <div className="mb-1 mt-4 px-2 text-xs uppercase tracking-wide text-fg-3">Then the Playlist Continues</div>
            <div className="flex flex-col">
              {st.upcoming.slice(0, 5).map((t, i) => (
                <div key={`${t.id}-${i}`} className="flex items-center gap-3 rounded-xl px-2 py-1.5">
                  <Cover thumb={t.thumb} size={80} room={code} className="h-10 w-10 rounded-md opacity-80" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-fg-2">{t.title}</div>
                    <div className="truncate text-xs text-fg-3">{t.artist}</div>
                  </div>
                  {canVote && <SkipVoteButton target={`up:${t.id}`} />}
                  {mod && (
                    <button type="button" aria-label={`Remove ${t.title}`} onClick={() => roomRemoveUpcoming(t.id)} className="touch-lg grid h-9 w-9 shrink-0 place-items-center rounded-full text-fg-3 hover:bg-elevated hover:text-fg">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {live && suggestions.length > 0 && (
        <section>
          <h2 className="font-display mb-1 flex items-center gap-2 text-2xl">
            <Sparkles className="h-5 w-5 text-brand" /> More Like This
          </h2>
          <p className="mb-2 text-sm text-fg-3">Sounds like what the room has been playing.</p>
          <div className="flex flex-col">
            {suggestions.map((t) => (
              <AddRow key={t.id} t={t} code={code} done={queuedIds.has(t.id)} onAdd={() => add(t)} preview={!hosting} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

/** A song you can add to the room. */
function AddRow({ t, code, done, onAdd, preview }: { t: Track; code: string; done: boolean; onAdd: () => void; /** tap the cover to hear it first */ preview: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-elevated">
      {preview ? <PreviewCover t={t} code={code} className="h-12 w-12 rounded-lg" /> : <Cover thumb={t.thumb} size={96} room={code} className="h-12 w-12 rounded-lg" />}
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{t.title}</div>
        <div className="truncate text-sm text-fg-2">
          {t.artist}
          {t.album && <span className="text-fg-3"> · {t.album}</span>}
        </div>
      </div>
      <button
        type="button"
        onClick={onAdd}
        disabled={done}
        className={cx(
          'touch-lg flex shrink-0 items-center gap-1 rounded-full px-4 py-2 text-sm font-semibold transition-colors',
          done ? 'bg-brand-surface text-brand' : 'bg-brand text-black active:scale-95',
        )}
      >
        {done ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
        {done ? 'Queued' : 'Add'}
      </button>
    </div>
  )
}

/** Name an artist and get one of their songs: the one closest to the room's sound, or one of their hits. */
function ArtistPick({ code, artist, onPicked, disabled }: { code: string; artist: Artist; onPicked: (t: Track) => void; disabled: boolean }) {
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<{ track: Track; why: 'sonic' | 'hit' } | null>(null)
  return (
    <div className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-elevated">
      <Cover thumb={artist.thumb} size={96} room={code} className="h-12 w-12 rounded-full" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{artist.title}</div>
        <div className="truncate text-sm text-fg-2">
          {picked ? (
            <>
              Added <span className="text-fg">{picked.track.title}</span>: {picked.why === 'sonic' ? 'it fits the room' : 'one of their hits'}
            </>
          ) : (
            'Artist: we’ll pick a song'
          )}
        </div>
      </div>
      <button
        type="button"
        disabled={busy || disabled}
        onClick={async () => {
          setBusy(true)
          try {
            const r = await Api.artistPick(code, artist.id)
            onPicked(r.track)
            setPicked(r)
          } catch (e) {
            toast((e as Error).message, 'error')
          } finally {
            setBusy(false)
          }
        }}
        className="touch-lg flex shrink-0 items-center gap-1 rounded-full border border-brand/50 px-4 py-2 text-sm font-semibold text-brand hover:bg-brand/10 active:scale-95 disabled:opacity-50"
      >
        {busy ? <Spinner className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
        {picked ? 'Another' : 'Pick One'}
      </button>
    </div>
  )
}

/** The top of the room's queue: what's playing, with a favorite star for signed-in people and a skip vote. */
/** Take a playlist song out of what's coming up: the host's own player does it, a co-host asks it to. */
function roomRemoveUpcoming(trackId: string) {
  if (useRoom.getState().role === 'host') removeUpcomingTrack(trackId)
  else useRoom.getState().control('remove-upcoming', trackId)
}

function NowPlayingCard({ st, code, canVote, mod, signedIn }: { st: RoomState; code: string; canVote: boolean; mod: boolean; signedIn: boolean }) {
  const np = st.nowPlaying
  const pos = useLivePosition(st.position, st.updatedAt, st.paused, np?.duration ?? 0)
  if (!np)
    return <div className="rounded-3xl border border-dashed border-line p-5 text-center text-fg-3">Nothing playing yet. Add a song to get it going.</div>
  return (
    <div className="relative overflow-hidden rounded-3xl border border-line bg-surface/80 p-4 backdrop-blur-xl">
      {/* The cover's colors, blurred behind the card */}
      <div aria-hidden className="pointer-events-none absolute inset-0 scale-150 opacity-30 blur-3xl">
        <Cover thumb={np.thumb} size={120} room={code} className="h-full w-full" />
      </div>
      <div className="relative flex items-center gap-4">
        <Cover thumb={np.thumb} size={300} room={code} className="h-24 w-24 shrink-0 rounded-2xl shadow-xl sm:h-28 sm:w-28" />
        <div className="min-w-0 flex-1">
          <div className="font-display mb-1 flex items-center gap-1.5 text-xs text-fg-3">
            {!st.paused && <EqBars />}
            {st.paused ? 'Paused' : 'Now Playing'}
          </div>
          <div className="font-display text-2xl leading-tight">
            <Marquee key={np.id}>{np.title}</Marquee>
          </div>
          <div className="truncate text-sm text-fg-2">
            {np.artist}
            {np.album && <span className="text-fg-3"> · {np.album}</span>}
          </div>
          {np.requestedBy && (
            <div className="mt-1 flex items-center gap-1.5 text-xs font-medium text-brand">
              {np.requestedBy.thumb && <img src={np.requestedBy.thumb} alt="" className="h-4 w-4 rounded-full object-cover" />}
              <span className="truncate">Requested by {np.requestedBy.username}</span>
            </div>
          )}
        </div>
      </div>
      {/* The buttons drop under the progress bar when the card is too narrow for both */}
      <div className="relative mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        <div className="flex min-w-[12rem] flex-1 items-center gap-3">
          <span className="w-9 text-right text-[11px] tabular-nums text-fg-3">{fmtTime(pos)}</span>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-line">
            <div className="h-full bg-amb transition-[width] duration-1000 ease-linear" style={{ width: `${np.duration ? (pos / np.duration) * 100 : 0}%` }} />
          </div>
          <span className="w-9 text-[11px] tabular-nums text-fg-3">{fmtTime(np.duration)}</span>
        </div>
        {signedIn && <LikeStar trackId={np.id} />}
        {mod ? <RoomNowControls st={st} /> : canVote && <SkipVoteButton target={`now:${np.id}`} big />}
      </div>
    </div>
  )
}

/** Play/pause and a real skip, no vote: on the host's own player, or (for a co-host) sent to it. */
export function RoomNowControls({ st, small = false }: { st: RoomState; small?: boolean }) {
  const hosting = useRoom((s) => s.role === 'host')
  const localPlaying = usePlayer((s) => s.playing)
  const playing = hosting ? localPlaying : !st.paused
  const control = useRoom((s) => s.control)
  const toggle = () => (hosting ? usePlayer.getState().toggle() : control('toggle'))
  const next = () => (hosting ? usePlayer.getState().next() : control('next'))
  return (
    <div className="flex shrink-0 items-center gap-2">
      <button type="button" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle} className={cx('touch-lg grid place-items-center rounded-full bg-fg text-canvas active:scale-95', small ? 'h-9 w-9' : 'h-11 w-11')}>
        {playing ? <Pause className={cx(small ? 'h-4 w-4' : 'h-5 w-5', 'fill-current')} /> : <Play className={cx(small ? 'h-4 w-4' : 'h-5 w-5', 'ml-0.5 fill-current')} />}
      </button>
      <button type="button" onClick={next} className={cx('touch-lg flex items-center gap-1 rounded-full border border-line font-semibold text-fg hover:bg-elevated active:scale-95', small ? 'px-3 py-1.5 text-sm' : 'px-4 py-2 text-base')}>
        <SkipForward className="h-4 w-4 fill-current" /> Skip
      </button>
    </div>
  )
}

/** Three little bars bouncing while the room plays. */
function EqBars() {
  return (
    <span aria-hidden className="flex h-3 items-end gap-[2px]">
      {[0, 0.2, 0.4].map((d) => (
        <span key={d} className="w-[3px] origin-bottom animate-[eq-bounce_0.9s_ease-in-out_infinite] rounded-full bg-brand motion-reduce:animate-none" style={{ animationDelay: `${d}s`, height: '100%' }} />
      ))}
    </span>
  )
}

/** Signed-in guests: play the room here too, in step with the host. */
function ListenAlongToggle() {
  const on = useListen((s) => s.on)
  const set = useListen((s) => s.set)
  return (
    <button
      type="button"
      onClick={() => set(!on)}
      className={cx(
        'touch-lg flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition-colors',
        on ? 'border-brand/60 bg-brand-surface' : 'border-line bg-surface/80 hover:border-brand/40',
      )}
    >
      <Headphones className={cx('h-6 w-6 shrink-0', on ? 'text-brand' : 'text-fg-3')} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{on ? 'Listening Along' : 'Listen Along on This Device'}</span>
        <span className="block text-sm text-fg-3">{on ? 'Playing here in sync with the host. Tap to stop.' : 'Hear the room here too, kept in step with the host.'}</span>
      </span>
      <span className={cx('relative h-6 w-11 shrink-0 rounded-full transition-colors', on ? 'bg-brand' : 'bg-line')}>
        <span className={cx('absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all', on ? 'left-[22px]' : 'left-0.5')} />
      </span>
    </button>
  )
}
