import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Wordmark } from './Wordmark'
import type { Me } from '@/shared/types'
import { ApiError, AUTH_EXPIRED, Api } from '../lib/api'
import { onReconnect } from '../offline/net'
import { useRoom } from '../store/room'
import { consumeQueryFlag, pollLogin, startLogin, takeReturnPath } from '../lib/plex-login'
import { AmbientGlow } from './Ambient'
import { DjLlama } from './ReadingLlama'
import { GuestGate } from './GuestJoin'
import { QrCode } from './Room'
import { Spinner } from './ui'
import { createContext, useContext } from 'react'

/** The signed-in account, from the last time the server answered */
const ME_KEY = 'llamaamp:me'
let fromCache = false

const MeContext = createContext<{ me: Me; refresh: () => void } | null>(null)
export const useMe = () => {
  const c = useContext(MeContext)
  if (!c) throw new Error('useMe outside AuthGate')
  return c
}

function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <rect width="64" height="64" rx="16" fill="#14171A" />
      {[10, 19, 28, 37, 46].map((x, i) => (
        <rect key={x} x={x} y={[30, 18, 10, 22, 34][i]} width="7" height={[24, 36, 44, 32, 20][i]} rx="3.5" fill={i === 2 ? '#4ADE80' : '#22C55E'} />
      ))}
    </svg>
  )
}

/** No typing: a QR code to scan, or a plex.tv/link code, shown at once, renewed when it runs out, polled until a phone enters it. */
function LinkCard({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState<string | null>(null)
  const [qrUrl, setQrUrl] = useState<string | null>(null)
  const [left, setLeft] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const done = useRef(onDone) // the latest, without starting a new code when it changes
  done.current = onDone
  useEffect(() => {
    let live = true
    let poll: ReturnType<typeof setTimeout> | undefined
    let tick: ReturnType<typeof setInterval> | undefined
    Api.linkPlex().then(
      (r) => {
        if (!live) return
        setCode(r.code)
        setQrUrl(r.qrUrl)
        const until = Date.now() + r.expiresIn * 1000
        const step = () => {
          const ms = Math.max(0, until - Date.now())
          setLeft(ms)
          if (!ms) setRound((n) => n + 1) // a fresh code in its place
        }
        step()
        tick = setInterval(step, 1000)
        const check = async () => {
          try {
            const s = await Api.pollPlex()
            if (!live) return
            if (s.status === 'complete') return done.current()
          } catch (e) {
            if (!live) return
            setError((e as Error).message)
            return setRound((n) => n + 1)
          }
          poll = setTimeout(check, 2000)
        }
        poll = setTimeout(check, 2000)
      },
      () => {
        if (!live) return
        setCode(null)
        setQrUrl(null)
      },
    )
    return () => {
      live = false
      clearTimeout(poll)
      clearInterval(tick)
    }
  }, [round])
  const m = Math.floor(left / 60000)
  const s = String(Math.floor(left / 1000) % 60).padStart(2, '0')
  return (
    <aside aria-label="Sign in with your phone" className="relative z-10 flex w-full max-w-sm flex-col items-center rounded-3xl border border-line bg-surface/80 p-6 text-center backdrop-blur">
      <span className="font-display text-sm tracking-[0.2em] text-brand">NO KEYBOARD</span>
      <h2 className="font-display mt-1 text-3xl">Sign In with Your Phone</h2>
      <p className="mb-3 mt-2 text-fg-2">Scan this with its camera</p>
      {qrUrl ? <QrCode text={qrUrl} size={208} label="QR code that opens Plex sign-in on your phone" /> : <div className="size-52" />}
      <p className="mt-4 text-fg-2">
        Or go to <b className="text-fg">plex.tv/link</b> and enter
      </p>
      <div className="font-display mt-3 flex gap-2">
        {(code || '····').split('').map((ch, i) => (
          <span key={i} className="grid h-14 w-12 place-items-center rounded-xl border border-line bg-canvas text-4xl text-[#E5A00D]">{ch}</span>
        ))}
      </div>
      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
      <div className="mt-5 flex w-full items-center gap-3 text-sm text-fg-3">
        <span className="h-1 flex-1 overflow-hidden rounded bg-elevated"><span className="block h-full bg-brand transition-[width] duration-1000 ease-linear" style={{ width: `${(left / 600_000) * 100}%` }} /></span>
        <span className="tabular-nums">{m}:{s}</span>
      </div>
      <p className="mt-3 text-xs text-fg-3">It signs in the Plex account your phone is signed in to.</p>
    </aside>
  )
}

function Login({ onDone, onJoinCode }: { onDone: () => void; onJoinCode?: (code: string) => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ctrl = useRef<AbortController | null>(null)

  const poll = useCallback(async () => {
    ctrl.current?.abort()
    ctrl.current = new AbortController()
    setBusy(true)
    setError(null)
    try {
      await pollLogin(ctrl.current.signal)
      const back = takeReturnPath()
      if (back && back !== location.pathname + location.search) history.replaceState(null, '', back)
      onDone()
    } catch (e) {
      if ((e as Error).message !== 'cancelled') setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [onDone])

  useEffect(() => {
    if (consumeQueryFlag('plexAuthReturn')) void poll()
    return () => ctrl.current?.abort()
  }, [poll])

  return (
    <div className="relative flex min-h-dvh flex-wrap items-center justify-center gap-10 overflow-hidden p-6">
      <AmbientGlow />
      <div className="relative z-10 flex w-full max-w-md flex-col items-center text-center">
        <DjLlama className="mb-3 w-[min(86vw,440px)] drop-shadow-[0_18px_30px_rgba(0,0,0,0.55)]" label="DJ Llama spinning records" />
        <h1><Wordmark className="text-6xl" /></h1>
        <p className="mt-2 text-fg-2">Your Plex music — gapless, crossfaded, and shared with everyone in the room.</p>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            try {
              setError(null)
              await startLogin()
              void poll()
            } catch (e) {
              setError((e as Error).message)
            }
          }}
          className="touch-lg font-display mt-10 flex w-full items-center justify-center gap-3 rounded-2xl bg-[#E5A00D] py-4 text-2xl text-black transition-transform active:scale-[0.98] disabled:opacity-70"
        >
          {busy ? <Spinner className="text-black" /> : null}
          {busy ? 'Waiting for Plex…' : 'Sign in with Plex'}
        </button>
        {busy && (
          <button type="button" onClick={() => ctrl.current?.abort()} className="mt-3 text-sm text-fg-3 hover:text-fg">
            Cancel
          </button>
        )}
        {error && <p className="mt-4 text-sm text-red-400">{error}</p>}
        {onJoinCode && (
          <form
            className="mt-10 flex w-full items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (code.length === 4) onJoinCode(code)
            }}
          >
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
              placeholder="Room Code"
              aria-label="Jukebox room code"
              autoCapitalize="characters"
              className="touch-lg font-display min-w-0 flex-1 rounded-2xl border border-line bg-surface/80 px-4 py-3 text-center text-2xl tracking-[0.3em] outline-none placeholder:text-base placeholder:tracking-normal placeholder:text-fg-3 focus:border-brand"
            />
            <button type="submit" disabled={code.length !== 4} className="touch-lg font-display rounded-2xl border border-line px-5 py-3 text-xl text-fg-2 hover:text-fg disabled:opacity-40">
              Join a Jukebox
            </button>
          </form>
        )}
      </div>
      <LinkCard onDone={onDone} />
    </div>
  )
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const refresh = useCallback(() => {
    Api.me().then(
      (m) => {
        localStorage.setItem(ME_KEY, JSON.stringify(m))
        setMe(m)
      },
      (e) => {
        // Out of signal, not signed out: open with the account from last time (downloaded books still play)
        const cached = !(e instanceof ApiError) || e.status >= 500 ? localStorage.getItem(ME_KEY) : null
        if (!cached) localStorage.removeItem(ME_KEY)
        else fromCache = true
        setMe(cached ? (JSON.parse(cached) as Me) : null)
      },
    )
  }, [])

  useEffect(() => {
    // The Plex popup lands back on /?plexAuthWindow=1 — the original tab is polling, so just close.
    if (consumeQueryFlag('plexAuthWindow')) {
      window.close()
    }
    refresh()
    const h = () => {
      localStorage.removeItem(ME_KEY)
      setMe(null)
    }
    window.addEventListener(AUTH_EXPIRED, h)
    // Opened offline: check the account properly once the server is reachable
    const off = onReconnect(() => {
      if (!fromCache) return
      fromCache = false
      refresh()
    })
    return () => {
      window.removeEventListener(AUTH_EXPIRED, h)
      off()
    }
  }, [refresh])

  if (me === undefined)
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner />
      </div>
    )
  if (me === null) return <SignedOut onDone={refresh} />
  return <MeContext.Provider value={{ me, refresh }}>{children}</MeContext.Provider>
}

