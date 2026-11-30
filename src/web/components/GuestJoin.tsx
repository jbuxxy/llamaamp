// Name-only jukebox guests: scan the QR code → type a name → the host lets you in.
// Guests get just the room (search, add, vote). No Plex account, library or playlists.
import { Check, Clock, Library, Search, X } from 'lucide-react'
import { KeepOpenPrompt } from './KeepOpen'
import { LeaveRoomButton } from './Room'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { useLayout } from '../lib/hooks'
import { GuestDriveView } from './Drive'
import { RoomNowBar } from './RoomPlayer'
import type { GuestInfo } from '@/shared/types'
import { Api } from '../lib/api'
import { AlbumPage, AlbumsPage, ArtistPage, ArtistsPage, GenrePage, GenresPage, LibraryPage, SearchPage } from '../pages/Library'
import { GuestRoomPage } from '../pages/Rooms'
import { useRoom } from '../store/room'
import { AmbientGlow } from './Ambient'
import { cx, JukeboxIcon, Spinner } from './ui'
import { Wordmark } from './Wordmark'

const NAME_KEY = 'llamaamp-guest-name'
const savedName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? ''
  } catch {
    return ''
  }
}

function Screen({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative grid min-h-dvh place-items-center overflow-hidden p-6 safe-t">
      <AmbientGlow />
      <div className="relative z-10 flex w-full max-w-sm flex-col items-center text-center">{children}</div>
    </div>
  )
}

