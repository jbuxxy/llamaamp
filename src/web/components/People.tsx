// Who's in a jukebox room, and who upvoted a song: small overlapping profile pictures that open a list.
import { Users } from 'lucide-react'
import { useState } from 'react'
import type { Person } from '@/shared/types'
import { useRoom } from '../store/room'
import { cx, Modal } from './ui'

/** A profile picture, or the first letter of the name when there isn't one. */
export function PersonPic({ p, className }: { p: Person; className?: string }) {
  if (p.thumb) return <img src={p.thumb} alt="" className={cx('shrink-0 rounded-full bg-elevated object-cover', className)} />
  return (
    <span aria-hidden className={cx('grid shrink-0 place-items-center rounded-full bg-elevated font-semibold uppercase text-fg-2', className)}>
      {p.username.slice(0, 1)}
    </span>
  )
}

/** People by username, from the room you're in: the host and everyone with them. */
function useRoomPeople() {
  const room = useRoom((s) => s.room)
  return (name: string): Person => (room?.host.username === name ? room.host : room?.guests.find((g) => g.username === name)) ?? { username: name }
}

function PeopleModal({ open, onClose, title, people, hostName, cohosts, canGrant }: { open: boolean; onClose: () => void; title: string; people: Person[]; hostName?: string; cohosts?: string[]; /** the host: can make people co-hosts */ canGrant?: boolean }) {
  const setCohost = useRoom((s) => s.setCohost)
  return (
    <Modal open={open} onClose={onClose} className="max-w-xs p-5">
      <div className="font-display mb-3 pr-8 text-2xl">{title}</div>
      <ul className="max-h-[60dvh] space-y-2 overflow-y-auto">
        {people.map((p) => (
          <li key={p.username} className="flex items-center gap-3">
            <PersonPic p={p} className="h-9 w-9 text-sm" />
            <span className="min-w-0 flex-1 truncate">{p.username}</span>
            {p.username === hostName && <span className="font-display shrink-0 rounded-full bg-brand-surface px-2 py-0.5 text-xs text-brand">Host</span>}
            {p.username !== hostName && cohosts?.includes(p.username) && !canGrant && <span className="font-display shrink-0 rounded-full bg-brand-surface px-2 py-0.5 text-xs text-brand">Co-host</span>}
            {p.guest && !cohosts?.includes(p.username) && !canGrant && <span className="shrink-0 text-xs text-fg-3">Guest</span>}
            {canGrant && p.username !== hostName && (
              // The host hands out co-host rights (and takes them back) right here
              <button
                type="button"
                onClick={() => setCohost(p.username, !cohosts?.includes(p.username))}
                aria-pressed={!!cohosts?.includes(p.username)}
                className={cx(
                  'touch-lg shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition-colors',
                  cohosts?.includes(p.username) ? 'bg-brand text-black' : 'border border-line text-fg-2 hover:text-fg',
                )}
              >
                {cohosts?.includes(p.username) ? 'Co-host ✓' : 'Make Co-host'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  )
}

/** Up to two overlapping pictures of who upvoted, then "+N"; tapping shows everyone. */
export function VoterStack({ names, big }: { names: string[]; big?: boolean }) {
  const [open, setOpen] = useState(false)
  const person = useRoomPeople()
  if (!names.length) return null
  const people = names.map(person)
  const size = big ? 'h-7 w-7 text-xs' : 'h-5 w-5 text-[10px]'
  return (
    <>
      <button type="button" aria-label={`Upvoted by ${names.join(', ')}`} onClick={() => setOpen(true)} className="-my-2 flex shrink-0 items-center py-2">
        {people.slice(0, 2).map((p, i) => (
          <PersonPic key={p.username} p={p} className={cx(size, 'ring-2 ring-surface', i > 0 && '-ml-1.5')} />
        ))}
        {people.length > 2 && (
          <span className={cx(size, '-ml-1.5 grid place-items-center rounded-full bg-brand font-bold tabular-nums text-black ring-2 ring-surface')}>+{people.length - 2}</span>
        )}
      </button>
      <PeopleModal open={open} onClose={() => setOpen(false)} title="Upvoted By" people={people} />
    </>
  )
}

/** Who's here at a glance (a few overlapping pictures and the head count); tapping lists everyone, host first. */
export function RoomPeopleButton({ host, guests, cohosts, canGrant = false }: { host: Person; guests: Person[]; cohosts?: string[]; canGrant?: boolean }) {
  const [open, setOpen] = useState(false)
  const everyone = [host, ...guests]
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${everyone.length} in the room: see who's here`}
        className="touch-lg flex shrink-0 items-center gap-1.5 rounded-full px-2 text-sm text-fg-2 hover:bg-elevated hover:text-fg"
      >
        <span className="flex">
          {everyone.slice(0, 3).map((p, i) => (
            <PersonPic key={p.username} p={p} className={cx('h-7 w-7 text-xs ring-2 ring-canvas', i > 0 && '-ml-2.5')} />
          ))}
        </span>
        <Users className="h-4 w-4 max-sm:hidden" />
        <span className="tabular-nums">{everyone.length}</span>
      </button>
      <PeopleModal open={open} onClose={() => setOpen(false)} title="In the Room" people={[host, ...guests]} hostName={host.username} cohosts={cohosts} canGrant={canGrant} />
    </>
  )
}