/** Signed out: QR-code links to a room get the name-only guest flow; everything else signs in with Plex. */
function SignedOut({ onDone }: { onDone: () => void }) {
  const [path, setPath] = useState(location.pathname)
  const [plex, setPlex] = useState(false)
  // A let-in guest stays a guest while browsing (/search, /albums/…), not just on /room/CODE
  const [passCode, setPassCode] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    const h = () => setPath(location.pathname)
    window.addEventListener('popstate', h)
    Api.guestMe().then(
      (g) => setPassCode(g.status === 'pending' || g.status === 'approved' ? g.code : null),
      () => setPassCode(null),
    )
    return () => window.removeEventListener('popstate', h)
  }, [])
  // Let in since the page loaded: the pass check above ran too early to know, so the room connection decides
  const joinedCode = useRoom((s) => (s.guest && (s.guest.status === 'approved' || s.guest.status === 'pending') ? s.guest.code : null))
  const pathCode = path.match(/^\/room\/([A-Za-z0-9]{4})$/)?.[1]?.toUpperCase()
  if (passCode === undefined && !pathCode && !joinedCode) return <div className="grid min-h-dvh place-items-center"><Spinner /></div>
  const code = pathCode ?? joinedCode ?? passCode
  if (code && !plex) return <GuestGate code={code} onSignIn={() => setPlex(true)} />
  return (
    <Login
      onDone={onDone}
      onJoinCode={(c) => {
        history.pushState(null, '', `/room/${c}`)
        setPath(`/room/${c}`)
      }}
    />
  )
}

export { Logo }
