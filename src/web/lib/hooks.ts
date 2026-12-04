import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSettings } from '../store/settings'
import { isDriving, resumeDrive, useDriveMode } from './driving'
import { isTesla } from './format'

export type Layout = 'desktop' | 'tesla' | 'drive' | 'mobile-portrait' | 'mobile-landscape'

function viewport() {
  return `${window.innerWidth}x${window.innerHeight}`
}
function subscribe(cb: () => void) {
  window.addEventListener('resize', cb)
  window.addEventListener('orientationchange', cb)
  return () => {
    window.removeEventListener('resize', cb)
    window.removeEventListener('orientationchange', cb)
  }
}

/**
 * Picks one of the five layouts:
 *  - drive:            Tesla browser while driving (windowed beside the car view), or forced in Settings
 *  - tesla:            Tesla browser full screen — desktop layout with bigger touch targets
 *  - mobile-portrait:  phones upright
 *  - mobile-landscape: phones on their side (short viewport)
 *  - desktop:          everything else
 */
export function useLayout(): Layout {
  const vp = useSyncExternalStore(subscribe, viewport)
  const pref = useSettings((s) => s.layout)
  const [w, h] = vp.split('x').map(Number)
  const tesla = isTesla()
  const driveMode = useDriveMode()
  // Phones: Drive only makes sense sideways; upright always gets the phone layout
  if (isPhone(w, h)) {
    if (h >= w) return 'mobile-portrait'
    // Auto & Drive: sideways = Drive. "Full" keeps the browsing layout sideways.
    return pref === 'desktop' ? 'mobile-landscape' : 'drive'
  }
  if (pref === 'drive') return 'drive'
  // The car is being driven: the glanceable Drive screen (unless you stepped out of it for this drive)
  if (tesla && driveMode) return 'drive'
  if (pref === 'desktop') return tesla ? 'tesla' : 'desktop'
  if (tesla) {
    // Tesla's browser in its non-fullscreen view leaves the car visualization beside it; that narrower window
    // gets the glanceable drive layout. (The car may report its screen as the window size, so a plain width
    // cut-off too: the full-screen browser is wider than 1500 px.)
    return w < 1500 || w < screen.width * 0.8 ? 'drive' : 'tesla'
  }
  if (w < 768) return 'mobile-portrait'
  return 'desktop'
}

/** Applies System/Dark/Light and keeps it in sync with the OS. */
export function useTheme() {
  const theme = useSettings((s) => s.theme)
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)')
    const apply = () => {
      const r = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme
      document.documentElement.setAttribute('data-theme', r)
      document.querySelector('#theme-color')?.setAttribute('content', r === 'light' ? '#F4F7F5' : '#090A0B')
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
}

/** useState kept for the browser session: a page comes back as you left it (the Bookshelf's view, say). */
export function useSessionState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(`llamaamp:${key}`)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })
  const set = useCallback(
    (next: T) => {
      setV(next)
      try {
        sessionStorage.setItem(`llamaamp:${key}`, JSON.stringify(next))
      } catch {}
    },
    [key],
  )
  return [v, set]
}

/** How long a popup left alone stays open on a player */
export const PLAYER_POPUP_MS = 6000

/** Inside a player view (the full player, the player bar's controls; Drive always): popups there close themselves. */
export const PlayerPopups = createContext(false)

/** On a player (PlayerPopups, or Drive): an open popup left alone closes itself (fading away) after ms. Any touch,
 *  drag, scroll or key starts the wait again, so one being used stays. Elsewhere it does nothing. */
export function useIdleClose(open: boolean, onClose: () => void, ms = PLAYER_POPUP_MS) {
  const onPlayer = useContext(PlayerPopups)
  const drive = useLayout() === 'drive' || onPlayer
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open || !drive) return
    let t = setTimeout(() => closeRef.current(), ms)
    const again = () => {
      clearTimeout(t)
      t = setTimeout(() => closeRef.current(), ms)
    }
    const events = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'input', 'scroll'] as const
    for (const e of events) document.addEventListener(e, again, { capture: true, passive: true })
    return () => {
      clearTimeout(t)
      for (const e of events) document.removeEventListener(e, again, { capture: true })
    }
  }, [open, drive, ms])
}

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

