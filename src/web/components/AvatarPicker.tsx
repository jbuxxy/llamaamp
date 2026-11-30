// Pick your avatar: your Plex picture (signed-in users) or one of the DJ Llama avatars.
import { Check } from 'lucide-react'
import { useState } from 'react'
import { AVATARS, avatarUrl } from '@/shared/avatars'
import { Api } from '../lib/api'
import { toast } from '../store/toast'
import { useMe } from './AuthGate'
import { cx, Modal, Spinner } from './ui'

/** The llamas in a 4×4 grid, with the Plex picture (signed-in users) on its own row above. `value`: 'plex' or a llama id. */
function AvatarGrid({ value, onChange, plexThumb }: { value: string; onChange: (v: string) => void; plexThumb?: string | null }) {
  const plexOn = value === 'plex'
  return (
    <div className="space-y-3">
      {plexThumb && (
        <button
          type="button"
          onClick={() => onChange('plex')}
          aria-pressed={plexOn}
          className={cx('touch-lg flex w-full items-center gap-3 rounded-2xl border p-2 text-left transition-colors', plexOn ? 'border-brand bg-brand-surface' : 'border-line hover:border-brand/50')}
        >
          <img src={plexThumb} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
          <span className="min-w-0 flex-1 font-medium">My Plex Picture</span>
          {plexOn && (
            <span className="mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand text-black">
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            </span>
          )}
        </button>
      )}
      <div className="grid grid-cols-4 gap-x-2 gap-y-2.5">
        {AVATARS.map((a) => {
          const on = value === a.id
          return (
            <button key={a.id} type="button" onClick={() => onChange(a.id)} aria-pressed={on} className="touch-lg group flex min-w-0 flex-col items-center gap-1">
              <span className={cx('relative rounded-full p-0.5 transition-transform group-active:scale-95', on ? 'ring-[3px] ring-brand' : 'ring-1 ring-line')}>
                <img src={avatarUrl(a.id)} alt="" className="h-14 w-14 rounded-full object-cover" />
                {on && (
                  <span className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full bg-brand text-black ring-2 ring-surface">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
              </span>
              <span className={cx('w-full truncate text-center text-xs', on ? 'font-semibold text-fg' : 'text-fg-3')}>{a.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Signed-in users: pick (first sign-in) or change (Settings) your avatar. */
export function AvatarPickerModal({ open, onClose, first = false }: { open: boolean; onClose: () => void; first?: boolean }) {
  const { me, refresh } = useMe()
  const [value, setValue] = useState<string>(me.avatar ?? (me.plexThumb ? 'plex' : 'classic'))
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await Api.setAvatar(value)
      await refresh()
      onClose()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open={open} onClose={first ? () => void save() : onClose} className="max-w-[440px] p-5">
      <div className="space-y-4">
        <div>
          <h2 className="font-display text-3xl">{first ? 'Pick Your Avatar' : 'Change Avatar'}</h2>
          <p className="mt-1 text-sm text-fg-3 [@media(max-height:720px)]:hidden">Shown in jukebox rooms and next to the songs you request. You can change it any time in Settings.</p>
        </div>
        <AvatarGrid value={value} onChange={setValue} plexThumb={me.plexThumb} />
        {/* Stays in view when the picker has to scroll (short screens) */}
        <div className="sticky -bottom-5 -mx-5 -mb-5 flex justify-end gap-2 bg-surface px-5 py-3">
          {!first && (
            <button type="button" onClick={onClose} className="touch-lg rounded-full px-4 py-2 text-fg-3 hover:text-fg">
              Cancel
            </button>
          )}
          <button type="button" onClick={() => void save()} disabled={busy} className="touch-lg font-display flex items-center gap-2 rounded-full bg-brand px-6 py-2.5 text-lg text-black disabled:opacity-50">
            {busy && <Spinner className="h-4 w-4 text-black" />} {first ? "Let's Go" : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
