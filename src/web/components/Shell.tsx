import { BarChart3, BookOpen, Car, Disc3, Home, Library, ListMusic, Mic2, Search, Settings, Tags } from 'lucide-react'
import { Wordmark } from './Wordmark'
import { useCallback, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { OfflineBanner } from './Downloads'
import { NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { isPhone, type Layout, useLayout } from '../lib/hooks'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { useSettings } from '../store/settings'
import { AmbientGlow } from './Ambient'
import { useMe } from './AuthGate'
import { DriveView, GuestDriveView } from './Drive'
import { DjPill, HostPanel, RoomPill } from './Room'
import { Controls, MiniPlayer, NowPlayingMeta, Scrubber, TransportBar } from './Transport'
import { ClearButton, Cover, cx, Modal, JukeboxIcon } from './ui'
import { routeChrome } from '../lib/routes'
import { RoomNowBar, useGuestRoom } from './RoomPlayer'
import { stopPreview } from '../audio/preview'

/** Jukebox and DJ are music-only: their top-bar pills hide on audiobook screens (the room pill stays while a room
 *  is live, so you can still get to it). */
function useMusicPills() {
  const libs = useLibs()
  const path = useLocation().pathname
  const book = usePlayer((s) => !!s.book)
  const inRoom = useRoom((s) => !!s.room)
  const bookScreen = path.startsWith('/books') || (path === '/now' && book)
  return { dj: libs.music && !bookScreen, room: libs.music && (!bookScreen || inRoom) }
}

/** Count bubble on a nav icon: Rooms shows how many jukebox rooms are open right now. */
function NavBadge({ to }: { to: string }) {
  const rooms = useRoom((s) => s.rooms.length)
  const n = to === '/rooms' ? rooms : 0
  if (!n) return null
  return (
    <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-bold leading-none text-black tabular-nums">
      {n}
    </span>
  )
}

type Needs = 'music' | 'books' | undefined
type NavItem = { to: string; label: string; icon: React.ComponentType<{ className?: string }>; end?: boolean; needs?: Needs }

const NAV: NavItem[] = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/playlists', label: 'Playlists', icon: ListMusic, needs: 'music' },
  { to: '/artists', label: 'Artists', icon: Mic2, needs: 'music' },
  { to: '/albums', label: 'Albums', icon: Disc3, needs: 'music' },
  { to: '/genres', label: 'Genres', icon: Tags, needs: 'music' },
  { to: '/books', label: 'Audiobooks', icon: BookOpen, needs: 'books' },
  { to: '/rooms', label: 'Rooms', icon: JukeboxIcon, needs: 'music' },
  { to: '/stats', label: 'Your Stats', icon: BarChart3 },
]

/** Which libraries this account has linked (Settings → Libraries). */
function useLibs() {
  const { me } = useMe()
  return { music: !!me.sectionId, books: !!me.bookSectionId }
}

function useNav(items: NavItem[]): NavItem[] {
  const libs = useLibs()
  const visible = items.filter((n) => !n.needs || libs[n.needs])
  // Audiobooks-only: Home *is* the bookshelf, so drop the duplicate entry and relabel Home
  if (!libs.music && libs.books) {
    return visible.filter((n) => n.to !== '/books').map((n) => (n.to === '/' ? { ...n, label: 'Bookshelf', icon: BookOpen } : n))
  }
  return visible
}

// Where each page was scrolled to, by history entry (sessionStorage: it outlives a reload of the app on Back)
const SCROLLS = 'llamaamp:scroll'
function scrolls(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(SCROLLS) ?? '{}')
  } catch {
    return {}
  }
}

/** A new page starts at the top of the scrolling area; Back and Forward return to where you were on it, once the
 *  page is tall enough again. The player always opens at the top. */