// What a page showed last (useAsync's cache key): in memory, and in sessionStorage so it outlives a reload of the
// app (iOS can reload a home-screen app on Back). Coming back to a page shows it at once, where you left it.
const shown = new Map<string, unknown>()
const STORE = 'llamaamp:shown:'
function cached<T>(key: string | undefined): T | undefined {
  if (!key) return undefined
  if (shown.has(key)) return shown.get(key) as T
  try {
    const raw = sessionStorage.getItem(STORE + key)
    if (raw) {
      const v = JSON.parse(raw) as T
      shown.set(key, v)
      return v
    }
  } catch {}
  return undefined
}
function remember(key: string | undefined, v: unknown) {
  if (!key) return
  shown.set(key, v)
  try {
    const raw = JSON.stringify(v)
    if (raw.length < 1_500_000) sessionStorage.setItem(STORE + key, raw)
  } catch {}
}

/** Tiny fetch hook with cancellation. With a cache key, the last result shows at once (loading stays false) while
 *  a fresh one loads in the background. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], cacheKey?: string): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data: T | undefined; error: string | null; loading: boolean }>(() => {
    const data = cached<T>(cacheKey)
    return { data, error: null, loading: data === undefined }
  })
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    const had = cached<T>(cacheKey)
    setState((s) => (had !== undefined ? { data: had, error: null, loading: false } : { ...s, loading: true, error: null }))
    fn().then(
      (data) => {
        remember(cacheKey, data)
        if (live) setState({ data, error: null, loading: false })
      },
      (e: Error) => live && setState((s) => ({ data: had !== undefined ? s.data : undefined, error: e.message, loading: false })),
    )
    return () => {
      live = false
    }
    // biome-ignore lint/correctness/useExhaustiveDependencies: caller-supplied deps
  }, [...deps, n, cacheKey])
  return { ...state, reload: () => setN((x) => x + 1) }
}

export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

/** True on short screens (phones in landscape) — for components that take size props. */
export function useShort(): boolean {
  const vp = useSyncExternalStore(subscribe, viewport)
  return Number(vp.split('x')[1]) < SHORT_PX
}

/** A phone (not a tablet/Tesla) — Drive mode is only offered sideways on these. */
export function isPhone(w = window.innerWidth, h = window.innerHeight): boolean {
  return !isTesla() && matchMedia('(pointer: coarse)').matches && Math.min(w, h) < PHONE_PX
}

/** Breakpoints (keep SHORT_PX in sync with `@custom-variant short` in styles.css). */
const PHONE_PX = 520
const SHORT_PX = 560

/** Open the player: the full player when parked; while driving, Drive instead (no full player on the move). */
export function useOpenPlayer() {
  const nav = useNavigate()
  return useCallback(() => {
    if (isTesla() && isDriving()) resumeDrive()
    else nav('/now')
  }, [nav])
}

/** A seek slider: shows the drag while it's held, and seeks when it's let go. The car's browser doesn't always deliver
 *  a release to the slider itself (it froze there, stuck "dragging"), so any sign of a release, anywhere, ends it. */
export function useScrub(commit: (v: number) => void) {
  const [drag, setDrag] = useState<number | null>(null)
  const latest = useRef(commit)
  latest.current = commit
  const ref = useCallback((el: HTMLInputElement | null) => {
    if (!el) return
    let moved = false
    const input = () => {
      moved = true
    }
    const done = () => {
      if (!moved) return
      moved = false
      latest.current(Number(el.value))
      setDrag(null)
    }
    const releases = ['pointerup', 'pointercancel', 'mouseup', 'touchend', 'touchcancel', 'blur']
    el.addEventListener('input', input)
    el.addEventListener('change', done)
    for (const t of releases) window.addEventListener(t, done, true)
    return () => {
      el.removeEventListener('input', input)
      el.removeEventListener('change', done)
      for (const t of releases) window.removeEventListener(t, done, true)
    }
  }, [])
  return { drag, setDrag, ref }
}
