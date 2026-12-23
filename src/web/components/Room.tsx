import { LogOut, Power, Radio, Users, X } from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { isTesla } from '../lib/format'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { useSettings } from '../store/settings'
import { toast } from '../store/toast'
import { SaveJukeboxButton } from './Playlists'
import { cx, JukeboxIcon } from './ui'

export function QrCode({ text, size = 220, className, label }: { text: string; size?: number; className?: string; label?: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    void QRCode.toDataURL(text, { margin: 1, width: size * 2, color: { dark: '#090A0B', light: '#FFFFFF' } }).then(setSrc)
  }, [text, size])
  return src ? <img src={src} alt={label ?? `QR code for ${text}`} width={size} height={size} className={cx('rounded-2xl bg-white p-2', className)} /> : <div style={{ width: size, height: size }} />
}

/** Two-tap buttons: the first tap arms it for a few seconds, so a stray tap does nothing. */
function useArmed() {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3500)
    return () => clearTimeout(t)
  }, [armed])
  return [armed, () => setArmed(true)] as const
}

/** A room name from this device, like "Sam's iPhone" (browsers can't read the device's own name). */
function deviceRoomName(username?: string, model?: string): string {
  if (isTesla()) return 'Model Y Cabin'
  const ua = navigator.userAgent
  const kind =
    model ||
    (/iPhone/.test(ua)
      ? 'iPhone'
      : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
        ? 'iPad'
        : /Android/.test(ua)
          ? /Mobile/.test(ua) ? 'Phone' : 'Tablet'
          : /Macintosh/.test(ua)
            ? 'Mac'
            : /Windows/.test(ua)
              ? 'PC'
              : /CrOS/.test(ua)
                ? 'Chromebook'
                : 'Computer')
  // Plex usernames can be emails or handles: keep the first word, capitalised
  const first = (username ?? '').split(/[@._\s-]/)[0]
  return first ? `${first[0].toUpperCase()}${first.slice(1)}'s ${kind}` : kind
}

/** The phone's model where the browser will say (Chrome on Android), e.g. "Pixel 8". */
async function deviceModel(): Promise<string | undefined> {
  const uad = (navigator as Navigator & { userAgentData?: { getHighEntropyValues: (h: string[]) => Promise<{ model?: string }> } }).userAgentData
  try {
    return (await uad?.getHighEntropyValues(['model']))?.model || undefined
  } catch {
    return undefined
  }
}