function useScrollReset(ref: RefObject<HTMLElement | null>) {
  const { pathname, key } = useLocation()
  const navType = useNavigationType()
  // Remember this page's place as it scrolls
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let frame = 0
    const save = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const all = scrolls()
        all[key] = el.scrollTop
        const keys = Object.keys(all)
        for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete all[k]
        try {
          sessionStorage.setItem(SCROLLS, JSON.stringify(all))
        } catch {}
      })
    }
    el.addEventListener('scroll', save, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', save)
    }
  }, [key, ref])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const want = navType === 'POP' && pathname !== '/now' ? (scrolls()[key] ?? 0) : 0
    el.scrollTo({ top: want })
    if (!want) return
    // The page may still be loading: keep trying until it's tall enough, or you scroll yourself
    let frame = 0
    const until = Date.now() + 3000
    const stop = () => cancelAnimationFrame(frame)
    const tryIt = () => {
      if (el.scrollHeight - el.clientHeight >= want - 1) return el.scrollTo({ top: want })
      if (Date.now() < until) frame = requestAnimationFrame(tryIt)
    }
    frame = requestAnimationFrame(tryIt)
    el.addEventListener('touchstart', stop, { passive: true, once: true })
    el.addEventListener('wheel', stop, { passive: true, once: true })
    return () => {
      stop()
      el.removeEventListener('touchstart', stop)
      el.removeEventListener('wheel', stop)
    }
  }, [pathname, key, navType, ref])
}

function SearchBox({ className, autoFocus }: { className?: string; autoFocus?: boolean }) {
  const nav = useNavigate()
  // The long prompt only when it fits (it's about 340 px wide with the box's icons)
  const [roomy, setRoomy] = useState(true)
  const measure = useCallback((el: HTMLInputElement | null) => {
    if (!el) return
    const ro = new ResizeObserver(() => setRoomy(el.clientWidth >= 340))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const loc = useLocation()
  const [q, setQ] = useState(() => new URLSearchParams(loc.search).get('q') ?? '')
  useEffect(() => {
    if (!loc.pathname.startsWith('/search')) setQ('')
  }, [loc.pathname])
  return (
    <form
      className={cx('relative', className)}
      onSubmit={(e) => {
        e.preventDefault()
        if (q.trim()) nav(`/search?q=${encodeURIComponent(q.trim())}`)
      }}
    >
      <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3" />
      <input
        ref={measure}
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => {
          setQ(e.target.value)
          if (e.target.value.trim().length > 1) nav(`/search?q=${encodeURIComponent(e.target.value.trim())}`, { replace: loc.pathname === '/search' })
        }}
        placeholder={roomy ? 'Search Library, Artists, Playlists...' : 'Search'}
        className="touch-lg h-11 w-full rounded-full border border-line bg-surface pl-11 pr-11 text-[15px] outline-none transition-colors placeholder:text-fg-3 focus:border-brand/60"
      />
      <ClearButton
        show={!!q}
        onClear={() => {
          setQ('')
          if (loc.pathname === '/search') nav('/search', { replace: true })
        }}
      />
    </form>
  )
}

function Avatar() {
  const { me } = useMe()
  return (
    <NavLink to="/settings" className="touch-lg grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-elevated" title="Settings">
      {me.thumb ? <img src={me.thumb} alt={me.username} className="h-full w-full object-cover" /> : <Settings className="h-5 w-5 text-fg-2" />}
    </NavLink>
  )
}

/** Desktop & Tesla fullscreen — the wireframe layout. */
function DesktopShell({ layout, openRoom }: { layout: Layout; openRoom: () => void }) {
  const pills = useMusicPills()
  const mainRef = useRef<HTMLElement>(null)
  useScrollReset(mainRef)
  const nav = useNav(NAV)
  const libs = useLibs()
  const set = useSettings((s) => s.set)
  const chrome = useChrome()
  return (
    <div className="relative z-10 grid h-dvh grid-rows-[auto_minmax(0,1fr)_auto]">
      <header className="flex items-center gap-4 border-b border-line/70 bg-canvas/60 px-5 py-3 backdrop-blur-xl">
        <NavLink to="/" className="shrink-0 max-[600px]:hidden min-[1100px]:w-[208px]"><Wordmark className="text-3xl" /></NavLink>
        {libs.music ? <SearchBox className="min-w-0 max-w-2xl flex-1" /> : <div className="flex-1" />}
        <div className="ml-auto flex items-center gap-3">
          {pills.dj && <DjPill large={layout === 'tesla'} />}
          {pills.room && <RoomPill onClick={openRoom} large={layout === 'tesla'} />}
          <Avatar />
        </div>
      </header>
      <div className="grid min-h-0 grid-cols-[76px_minmax(0,1fr)] min-[1100px]:grid-cols-[240px_minmax(0,1fr)]">
        <nav className="flex min-h-0 flex-col gap-6 overflow-y-auto border-r border-line/70 bg-canvas/40 p-2.5 backdrop-blur-xl min-[1100px]:p-4">
          <div className="flex flex-col gap-0.5">
            <div className="font-display mb-1 hidden px-3 text-sm text-fg-3 min-[1100px]:block">Nav</div>
            {nav.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                title={n.label}
                className={({ isActive }) =>
                  cx(
                    'touch-lg flex items-center justify-center gap-3 rounded-xl px-3 py-2.5 font-medium transition-colors short:py-1.5 min-[1100px]:justify-start',
                    isActive ? 'bg-brand-surface text-brand' : 'text-fg-2 hover:bg-elevated hover:text-fg',
                  )
                }
              >
                <span className="relative">
                  <n.icon className="h-5 w-5" />
                  <NavBadge to={n.to} />
                </span>
                <span className="sr-only min-[1100px]:not-sr-only">{n.label}</span>
              </NavLink>
            ))}
          </div>
          <button
            type="button"
            title="Drive Mode"
            onClick={() => set({ layout: 'drive' })}
            className="touch-lg font-display mt-auto flex shrink-0 items-center justify-center gap-2 rounded-xl border border-line py-2.5 text-lg text-fg-2 hover:border-brand/60 hover:text-fg"
          >
            <Car className="h-5 w-5" /> <span className="sr-only min-[1100px]:not-sr-only">Drive Mode</span>
          </button>
        </nav>
        <main ref={mainRef} className="min-h-0 overflow-y-auto px-6 py-6 xl:px-10">
          <OfflineBanner />
          <Outlet />
        </main>
      </div>
      {/* The player page has its own controls; a guest in a room gets the room's bar instead */}
      {chrome.inGuestRoom ? chrome.guestRoom && <RoomNowBar st={chrome.guestRoom} variant="bar" /> : chrome.miniPlayer && <TransportBar />}
    </div>
  )
}

