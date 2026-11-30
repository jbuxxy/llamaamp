import { useEffect, useState } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AmbientDriver } from './components/Ambient'
import { AuthGate, useMe } from './components/AuthGate'
import { LibraryPicker } from './components/Books'
import { useLlamaStyle } from './components/DjOverlay'
import { Onboarding, walkthroughDue } from './components/Onboarding'
import { AppShell } from './components/Shell'
import { Toasts } from './components/ui'
import { useTheme } from './lib/hooks'
import { useKeepAwake } from './lib/wakelock'
import {
  AlbumPage,
  AlbumsPage,
  ArtistPage,
  ArtistsPage,
  GenrePage,
  GenresPage,
  HomePage,
  LibraryPage,
  PlaylistPage,
  PlaylistsPage,
  SearchPage,
} from './pages/Library'
import { NowPlayingPage } from './pages/NowPlaying'
import { GuestRoomPage, RoomsPage } from './pages/Rooms'
import { SettingsPage } from './pages/Settings'
import { BookPage, BookshelfPage, FinishedBooksPage } from './pages/Books'
import { AbsBookRedirect } from './pages/AbsBook'
import { StatsPage } from './pages/Stats'
import { restorePlayer } from './store/player'
import './store/book'
import './store/persist'
import './store/nowplaying'
import { GuestRequests } from './components/GuestJoin'
import { KeepOpenPrompt } from './components/KeepOpen'
import { PlayerOpener } from './components/PlayerOpener'
import { SeriesNext } from './components/SeriesNext'
import { PlaylistPicker } from './components/Playlists'
import { watchDriving } from './lib/driving'
import { useRoom } from './store/room'
import { useSettings } from './store/settings'
import { AvatarPickerModal } from './components/AvatarPicker'

function Connected() {
  const connect = useRoom((s) => s.connect)
  const { me } = useMe()
  const [pick, setPick] = useState(false)
  useEffect(() => connect(), [connect])
  useKeepAwake()
  useLlamaStyle()
  useEffect(() => {
    void restorePlayer()
    watchDriving() // Tesla: gear + GPS, so Drive comes up on its own
  }, [])
  // First sign-in: pick an avatar (once; after the library question if there is one)
  const [avatarDone, setAvatarDone] = useState(false)
  const onboarded = useSettings((s) => s.onboarded) // after the welcome walkthrough, when there is one, not on top of it
  const askAvatar = me.avatar === null && !pick && !avatarDone && !walkthroughDue(onboarded)
  // First sign-in with several libraries: ask which is music and which is audiobooks
  useEffect(() => {
    if (!me.librariesConfirmed && me.sections.length > 1) setPick(true)
  }, [me.librariesConfirmed, me.sections.length])
  return (
    <>
      <LibraryPicker
        me={me}
        open={pick}
        onClose={() => setPick(false)}
        onSaved={() => {
          setPick(false)
          location.reload()
        }}
      />
      {askAvatar && <AvatarPickerModal open first onClose={() => setAvatarDone(true)} />}
    </>
  )
}

/** Audiobooks-only accounts land on the bookshelf; everyone else gets the music home. */
function HomeRoute() {
  const { me } = useMe()
  return !me.sectionId && me.bookSectionId ? <BookshelfPage /> : <HomePage />
}

export function App() {
  useTheme()
  return (
    <BrowserRouter>
      <div className="status-band" aria-hidden />
      <Toasts />
      <AuthGate>
        {/* The walkthrough (what it is, installing it as an app) once signed in, not on the landing page */}
        <Onboarding />
        <Connected />
        <PlaylistPicker />
        <GuestRequests />
        <KeepOpenPrompt />
        <PlayerOpener />
        <SeriesNext />
        <AmbientDriver />
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<HomeRoute />} />
            <Route path="now" element={<NowPlayingPage />} />
            <Route path="search" element={<SearchPage />} />
            <Route path="library" element={<LibraryPage />} />
            <Route path="playlists" element={<PlaylistsPage />} />
            <Route path="playlists/:id" element={<PlaylistPage />} />
            <Route path="artists" element={<ArtistsPage />} />
            <Route path="artists/:id" element={<ArtistPage />} />
            <Route path="albums" element={<AlbumsPage />} />
            <Route path="albums/:id" element={<AlbumPage />} />
            <Route path="genres" element={<GenresPage />} />
            <Route path="genres/:id" element={<GenrePage />} />
            <Route path="rooms" element={<RoomsPage />} />
            <Route path="room/:code" element={<GuestRoomPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="books" element={<BookshelfPage />} />
            <Route path="books/finished" element={<FinishedBooksPage />} />
            <Route path="books/abs/:absId" element={<AbsBookRedirect />} />
            <Route path="books/:id" element={<BookPage />} />
            <Route path="stats" element={<StatsPage />} />
            <Route path="*" element={<HomePage />} />
          </Route>
        </Routes>
      </AuthGate>
    </BrowserRouter>
  )
}
