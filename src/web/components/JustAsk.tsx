// "Just Ask" — say or type a vibe ("play Christmas music", "jazz", "something chill", "90s")
// and it plays. Big, obvious, one tap. The voice button is the fast way in the car, where typing
// is discouraged; the oversized sizing is car-only (the home version stays compact).
import { Baby, Coffee, Disc3, Flame, Guitar, Heart, Loader2, Mic, Music2, PartyPopper, Radio, Search, Snowflake, Sparkles, Star } from 'lucide-react'
import { type ComponentType, useRef, useState } from 'react'
import type { StationCard } from '@/shared/types'
import { Api } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { toast } from '../store/toast'
import { cx } from './ui'

const ICONS: Record<string, ComponentType<{ className?: string }>> = {
  snowflake: Snowflake,
  disc: Disc3,
  sparkles: Sparkles,
  music: Music2,
  mic: Mic,
  guitar: Guitar,
  flame: Flame,
  star: Star,
  radio: Radio,
  coffee: Coffee,
  party: PartyPopper,
  heart: Heart,
  baby: Baby,
}
const stationIcon = (key: string) => ICONS[key] ?? Radio

// Distinct gradient per tile, seeded by its position, so the shelf reads as a set.
const HUES = [142, 199, 271, 340, 38, 12, 172, 220, 300, 90]
const tileStyle = (i: number) => ({ background: `linear-gradient(135deg, hsl(${HUES[i % HUES.length]} 55% 30%), hsl(${HUES[(i + 3) % HUES.length]} 45% 13%))` })

/** Browser speech-to-text, where available (Chromium, incl. the Tesla browser). */
type SpeechLike = { lang: string; interimResults: boolean; maxAlternatives: number; onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void; onerror: (e: { error: string }) => void; onend: () => void; start: () => void; stop: () => void }
const SpeechRec = (): (new () => SpeechLike) | null => (window as unknown as { SpeechRecognition?: new () => SpeechLike; webkitSpeechRecognition?: new () => SpeechLike }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => SpeechLike }).webkitSpeechRecognition ?? null

/** Start a station from a tile id or a free-text ask, then play it with DJ mode on so it keeps rolling. */
async function startStation(opts: { id?: string; q?: string }): Promise<boolean> {
  const room = useRoom.getState()
  if (room.role === 'guest' && room.room) {
    toast(`You're in ${room.room.name}: leave the room to play your own music`, 'info')
    return false
  }
  try {
    const r = await Api.station(opts)
    if (!r.tracks.length) throw new Error('Nothing to Play')
    usePlayer.getState().playList(r.tracks, 0, r.title, { dj: true })
    toast(r.source === 'dj' ? `DJ Llama · ${r.title}` : `Playing ${r.title}`, 'success')
    return true
  } catch (e) {
    toast((e as Error).message, 'error')
    return false
  }
}

/** The shared ask state: text, busy, and the microphone. */
function useAsk(onPlayed?: () => void) {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const rec = useRef<SpeechLike | null>(null)

  const ask = async (text = q) => {
    const phrase = text.trim()
    if (!phrase || busy) return
    setBusy(true)
    const ok = await startStation({ q: phrase })
    setBusy(false)
    if (ok) {
      setQ('')
      onPlayed?.()
    }
  }

  const startVoice = () => {
    const Ctor = SpeechRec()
    if (!Ctor) return
    if (listening) {
      rec.current?.stop()
      return
    }
    const r = new Ctor()
    rec.current = r
    r.lang = 'en-US'
    r.interimResults = false
    r.maxAlternatives = 1
    r.onresult = (e) => {
      const said = e.results[0][0].transcript.trim()
      setQ(said)
      if (said) void ask(said)
    }
    r.onerror = (e) => {
      setListening(false)
      if (e.error !== 'aborted' && e.error !== 'no-speech') toast(e.error === 'not-allowed' ? 'Microphone Access Needed' : 'Voice Input Unavailable', 'error')
    }
    r.onend = () => setListening(false)
    setListening(true)
    r.start()
  }

  return { q, setQ, busy, listening, ask, startVoice, voiceOn: !!SpeechRec() }
}