/** Shown on /room/CODE when nobody is signed in. */
export function GuestGate({ code, onSignIn }: { code: string; onSignIn: () => void }) {
  const guest = useRoom((s) => s.guest)
  const connect = useRoom((s) => s.connect)
  const [checked, setChecked] = useState(false)
  const [name, setName] = useState(savedName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Already asked (e.g. reloaded the page)? Pick the pass back up.
  useEffect(() => {
    Api.guestMe()
      .then((g) => {
        if (g.code === code && g.status !== 'denied' && g.status !== 'closed') {
          useRoom.setState({ guest: g })
          connect()
        }
      })
      .catch(() => {})
      .finally(() => setChecked(true))
  }, [code, connect])

  if (!checked) return <Screen><Spinner /></Screen>

  if (guest?.code === code && guest.status === 'approved')
    return (
      <>
        <GuestShell code={code} />
        <KeepOpenPrompt />
      </>
    )

  if (guest?.code === code && guest.status === 'pending') {
    return (
      <Screen>
        <div className="grid h-20 w-20 place-items-center rounded-full bg-brand-surface text-brand">
          <Clock className="h-9 w-9" />
        </div>
        <h1 className="font-display mt-6 text-4xl">Hang tight, {guest.name}</h1>
        <p className="mt-2 text-fg-2">Waiting for the host to let you into room {code}.</p>
        <Spinner className="mt-6" />
        <button type="button" onClick={() => void Api.guestLeave().then(() => useRoom.setState({ guest: null }))} className="mt-8 text-sm text-fg-3 hover:text-fg">
          Cancel
        </button>
      </Screen>
    )
  }

  const ended = guest?.code === code && (guest.status === 'denied' || guest.status === 'closed')
  return (
    <Screen>
      <JukeboxIcon className="h-16 w-16 text-brand" />
      <h1 className="mt-4">
        <Wordmark className="text-5xl" />
      </h1>
      <p className="mt-2 text-fg-2">
        Join jukebox room <b className="text-fg">{code}</b> to add songs and vote on what plays next.
      </p>
      {ended && (
        <p className="mt-4 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-fg-2">
          {guest?.status === 'closed' ? 'The host ended this room. Thanks for adding songs!' : 'The host didn’t let you in this time.'}
        </p>
      )}
      {/* An ended room can't be joined again; a "not this time" can ask again */}
      {!(ended && guest?.status === 'closed') && (
      <form
        className="mt-8 w-full space-y-3"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          try {
            const g = await Api.guestJoin(code, name)
            try {
              localStorage.setItem(NAME_KEY, name.trim())
            } catch {}
            useRoom.setState({ guest: g })
            connect()
          } catch (err) {
            setError((err as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={24}
          autoComplete="nickname"
          placeholder="Your name"
          className="touch-lg w-full rounded-2xl border border-line bg-surface px-5 py-4 text-center text-xl outline-none focus:border-brand"
        />
        <button type="submit" disabled={!name.trim() || busy} className="touch-lg font-display flex w-full items-center justify-center gap-2 rounded-2xl bg-brand py-4 text-2xl text-black disabled:opacity-50">
          {busy && <Spinner className="h-5 w-5 text-black" />} Ask to Join
        </button>
      </form>
      )}
      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
      <button type="button" onClick={onSignIn} className="mt-8 text-sm text-fg-3 hover:text-fg">
        Have access to this Plex server? Sign in instead
      </button>
    </Screen>
  )
}

/** A let-in guest's whole app: the room, plus searching and browsing the host's library (no playlists, no playback). */
function GuestShell({ code }: { code: string }) {
  const room = useRoom((s) => s.room)
  const layout = useLayout()
  const onRoomPage = useLocation().pathname.startsWith('/room/')
  // Same rules as signed-in guests: Drive is built around the room, and browsing keeps the room's bar in view
  if (layout === 'drive' && room && !onRoomPage)
    return (
      <>
        <AmbientGlow drive />
        <GuestDriveView room={room} />
      </>
    )
  const tabs = [
    { to: `/room/${code}`, label: 'Room', icon: JukeboxIcon },
    { to: '/search', label: 'Search', icon: Search },
    { to: '/library', label: 'Library', icon: Library },
  ]
  return (
    <div className="relative z-10 flex h-dvh flex-col">
      <AmbientGlow />
      <header className="safe-t relative z-20 flex items-center gap-3 border-b border-line/60 bg-canvas px-4 pb-3">
        <Wordmark className="text-2xl" />
        <span className="ml-auto min-w-0 truncate rounded-full border border-brand/50 bg-brand-surface px-3 py-1 text-sm text-brand">
          {room?.name ?? 'Jukebox'} · {code}
        </span>
        <LeaveRoomButton
          onLeave={() =>
            // Drops this device's pass (the host sees you go) and the room connection; joining again asks for a name
            void Api.guestLeave().finally(() => {
              useRoom.getState().leave()
              useRoom.setState({ guest: null })
            })
          }
        />
      </header>
      <main className="relative z-10 min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4">
        <Routes>
          <Route path="/room/:code" element={<GuestRoomPage guest />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/artists" element={<ArtistsPage />} />
          <Route path="/artists/:id" element={<ArtistPage />} />
          <Route path="/albums" element={<AlbumsPage />} />
          <Route path="/albums/:id" element={<AlbumPage />} />
          <Route path="/genres" element={<GenresPage />} />
          <Route path="/genres/:id" element={<GenrePage />} />
          <Route path="*" element={<Navigate to={`/room/${code}`} replace />} />
        </Routes>
      </main>
      {room && !onRoomPage && (
        <div className="relative z-20 bg-canvas/85 pt-2 backdrop-blur-xl">
          <RoomNowBar st={room} variant={layout === 'mobile-portrait' ? 'mini' : 'bar'} />
        </div>
      )}
      <nav className="safe-b relative z-20 grid grid-cols-3 border-t border-line/70 bg-canvas/90 backdrop-blur-xl">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} className={({ isActive }) => cx('touch-lg flex flex-col items-center gap-1 py-2.5 text-xs', isActive ? 'text-brand' : 'text-fg-3')}>
            <t.icon className="h-6 w-6" />
            {t.label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

/** Host side: "Sam wants to join" prompts, on top of everything (Drive included). */
export function GuestRequests() {
  const pending = useRoom((s) => s.pendingGuests)
  const decide = useRoom((s) => s.decideGuest)
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-28 z-[96] flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {pending.slice(0, 3).map((g: GuestInfo) => (
          <motion.div
            key={g.id}
            layout
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.96 }}
            className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-2xl border border-brand/50 bg-elevated p-3 shadow-2xl"
          >
            {g.thumb ? <img src={g.thumb} alt="" className="h-11 w-11 shrink-0 rounded-full" /> : <JukeboxIcon className="h-8 w-8 shrink-0 text-brand" />}
            <div className="min-w-0 flex-1">
              <div className="truncate text-lg font-semibold">{g.name}</div>
              <div className="text-sm text-fg-3">wants to join your jukebox</div>
            </div>
            <button type="button" aria-label={`Don't let ${g.name} in`} onClick={() => decide(g.id, false)} className="touch-lg grid h-12 w-12 place-items-center rounded-full border border-line text-fg-2 hover:text-red-400">
              <X className="h-5 w-5" />
            </button>
            <button type="button" onClick={() => decide(g.id, true)} className="touch-lg font-display flex h-12 items-center gap-1.5 rounded-full bg-brand px-4 text-lg text-black">
              <Check className="h-5 w-5" /> Let In
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
