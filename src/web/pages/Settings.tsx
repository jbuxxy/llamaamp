import { Pencil, Car, Download, Headphones, LogOut, Monitor, Moon, Music2, Server, Smartphone, Sun } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AmbientControls } from '../components/Ambient'
import { LLAMA_BOUNCE_MAX, LLAMA_WIDTH } from '../components/DjOverlay'
import { DjLlama } from '../components/ReadingLlama'
import { useMe } from '../components/AuthGate'
import { EqPanel } from '../components/EqPanel'
import { Onboarding } from '../components/Onboarding'
import { LibraryPicker } from '../components/Books'
import { AvatarPickerModal } from '../components/AvatarPicker'
import { ShareAppButton } from '../components/ShareApp'
import { Fader, Toggle, cx, Segmented } from '../components/ui'
import { Api, api } from '../lib/api'
import { isTesla } from '../lib/format'
import { isPhone, useAsync, useLayout } from '../lib/hooks'
import { usePlayer } from '../store/player'
import { type LayoutPref, type Theme, useSettings } from '../store/settings'
import { toast } from '../store/toast'
import { DownloadsSettings } from '../components/Downloads'

function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-3xl border border-line bg-surface/80 p-5 backdrop-blur-xl">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="font-medium">{label}</div>
        {hint && <div className="text-xs text-fg-3">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

/** Audiobookshelf progress sync for this account: on (server key / own login), or a form to connect. */
function AbsSync() {
  const { data, reload } = useAsync(() => Api.absStatus(), [])
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  if (!data?.enabled) return null
  const linked = data.linked
  const connect = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await Api.absLink(user, pass)
      toast(`Syncing with Audiobookshelf as ${r.username}`, 'success')
      setPass('')
      setOpen(false)
      reload()
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-medium">Audiobookshelf Sync</div>
          <div className="text-xs text-fg-3">
            {linked
              ? `Progress syncs both ways with ${linked.username}'s Audiobookshelf account.`
              : 'Your progress is kept in LlamaAmp only. Connect your Audiobookshelf account to pick up where you left off in either app.'}
          </div>
        </div>
        {linked ? (
          <button
            type="button"
            onClick={() => void Api.absUnlink().then(() => { toast('Disconnected from Audiobookshelf', 'info'); reload() })}
            className="touch-lg rounded-full border border-line px-4 py-2 text-sm text-fg-2 hover:text-fg"
          >
            Disconnect
          </button>
        ) : (
          !open && (
            <button type="button" onClick={() => setOpen(true)} className="touch-lg rounded-full bg-brand px-4 py-2 text-sm font-semibold text-black">
              Connect
            </button>
          )
        )}
      </div>
      {!linked && open && (
        <form onSubmit={(e) => void connect(e)} className="space-y-2">
          <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="Audiobookshelf username" autoComplete="username" autoCapitalize="none" className="w-full rounded-xl border border-line bg-canvas px-3 py-2" />
          <input value={pass} onChange={(e) => setPass(e.target.value)} type="password" placeholder="Password" autoComplete="current-password" className="w-full rounded-xl border border-line bg-canvas px-3 py-2" />
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy || !user || !pass} className="touch-lg rounded-full bg-brand px-4 py-2 text-sm font-semibold text-black disabled:opacity-50">
              {busy ? 'Connecting…' : 'Connect'}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="touch-lg rounded-full px-4 py-2 text-sm text-fg-3">Cancel</button>
          </div>
          <p className="text-xs text-fg-3">Your password is only used once to check it’s you; LlamaAmp keeps a key that can only act as your Audiobookshelf account.</p>
        </form>
      )}
    </div>
  )
}