/** Tile grid of named stations. Oversized in the car. */
function Shelf({ stations, car, onPlayed }: { stations: StationCard[]; car?: boolean; onPlayed?: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const go = async (id: string) => {
    if (busy) return
    setBusy(id)
    const ok = await startStation({ id })
    setBusy(null)
    if (ok) onPlayed?.()
  }
  return (
    <div className={cx('grid gap-3', car ? 'grid-cols-3 short:gap-2' : 'grid-cols-[repeat(auto-fill,minmax(124px,1fr))]')}>
      {stations.map((s, i) => {
        const Icon = stationIcon(s.icon)
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => go(s.id)}
            style={tileStyle(i)}
            className={cx(
              'group relative flex touch-pan-y select-none flex-col justify-end overflow-hidden rounded-2xl p-3 text-left text-white transition-transform active:scale-[0.97]',
              car ? 'h-28 p-4 short:h-20' : 'h-20',
              s.seasonal && 'ring-2 ring-brand-glow',
            )}
          >
            <Icon className={cx('absolute right-3 top-3 text-white/90', car ? 'h-8 w-8' : 'h-5 w-5')} />
            {busy === s.id && (
              <span className="absolute inset-0 grid place-items-center bg-black/40">
                <Loader2 className={cx('animate-spin text-white', car ? 'h-8 w-8' : 'h-6 w-6')} />
              </span>
            )}
            <span className={cx('font-display leading-none', car ? 'text-2xl short:text-xl' : 'text-lg')}>{s.title}</span>
            {s.seasonal && <span className="mt-1 text-[11px] font-medium uppercase tracking-wide text-white/80">In Season</span>}
          </button>
        )
      })}
    </div>
  )
}

function ShelfSkeleton({ car }: { car?: boolean }) {
  return (
    <div className={cx('grid gap-3', car ? 'grid-cols-3 short:gap-2' : 'grid-cols-[repeat(auto-fill,minmax(124px,1fr))]')}>
      {Array.from({ length: car ? 6 : 8 }, (_, i) => (
        <div key={i} className={cx('animate-pulse rounded-2xl bg-elevated/70', car ? 'h-28 short:h-20' : 'h-20')} />
      ))}
    </div>
  )
}

/**
 * The home "Just Ask" block: a prompt bar (type or speak) and the station shelf below it.
 * `car` makes the controls and tiles oversized for the Tesla screen.
 */
export function JustAsk({ car, onPlayed }: { car?: boolean; onPlayed?: () => void }) {
  const { q, setQ, busy, listening, ask, startVoice, voiceOn } = useAsk(onPlayed)
  const { data, loading } = useAsync(() => Api.stations(), [])
  const stations = data?.stations ?? []

  return (
    <div className={cx('space-y-4', car && 'space-y-5')}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void ask()
        }}
        className="flex items-stretch gap-2.5"
      >
        <div className="relative min-w-0 flex-1">
          <Sparkles className={cx('pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-brand', car ? 'h-6 w-6' : 'h-5 w-5')} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            enterKeyHint="go"
            placeholder={car ? 'Play Christmas Music…' : 'Play Christmas Music, Jazz, Something Chill…'}
            aria-label="Ask for music to play"
            className={cx(
              'w-full rounded-full border border-line bg-surface pl-12 pr-4 outline-none transition-colors placeholder:text-fg-3 focus:border-brand/60',
              car ? 'h-16 text-xl short:h-14' : 'h-12 text-base',
            )}
          />
        </div>
        {voiceOn && (
          <button
            type="button"
            onClick={startVoice}
            aria-label={listening ? 'Stop listening' : 'Ask by voice'}
            title={listening ? 'Stop Listening' : 'Ask by Voice'}
            className={cx(
              'grid shrink-0 place-items-center rounded-full transition-transform active:scale-95',
              listening ? 'bg-brand text-black' : 'border border-line bg-surface text-brand',
              car ? 'h-16 w-16 short:h-14 short:w-14' : 'h-12 w-12',
            )}
          >
            <Mic className={cx(listening && 'animate-pulse', car ? 'h-7 w-7' : 'h-5 w-5')} />
          </button>
        )}
        <button
          type="submit"
          disabled={!q.trim() || busy}
          aria-label="Play"
          className={cx(
            'font-display grid shrink-0 place-items-center rounded-full bg-brand text-black transition-transform active:scale-95 disabled:opacity-40',
            car ? 'h-16 w-16 short:h-14 short:w-14' : 'h-12 w-12',
          )}
        >
          {busy ? <Loader2 className={cx('animate-spin', car ? 'h-7 w-7' : 'h-5 w-5')} /> : <Search className={car ? 'h-7 w-7' : 'h-5 w-5'} />}
        </button>
      </form>

      {loading ? <ShelfSkeleton car={car} /> : stations.length > 0 && <Shelf stations={stations} car={car} onPlayed={onPlayed} />}
    </div>
  )
}