const TABS: NavItem[] = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/search', label: 'Search', icon: Search, needs: 'music' },
  { to: '/library', label: 'Library', icon: Library, needs: 'music' },
  { to: '/books', label: 'Books', icon: BookOpen, needs: 'books' },
  { to: '/rooms', label: 'Rooms', icon: JukeboxIcon, needs: 'music' },
  { to: '/stats', label: 'Stats', icon: BarChart3 },
]

/** Phone tab bar: five slots max; Stats only gets a tab when there's room (audiobooks-only). */
function useTabs(): NavItem[] {
  const t = useNav(TABS)
  return t.length > 5 ? t.filter((x) => x.to !== '/stats') : t
}

/** Phones held upright. */
function MobilePortraitShell({ openRoom }: { openRoom: () => void }) {
  const pills = useMusicPills()
  const mainRef = useRef<HTMLElement>(null)
  useScrollReset(mainRef)
  const tabs = useTabs()
  const libs = useLibs()
  const chrome = useChrome()
  return (
    <div className="relative z-10 flex h-dvh flex-col">
      {!chrome.bare && (
        <header className="safe-t relative z-20 flex items-center gap-2 border-b border-line/60 bg-canvas px-4 pb-3 max-[389px]:px-3">
          <NavLink to="/" className="shrink-0"><Wordmark className="text-[26px] max-[389px]:text-[21px]" /></NavLink>
          <div className="ml-auto flex items-center gap-2 max-[389px]:gap-1.5 max-[389px]:[&_button]:!px-2.5">
            {pills.dj && <DjPill compact />}
            {pills.room && <RoomPill onClick={openRoom} compact />}
            <Avatar />
          </div>
        </header>
      )}
      <main ref={mainRef} className={cx('min-h-0 flex-1 overflow-y-auto', chrome.bare ? 'safe-t' : 'px-4 pb-4 pt-4')}>
        {!chrome.bare && <OfflineBanner />}
        <Outlet />
      </main>
      <div className="safe-b border-t border-line/70 bg-canvas/85 backdrop-blur-xl">
        {chrome.inGuestRoom
          ? chrome.guestRoom && <div className="pt-2"><RoomNowBar st={chrome.guestRoom} variant="mini" /></div>
          : chrome.miniPlayer && <div className="pt-2"><MiniPlayer /></div>}
        <nav className="grid" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              className={({ isActive }) => cx('touch-lg flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium', isActive ? 'text-brand' : 'text-fg-3')}
            >
              <span className="relative">
                <t.icon className="h-6 w-6" />
                <NavBadge to={t.to} />
              </span>
              {t.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  )
}

function DriveToggle() {
  const set = useSettings((s) => s.set)
  return (
    <button type="button" title="Drive Mode" aria-label="Drive Mode" onClick={() => set({ layout: 'auto' })} className="touch-lg grid h-11 w-11 place-items-center rounded-xl text-fg-3 hover:text-fg">
      <Car className="h-5 w-5" />
    </button>
  )
}

/** Phones on their side: icon rail · content · compact now-playing column. */
function MobileLandscapeShell() {
  const mainRef = useRef<HTMLElement>(null)
  useScrollReset(mainRef)
  const tabs = useTabs()
  const cur = usePlayer((s) => s.current)
  const chrome = useChrome()
  return (
    <div className="safe-x relative z-10 grid h-dvh grid-cols-[64px_minmax(0,1fr)_auto] grid-rows-[minmax(0,1fr)]">
      <nav className="flex min-h-0 flex-col items-center overflow-y-auto border-r border-line/70 bg-canvas/70 py-1 backdrop-blur-xl">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            title={t.label}
            className={({ isActive }) => cx('touch-lg grid h-11 w-11 place-items-center rounded-xl', isActive ? 'bg-brand-surface text-brand' : 'text-fg-3')}
          >
            <span className="relative">
              <t.icon className="h-5 w-5" />
              <NavBadge to={t.to} />
            </span>
          </NavLink>
        ))}
        <div className="mt-auto flex flex-col items-center">
          <DriveToggle />
          <Avatar />
        </div>
      </nav>
      <main ref={mainRef} className="min-h-0 overflow-y-auto px-4 py-3">
        <OfflineBanner />
        <Outlet />
      </main>
      {chrome.guestRoom && (
        <aside className="flex w-[clamp(220px,34vw,320px)] flex-col items-center justify-center gap-2 border-l border-line/70 bg-surface/70 px-4 py-2 backdrop-blur-xl">
          <RoomNowBar st={chrome.guestRoom} variant="column" />
        </aside>
      )}
      {cur && chrome.miniPlayer && !chrome.inGuestRoom && (
        <aside className="flex w-[clamp(220px,34vw,320px)] flex-col items-center justify-center gap-2 border-l border-line/70 bg-surface/70 px-4 py-2 backdrop-blur-xl">
          <NavLink to="/now" className="w-[min(100%,42dvh)]">
            <Cover thumb={cur.thumb} size={400} className="aspect-square w-full rounded-xl" />
          </NavLink>
          <div className="w-full text-center">
            <NowPlayingMeta />
          </div>
          <Scrubber />
          <Controls extras={false} />
        </aside>
      )}
    </div>
  )
}