export function SettingsPage() {
  const { me, refresh } = useMe()
  const { theme, layout, set, bookSpeed, skipBack, skipForward, djOverlay, keepAwake, carDisplay } = useSettings(
    useShallow((s) => ({ theme: s.theme, layout: s.layout, set: s.set, bookSpeed: s.bookSpeed, skipBack: s.skipBack, skipForward: s.skipForward, djOverlay: s.djOverlay, keepAwake: s.keepAwake, carDisplay: s.carDisplay })),
  )
  const current = useLayout()
  const [walk, setWalk] = useState(false)
  const [libs, setLibs] = useState(false)
  const [avatar, setAvatar] = useState(false)
  const label: Record<string, string> = {
    desktop: 'Desktop',
    tesla: 'Tesla Full Screen',
    drive: 'Tesla Drive',
    'mobile-portrait': 'Phone (Portrait)',
    'mobile-landscape': 'Phone (Landscape)',
  }
  return (
    <div className="mx-auto max-w-2xl space-y-6 pb-10">
      <h1 className="font-display text-5xl">Settings</h1>

      <Card
        title="Account"
        right={
          <button
            type="button"
            onClick={async () => {
              await Api.logout().catch(() => {})
              localStorage.removeItem('llamaamp:me')
              location.href = '/'
            }}
            className="touch-lg flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-fg-3 hover:bg-elevated hover:text-fg"
          >
            <LogOut className="h-4 w-4" /> Sign Out
          </button>
        }
      >
        <div className="flex items-center gap-4 rounded-2xl bg-canvas/60 p-4">
          {/* Tap to change your avatar */}
          <button type="button" onClick={() => setAvatar(true)} aria-label="Change avatar" className="group relative shrink-0">
            {me.thumb ? (
              <img src={me.thumb} alt="" className="h-14 w-14 rounded-full object-cover ring-2 ring-brand/50" />
            ) : (
              <div className="font-display grid h-14 w-14 place-items-center rounded-full bg-brand/15 text-2xl text-brand ring-2 ring-brand/40">{me.username.slice(0, 1)}</div>
            )}
            <span className="absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-full bg-elevated text-fg-2 ring-2 ring-surface group-hover:text-fg">
              <Pencil className="h-3 w-3" />
            </span>
          </button>
          <AvatarPickerModal open={avatar} onClose={() => setAvatar(false)} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-lg font-semibold">@{me.username}</div>
            <div className="flex items-center gap-1.5 truncate text-sm text-fg-3">
              <Server className="h-3.5 w-3.5 shrink-0" /> {me.serverName}
            </div>
          </div>
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <div className="font-medium">Libraries</div>
            <button type="button" onClick={() => setLibs(true)} className="rounded-full border border-line px-4 py-1.5 text-sm text-fg-2 hover:border-brand/50 hover:text-fg">
              Change
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {([
              ['Music', Music2, me.sections.find((s) => s.id === me.sectionId)?.title],
              ['Audiobooks', Headphones, me.sections.find((s) => s.id === me.bookSectionId)?.title],
            ] as const).map(([kind, Icon, title]) => (
              <div key={kind} className="flex min-w-0 items-center gap-2.5 rounded-2xl border border-line p-2.5 sm:gap-3 sm:p-3">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand sm:h-10 sm:w-10">
                  <Icon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-fg-3">{kind}</div>
                  <div className={cx('truncate text-sm sm:text-base', title ? 'font-medium' : 'text-fg-3')} title={title}>{title ?? 'Not Set'}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <LibraryPicker
          me={me}
          open={libs}
          onClose={() => setLibs(false)}
          onSaved={() => {
            setLibs(false)
            toast('Libraries saved', 'success')
            refresh()
            location.reload()
          }}
        />
      </Card>

      <Card title="Appearance">
        <Row label="Theme">
          <Segmented<Theme>
            value={theme}
            onChange={(v) => set({ theme: v })}
            options={[
              { value: 'system', label: <span className="flex items-center gap-1.5"><Smartphone className="h-4 w-4" />System</span> },
              { value: 'dark', label: <span className="flex items-center gap-1.5"><Moon className="h-4 w-4" />Dark</span> },
              { value: 'light', label: <span className="flex items-center gap-1.5"><Sun className="h-4 w-4" />Light</span> },
            ]}
          />
        </Row>
        <Row label="Layout" hint={`Showing: ${label[current]}${isPhone() ? ' · Auto: phone layout upright, Drive when you turn it sideways. Full: browse sideways' : ''}`}>
          <Segmented<LayoutPref>
            value={layout}
            onChange={(v) => set({ layout: v })}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'desktop', label: <span className="flex items-center gap-1.5"><Monitor className="h-4 w-4" />Full</span> },
              { value: 'drive', label: <span className="flex items-center gap-1.5"><Car className="h-4 w-4" />Drive</span> },
            ]}
          />
        </Row>
      </Card>

      {isTesla() && (
        <Card title="Tesla">
          <Row label="Car Display" hint="Cover Art shows each song's cover on the car's media card, with the ambient lights holding a solid color to match it. Light Sync pulses the lights to the music, in the color from your Tesla settings. The car can't do both.">
            <Segmented<'art' | 'lights'>
              value={carDisplay}
              onChange={(v) => {
                set({ carDisplay: v })
                // The lights don't fully recover while this page lives on, so give them a fresh one
                if (v === 'lights') location.reload()
              }}
              options={[
                { value: 'art', label: 'Cover Art' },
                { value: 'lights', label: 'Light Sync' },
              ]}
            />
          </Row>
        </Card>
      )}

      <Card title="Screen">
        <Row label="Keep Screen Awake" hint="Stops your phone (or car screen) from dimming and locking while LlamaAmp is open">
          <Segmented<'always' | 'playing' | 'off'>
            value={keepAwake}
            onChange={(v) => set({ keepAwake: v })}
            options={[
              { value: 'always', label: 'Always' },
              { value: 'playing', label: 'While Playing' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </Row>
      </Card>

      <Card
        title="DJ Llama"
        right={
          <Toggle label="DJ Llama in Drive Mode" checked={djOverlay} onChange={(v) => set({ djOverlay: v })} />
        }
      >
        <div>
          <div className="font-medium">Show in Drive Mode</div>
          <div className="text-xs text-fg-3">Spins next to the controls in Drive while music plays, bouncing to the bass</div>
        </div>
        {djOverlay && <LlamaTuning />}
      </Card>

      <Card title="Sound">
        <EqPanel inline />
      </Card>

      <Card title="Audiobooks">
        <VoiceBoostLevel />
        <Row label="Default Speed" hint="Each book remembers its own speed once you change it">
          <select value={bookSpeed} onChange={(e) => set({ bookSpeed: Number(e.target.value) })} className="touch-lg rounded-xl border border-line bg-canvas px-3 py-2">
            {[0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.5, 1.75, 2, 2.5, 3].map((s) => (
              <option key={s} value={s}>{s}×</option>
            ))}
          </select>
        </Row>
        <Row label="Skip Back / Forward">
          <div className="flex items-center gap-2">
            <select value={skipBack} onChange={(e) => set({ skipBack: Number(e.target.value) })} className="touch-lg rounded-xl border border-line bg-canvas px-3 py-2">
              {[5, 10, 15, 30, 45, 60].map((s) => <option key={s} value={s}>−{s}s</option>)}
            </select>
            <select value={skipForward} onChange={(e) => set({ skipForward: Number(e.target.value) })} className="touch-lg rounded-xl border border-line bg-canvas px-3 py-2">
              {[10, 15, 30, 45, 60, 90].map((s) => <option key={s} value={s}>+{s}s</option>)}
            </select>
          </div>
        </Row>
        <p className="text-xs text-fg-3">Smart rewind is on: after a break LlamaAmp backs up a few seconds (up to 30s after long pauses) so you don't lose the thread.</p>
        {me.bookSectionId && <AbsSync />}
      </Card>

      {me.bookSectionId && (
        <Card title="Downloads">
          <DownloadsSettings />
        </Card>
      )}

      <Card title="Ambient Lighting">
        <AmbientControls />
      </Card>

      <Dashboards />

      <Card title="App">
        <Row label="Install LlamaAmp" hint="Add it to your home screen, dock or taskbar">
          <button type="button" onClick={() => setWalk(true)} className="touch-lg flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-black">
            <Download className="h-4 w-4" /> Show Me How
          </button>
        </Row>
        <Row label="Share LlamaAmp" hint="Send the link, or show a QR code to scan">
          <ShareAppButton className="touch-lg flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-semibold text-fg-2 hover:border-brand/50 hover:text-fg" />
        </Row>
      </Card>
      {walk && <Onboarding force onDone={() => setWalk(false)} />}
    </div>
  )
}

/** Size and bounce, with the llama at his real Drive size so the sliders show what they do. */
function LlamaTuning() {
  const size = useSettings((s) => s.llamaSize)
  const bounce = useSettings((s) => Math.min(s.llamaBounce, LLAMA_BOUNCE_MAX))
  const set = useSettings((s) => s.set)
  const playing = usePlayer((s) => s.playing)
  return (
    <div className="mt-3 space-y-3">
      <PercentFader name="Size" label="Llama Size" value={size} min={0.6} max={1.4} onChange={(v) => set({ llamaSize: v })} />
      <PercentFader name="Bounce" label="Llama Bounce" value={bounce} min={0} max={LLAMA_BOUNCE_MAX} onChange={(v) => set({ llamaBounce: v })} />
      <div className="flex justify-center pt-2">
        <div className={cx('bass-fx bass-scale origin-bottom', LLAMA_WIDTH)}>
          <DjLlama playing={playing} />
        </div>
      </div>
    </div>
  )
}

/** A slider with its value as a percentage beside it. */
function PercentFader({ name, label, value, min, max, onChange }: { name?: string; label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center gap-3 text-sm text-fg-2">
      {name && <span className="w-14">{name}</span>}
      <Fader label={label} value={value} min={min} max={max} step={0.05} onChange={onChange} className="flex-1" />
      <span className="w-12 text-right tabular-nums text-fg-3">{Math.round(value * 100)}%</span>
    </label>
  )
}

function VoiceBoostLevel() {
  const level = useSettings((s) => s.voiceBoostLevel)
  const set = useSettings((s) => s.set)
  return (
    <div>
      <div className="font-medium">Voice Boost Level</div>
      <div className="mb-2 text-xs text-fg-3">How loud narration is with Voice on. It changes the volume only, not how even or clear it sounds.</div>
      <PercentFader label="Voice Boost Level" value={level} min={0.5} max={1.25} onChange={(v) => set({ voiceBoostLevel: v })} />
    </div>
  )
}

interface PairedDashboard { id: string; name: string; webhook: boolean; createdAt: number }

/** Server owner only: connect dashboards (Marquee, BuxFlix…) to the now-playing feed with a one-time code. */
function Dashboards() {
  const [list, setList] = useState<PairedDashboard[] | null>(null)
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null)
  const load = () => api<PairedDashboard[]>('/dashboards').then(setList).catch(() => setList(null))
  useEffect(() => { void load() }, [])
  // Poll while a code is showing, so the new dashboard appears once it pairs.
  useEffect(() => {
    if (!code) return
    const t = setInterval(() => { if (Date.now() > code.expiresAt) setCode(null); void load() }, 3000)
    return () => clearInterval(t)
  }, [code])
  if (!list) return null
  const connect = () => api<{ code: string; expiresAt: number }>('/dashboards/code', { method: 'POST' }).then(setCode).catch(() => toast('Could not make a code'))
  const remove = (d: PairedDashboard) => api(`/dashboards/${d.id}`, { method: 'DELETE' }).then(load).catch(() => toast('Could not remove it'))
  return (
    <Card title="Dashboards">
      <div className="text-sm text-fg-3">Dashboards like Marquee show who is listening to what. Connect one with a code, once; it gets its own key and is told the moment playback changes.</div>
      {list.map((d) => (
        <Row key={d.id} label={d.name} hint={`Connected ${new Date(d.createdAt).toLocaleDateString()}${d.webhook ? ' · instant updates' : ''}`}>
          <button type="button" onClick={() => remove(d)} className="touch-lg rounded-full border border-line px-4 py-2 text-sm font-semibold text-fg-2 hover:border-red-400/60 hover:text-fg">Remove</button>
        </Row>
      ))}
      {code ? (
        <Row label="Enter this code in the dashboard" hint="Valid for 10 minutes, once">
          <span className="rounded-xl border border-line bg-black/30 px-4 py-2 font-mono text-2xl tracking-widest text-brand">{code.code}</span>
        </Row>
      ) : (
        <Row label="Connect a dashboard" hint="Shows a one-time code to enter there">
          <button type="button" onClick={connect} className="touch-lg flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-black">
            <Monitor className="h-4 w-4" /> Get a Code
          </button>
        </Row>
      )}
    </Card>
  )
}