export function HostPanel({ onClose }: { onClose: () => void }) {
  const [ending, armEnd] = useArmed()
  const { room, role, host, closeRoom, connected, pendingGuests, approvedGuests, decideGuest, kickGuest, kickMember } = useRoom()
  const savedName = useSettings((s) => s.roomName)
  const me = useRoom((s) => s.me)
  // The name this device last hosted under (settings live on the device), else one made from the device
  const [name, setName] = useState(savedName || deviceRoomName(me?.username))
  const [edited, setEdited] = useState(false)
  useEffect(() => {
    // Android can tell us its model ("Pixel 8"), but only asynchronously
    if (savedName || edited) return
    let live = true
    void deviceModel().then((model) => live && model && !edited && setName(deviceRoomName(me?.username, model)))
    return () => {
      live = false
    }
  }, [savedName, edited, me?.username])
  const hosting = role === 'host' && room
  if (!hosting) {
    return (
      <div className="space-y-5">
        <div>
          <div className="font-display text-3xl">Host Jukebox</div>
          <p className="mt-1 text-sm text-fg-2">Friends scan the QR code, type their name and you let them in (no Plex account needed). They search your library and vote songs up. Their picks play between your playlist tracks, then your playlist picks up right where it left off.</p>
        </div>
        <label className="block">
          <span className="text-sm text-fg-2">Room Name</span>
          <input
            value={name}
            onChange={(e) => {
              setEdited(true)
              setName(e.target.value)
            }}
            maxLength={40}
            className="touch-lg mt-1 w-full rounded-xl border border-line bg-canvas px-4 py-3 text-lg outline-none focus:border-brand"
          />
        </label>
        <button
          type="button"
          disabled={!connected}
          onClick={() => host(name.trim() || 'Jukebox')}
          className="touch-lg font-display w-full rounded-2xl bg-brand py-4 text-2xl text-black transition-transform active:scale-[0.98] disabled:opacity-50"
        >
          {connected ? 'Open the Room' : 'Connecting…'}
        </button>
      </div>
    )
  }
  const link = `${location.origin}/room/${room.code}`
  return (
    // Fits the Tesla's window with no scrolling: tighter on short screens, and a long guest list scrolls in its own box
    <div className="space-y-5 text-center [@media(max-height:800px)]:space-y-3">
      <div>
        <div className="font-display text-sm text-brand">Jukebox Live</div>
        <div className="font-display truncate px-8 text-3xl [@media(max-height:800px)]:text-2xl">{room.name}</div>
      </div>
      <div className="flex flex-col items-center gap-4 sm:flex-row sm:justify-center">
        <QrCode text={link} size={200} className="[@media(max-height:800px)]:h-52 [@media(max-height:800px)]:w-52" />
        <div className="space-y-1">
          <div className="text-sm text-fg-3">Room Code</div>
          <div className="font-display text-7xl tracking-[0.2em] text-fg [@media(max-height:800px)]:text-6xl">{room.code}</div>
          <div className="text-xs text-fg-3">{location.host}/room/{room.code}</div>
        </div>
      </div>
      <div className="rounded-2xl border border-line bg-canvas p-3 text-left">
        <div className="mb-2 flex items-center gap-2 text-sm text-fg-2">
          <Users className="h-4 w-4" /> {room.guests.length} {room.guests.length === 1 ? 'guest' : 'guests'}
        </div>
        <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto [@media(max-height:800px)]:max-h-20">
          {room.guests.map((g) => {
            const byName = g.guest && approvedGuests.find((a) => a.name === g.username)
            return (
              <span key={g.username} className="flex items-center gap-1.5 rounded-full bg-elevated py-1 pl-2.5 pr-1.5 text-sm">
                {g.thumb && <img src={g.thumb} alt="" className="h-5 w-5 rounded-full" />}
                {g.username}
                <button
                  type="button"
                  aria-label={`Remove ${g.username}`}
                  title={`Remove ${g.username}`}
                  onClick={() => (byName ? kickGuest(byName.id) : kickMember(g.username))}
                  className="grid h-7 w-7 place-items-center rounded-full text-fg-3 hover:bg-red-500/10 hover:text-red-400"
                >
                  <X className="h-4 w-4" />
                </button>
              </span>
            )
          })}
          {pendingGuests.map((g) => (
            <span key={g.id} className="flex items-center gap-1 rounded-full border border-brand/50 py-1 pl-2.5 pr-1 text-sm">
              {g.name} <span className="text-fg-3">is waiting</span>
              <button type="button" onClick={() => decideGuest(g.id, true)} className="rounded-full bg-brand px-2 py-0.5 text-xs font-semibold text-black">
                Let In
              </button>
              <button type="button" aria-label={`Don't let ${g.name} in`} onClick={() => decideGuest(g.id, false)} className="grid h-5 w-5 place-items-center rounded-full text-fg-3 hover:text-red-400">
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
          {!room.guests.length && !pendingGuests.length && <span className="text-sm text-fg-3">Waiting for people to scan the code…</span>}
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        {room.historyId && <SaveJukeboxButton session={{ id: room.historyId, playlistId: null }} className="w-full flex-1 py-3" />}
        <button
          type="button"
          onClick={() => {
            if (!ending) return armEnd()
            closeRoom()
            onClose()
          }}
          className={cx(
            'touch-lg flex w-full flex-1 items-center justify-center gap-1.5 rounded-full border py-3 text-sm transition-colors',
            ending ? 'border-red-500 bg-red-500 font-semibold text-white' : 'border-red-500/40 text-red-400 hover:bg-red-500/10',
          )}
        >
          <Power className="h-4 w-4" /> {ending ? 'Tap Again to End Room' : 'End Room for Everyone'}
        </button>
      </div>
    </div>
  )
}

/** Leave a room you joined: two taps, so a stray tap doesn't drop you. */
export function LeaveRoomButton({ onLeave, className }: { onLeave: () => void; className?: string }) {
  const [armed, arm] = useArmed()
  return (
    <button
      type="button"
      onClick={() => (armed ? onLeave() : arm())}
      className={cx(
        'touch-lg font-display flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-base transition-colors',
        armed ? 'border-red-500/60 bg-red-500/15 text-red-400' : 'border-line text-fg-2 hover:text-fg',
        className,
      )}
    >
      <LogOut className="h-4 w-4" /> {armed ? 'Tap to Leave' : 'Leave'}
    </button>
  )
}

export function RoomPill({ onClick, large = false, compact = false }: { onClick: () => void; large?: boolean; compact?: boolean }) {
  const room = useRoom((s) => s.room)
  const role = useRoom((s) => s.role)
  const nav = useNavigate()
  // In someone else's room: the pill shows it and takes you back there (Leave is on the room page)
  if (room && role === 'guest') {
    return (
      <button
        type="button"
        onClick={() => nav(`/room/${room.code}`)}
        className={cx(
          'touch-lg font-display flex items-center gap-2 rounded-full border border-brand/50 text-brand transition-colors hover:bg-brand/10',
          large ? 'px-5 py-3 text-2xl' : 'px-4 py-2 text-base',
        )}
      >
        <JukeboxIcon className="h-4 w-4" /> {compact ? room.code : `In ${room.name}`}
      </button>
    )
  }
  if (room && role === 'host') {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cx(
          'touch-lg font-display flex items-center gap-2 rounded-full border border-brand/50 bg-brand-surface text-brand transition-colors hover:bg-brand/15',
          large ? 'px-5 py-3 text-2xl' : 'px-4 py-2 text-base',
        )}
      >
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand opacity-60" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-brand" />
        </span>
        {compact ? `Room ${room.code}` : `Room: ${room.code}`}
        {/* guests in your room */}
        <span
          aria-label={`${room.guests.length} ${room.guests.length === 1 ? 'guest' : 'guests'}`}
          className={cx(
            'grid min-w-5 place-items-center rounded-full px-1.5 font-sans font-bold leading-5 tabular-nums',
            large ? 'h-7 min-w-7 text-base' : 'h-5 text-xs',
            room.guests.length ? 'bg-brand text-black' : 'bg-brand/20 text-brand',
          )}
        >
          {room.guests.length}
        </span>
      </button>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        'touch-lg font-display flex items-center gap-2 rounded-full border border-line text-fg-2 transition-colors hover:border-brand/50 hover:text-fg',
        large ? 'px-5 py-3 text-2xl' : 'px-4 py-2 text-base',
      )}
    >
      <JukeboxIcon className="h-4 w-4" /> {compact ? 'Jukebox' : 'Host Jukebox'}
    </button>
  )
}

/** DJ Mode lives in the top bar (next to the jukebox): keeps whatever's playing going with similar songs. */
export function DjPill({ large = false, compact = false }: { large?: boolean; compact?: boolean }) {
  const djMode = usePlayer((s) => s.djMode)
  const setDj = usePlayer((s) => s.setDj)
  const isBook = usePlayer((s) => !!s.book)
  if (isBook) return null
  return (
    <button
      type="button"
      onClick={() => {
        setDj(!djMode)
        if (!djMode) toast('DJ on — similar songs will keep playing after this list', 'success')
      }}
      aria-pressed={djMode}
      title="DJ: keep the music going with similar songs"
      className={cx(
        'touch-lg font-display flex items-center gap-2 rounded-full border transition-colors',
        djMode ? 'border-brand/50 bg-brand-surface text-brand hover:bg-brand/15' : 'border-line text-fg-2 hover:border-brand/50 hover:text-fg',
        large ? 'px-5 py-3 text-2xl' : compact ? 'px-3 py-2 text-base' : 'px-4 py-2 text-base',
      )}
    >
      <Radio className="h-4 w-4" /> DJ
    </button>
  )
}