/** The route's chrome, plus the room you're a guest in: then every player spot shows the room instead of
 *  your own player (not on the room page itself, which is all room already). */
function useChrome() {
  const loc = useLocation()
  const chrome = routeChrome(loc.pathname)
  const guestRoom = useGuestRoom()
  return { ...chrome, guestRoom: guestRoom && !loc.pathname.startsWith('/room/') ? guestRoom : null, inGuestRoom: !!guestRoom }
}

export function AppShell() {
  const layout = useLayout()
  const [roomOpen, setRoomOpen] = useState(false)
  const loc = useLocation()
  // A song preview stops when you go to another page
  useEffect(() => stopPreview(), [loc.pathname])
  useEffect(() => {
    const cl = document.documentElement.classList
    for (const c of [...cl]) if (c.startsWith('layout-')) cl.remove(c)
    cl.add(`layout-${layout}`)
  }, [layout])

  // A guest in someone's room gets Drive built around the room instead of their own player
  const guestRoom = useGuestRoom()
  const { driveExempt } = routeChrome(loc.pathname)
  let body: ReactNode
  if (layout === 'drive' && !driveExempt) body = guestRoom ? <GuestDriveView room={guestRoom} /> : <DriveView openRoom={() => setRoomOpen(true)} />
  else if (layout === 'mobile-portrait') body = <MobilePortraitShell openRoom={() => setRoomOpen(true)} />
  // A page that opts out of Drive (the room page) on a sideways phone: the phone's sideways layout
  else if (layout === 'mobile-landscape' || (layout === 'drive' && isPhone())) body = <MobileLandscapeShell />
  else body = <DesktopShell layout={layout === 'drive' ? 'tesla' : layout} openRoom={() => setRoomOpen(true)} />

  return (
    <>
      <AmbientGlow drive={layout === 'drive' && !driveExempt} />
      {body}
      <Modal open={roomOpen} onClose={() => setRoomOpen(false)}>
        <HostPanel onClose={() => setRoomOpen(false)} />
      </Modal>
    </>
  )
}

export { SearchBox }
