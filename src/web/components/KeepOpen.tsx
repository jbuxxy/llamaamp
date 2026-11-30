// A room that has run a long time (8 hours, then every 2 after a yes) asks whoever runs it whether to
// keep it going. Nobody answering closes it, so a DJ left playing in an empty room doesn't run forever.
import { useEffect, useState } from 'react'
import { canRunRoom, useRoom } from '../store/room'
import { Modal } from './ui'

export function KeepOpenPrompt() {
  const room = useRoom((s) => s.room)
  const canRun = useRoom(canRunRoom)
  const isHost = useRoom((s) => s.role === 'host')
  const send = useRoom((s) => s.send)
  const closeRoom = useRoom((s) => s.closeRoom)
  const closesAt = room?.closesAt
  // Server clock minus ours, so the countdown is right even if this device's clock is off
  const [skew, setSkew] = useState(0)
  useEffect(() => {
    if (room?.serverNow) setSkew(room.serverNow - Date.now())
  }, [room?.serverNow])
  const [hidden, setHidden] = useState<number | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!closesAt) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [closesAt])
  const open = !!room && canRun && !!closesAt && hidden !== closesAt
  const left = closesAt ? Math.max(0, closesAt - (now + skew)) : 0
  const mins = Math.floor(left / 60000)
  const secs = Math.floor((left % 60000) / 1000)
  return (
    <Modal open={open} onClose={() => setHidden(closesAt ?? null)} className="max-w-sm text-center">
      <div className="font-display text-2xl">Keep {room?.name} Going?</div>
      <p className="mt-2 text-fg-2">
        The room has been open a long time. It closes in{' '}
        <span className="font-medium tabular-nums text-fg">
          {mins}:{String(secs).padStart(2, '0')}
        </span>{' '}
        unless someone running it keeps it open.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        {isHost && (
          <button type="button" onClick={() => closeRoom()} className="touch-lg rounded-full px-5 py-2.5 text-fg-3 hover:text-fg">
            End Room
          </button>
        )}
        <button type="button" onClick={() => send({ t: 'keep-open' })} className="touch-lg font-display rounded-full bg-brand px-7 py-2.5 text-xl text-black">
          Keep It Going
        </button>
      </div>
      <p className="mt-3 text-xs text-fg-3">Keeps it open 2 more hours, then asks again.</p>
    </Modal>
  )
}
