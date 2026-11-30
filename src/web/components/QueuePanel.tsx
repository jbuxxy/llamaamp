import { ChevronUp, SkipForward, Trash2, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { upcomingFromPlaylist } from '@/shared/queue'
import type { QueueRequest, SkipTarget } from '@/shared/types'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { VoterStack } from './People'
import { SaveQueueButton } from './Playlists'
import { Cover, cx, JukeboxIcon } from './ui'

/**
 * Swipe a row left to remove it (red with a trash can underneath, like mail apps). A short drag springs
 * back; past the threshold the row slides off and `onRemove` runs. Vertical scrolling is untouched.
 */
function SwipeToRemove({ onRemove, enabled = true, children }: { onRemove: () => void; enabled?: boolean; children: ReactNode }) {
  const dragged = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [gone, setGone] = useState(false)
  if (!enabled) return <>{children}</>
  return (
    <div className="relative overflow-hidden rounded-xl">
      <div className={cx('absolute inset-0 flex items-center justify-end rounded-xl bg-red-600 pr-5 text-white transition-opacity', dragging || gone ? 'opacity-100' : 'opacity-0')} aria-hidden>
        <Trash2 className="h-5 w-5" />
      </div>
      <motion.div
        drag={gone ? false : 'x'}
        dragDirectionLock
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={{ left: 0.9, right: 0 }}
        animate={gone ? { x: '-110%' } : undefined}
        transition={{ type: 'tween', duration: 0.18 }}
        onDragStart={() => {
          dragged.current = true
          setDragging(true)
        }}
        onDragEnd={(_, info) => {
          setDragging(false)
          setTimeout(() => (dragged.current = false), 60)
          if (info.offset.x < -100 || (info.offset.x < -40 && info.velocity.x < -500)) {
            setGone(true)
            setTimeout(onRemove, 180)
          }
        }}
        onClickCapture={(e) => {
          if (dragged.current) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
        style={{ touchAction: 'pan-y' }}
        className={cx('relative rounded-xl', (dragging || gone) && 'bg-surface')}
      >
        {children}
      </motion.div>
    </div>
  )
}

/** "Clear" that asks once: the first tap arms it (red "Clear All?") for a few seconds, the second clears. */
function ClearQueueButton({ disabled }: { disabled: boolean }) {
  const clearQueue = usePlayer((s) => s.clearQueue)
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3500)
    return () => clearTimeout(t)
  }, [armed])
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label="Clear queue"
      onClick={() => {
        if (!armed) return setArmed(true)
        setArmed(false)
        clearQueue()
      }}
      className={cx(
        'touch-lg flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition-colors disabled:opacity-40',
        armed ? 'bg-red-600 font-semibold text-white' : 'text-fg-2 hover:bg-elevated hover:text-fg',
      )}
    >
      <Trash2 className="h-4 w-4" /> {armed ? 'Clear All?' : <span className="max-sm:hidden">Clear</span>}
    </button>
  )
}

/** A guest's vote to skip a song ("Vote Skip", then "1/2"); enough votes and it's skipped. Tap again to take the
 *  vote back. The host doesn't vote: they skip outright. */
export function SkipVoteButton({ target, big, iconOnly }: { target: SkipTarget; big?: boolean; /** tight rows: the tally instead of the words */ iconOnly?: boolean }) {
  const myName = useRoom((s) => s.me?.username ?? s.guest?.name)
  const voters = useRoom((s) => s.room?.skips?.[target]) ?? []
  const needed = useRoom((s) => s.room?.skipNeeded ?? 2)
  const skipVote = useRoom((s) => s.skipVote)
  const voted = !!myName && voters.includes(myName)
  return (
    <button
      type="button"
      onClick={() => skipVote(target)}
      aria-label={voted ? 'Take back your skip vote' : `Vote to skip (${voters.length} of ${needed} votes)`}
      aria-pressed={voted}
      title={`Vote to skip: it's skipped at ${needed} votes`}
      className="group/skip -my-2 shrink-0 py-2"
    >
      <span
        className={cx(
          'flex items-center gap-1 rounded-full font-semibold tabular-nums transition-colors',
          big ? 'h-8 px-2.5 text-base' : 'h-6 px-2 text-xs',
          voted ? 'bg-red-500 text-white' : 'bg-elevated text-fg-2 group-hover/skip:text-fg',
        )}
      >
        <SkipForward className={big ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={2.5} />
        {iconOnly ? `${voters.length}/${needed}` : voters.length ? `Vote Skip ${voters.length}/${needed}` : 'Vote Skip'}
      </span>
    </button>
  )
}

/** Who put a request in the queue: a jukebox guest (badge with their name) or your own "Play Next". */
function fromGuest(r: QueueRequest, myName?: string) {
  return !!r.requestedBy.guest || (!!myName && r.requestedBy.username !== myName && r.requestedBy.username !== 'You')
}

function RequestRow({ r, i, canRemove, canSkip, room, big }: { r: QueueRequest; i: number; canRemove: boolean; canSkip: boolean; room?: string; big?: boolean }) {
  const me = useRoom((s) => s.me)
  const vote = useRoom((s) => s.vote)
  const remove = useRoom((s) => s.remove)
  const removeLocal = usePlayer((s) => s.removeLocal)
  const voted = !!me && r.voters.includes(me.username)
  const guest = fromGuest(r, me?.username)
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -20 }}
      transition={{ type: 'spring', stiffness: 500, damping: 38 }}
      className={cx('flex items-center gap-3 rounded-xl border-l-4 py-2 pl-2 pr-1 hover:bg-elevated', guest ? 'border-brand bg-brand-surface/40' : 'border-transparent')}
    >
      <span className={cx('w-5 shrink-0 text-right tabular-nums text-fg-3', big ? 'text-base' : 'text-sm')}>{i + 1}</span>
      <Cover thumb={r.track.thumb} size={96} room={room} className={cx('shrink-0 rounded-md', big ? 'h-14 w-14' : 'h-11 w-11')} />
      {/* Title gets the whole width; who added it sits on the second line, before the artist */}
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{r.track.title}</div>
        <div className={cx('mt-0.5 flex min-w-0 items-center gap-1.5', big ? 'text-base' : 'text-sm')}>
          {guest ? (
            <span className={cx('flex min-w-0 max-w-[55%] shrink-0 items-center gap-1 rounded-full bg-brand-surface px-2 py-px font-medium text-brand', big ? 'text-sm' : 'text-xs')}>
              {r.requestedBy.thumb ? (
                <img src={r.requestedBy.thumb} alt="" className={cx('-ml-1 shrink-0 rounded-full object-cover', big ? 'h-5 w-5' : 'h-4 w-4')} />
              ) : (
                <JukeboxIcon className={cx('shrink-0', big ? 'h-4 w-4' : 'h-3 w-3')} />
              )}
              <span className="truncate">{r.requestedBy.username}</span>
            </span>
          ) : (
            <span className={cx('shrink-0 rounded-full bg-elevated px-2 py-px text-fg-3', big ? 'text-sm' : 'text-xs')}>Play Next</span>
          )}
          <span className="truncate text-fg-2">{r.track.artist}</span>
        </div>
      </div>
      {/* The vote chip with who voted under it, so the row's title keeps its width on phones */}
      <div className="flex shrink-0 flex-col items-center gap-1">
      {room !== undefined || useRoom.getState().room ? (
        // Small vote chip ("^ 2"); the padding around it keeps a comfortable tap area without the bulk
        <button
          type="button"
          onClick={() => vote(r.id)}
          aria-label="Upvote"
          className="group/vote -my-2 shrink-0 py-2"
        >
          <span
            className={cx(
              'flex items-center gap-0.5 rounded-full font-semibold tabular-nums transition-colors',
              big ? 'h-8 px-2.5 text-base' : 'h-6 px-1.5 text-xs',
              voted ? 'bg-brand text-black' : 'bg-elevated text-fg-2 group-hover/vote:text-fg',
            )}
          >
            <ChevronUp className={big ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={2.5} />
            {r.voters.length}
          </span>
        </button>
      ) : null}
      <VoterStack names={r.voters} big={big} />
      </div>
      {canSkip && <SkipVoteButton target={`req:${r.id}`} big={big} iconOnly={!big} />}
      {canRemove && (
        // In the player's queue touch screens swipe the row left and mice get the ×; on the room page the × always
        // shows, so guests can see which songs are theirs to take back (and the host, that any are)
        <button
          type="button"
          aria-label={`Remove ${r.track.title}`}
          onClick={() => (useRoom.getState().room ? remove(r.id) : removeLocal(r.id))}
          className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-full text-fg-3 hover:bg-canvas hover:text-fg', room === undefined && '[@media(pointer:coarse)]:hidden')}
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </motion.div>
  )
}

export function RequestList({ requests, room, isHost, big }: { requests: QueueRequest[]; room?: string; isHost: boolean; big?: boolean }) {
  const myName = useRoom((s) => s.me?.username ?? s.guest?.name)
  return (
    <div className="flex flex-col">
      <AnimatePresence initial={false}>
        {requests.map((r, i) => {
          const canRemove = isHost || r.requestedBy.username === myName
          return (
            <SwipeToRemove key={r.id} enabled={canRemove} onRemove={() => (useRoom.getState().room ? useRoom.getState().remove(r.id) : usePlayer.getState().removeLocal(r.id))}>
              {/* On the room page anyone else's request can be voted out, the host's vote counting like any other */}
              <RequestRow r={r} i={i} room={room} big={big} canRemove={canRemove} canSkip={room !== undefined && r.requestedBy.username !== myName} />
            </SwipeToRemove>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

/** Everything that plays next, in order: jukebox requests / "Play Next" picks first, then the rest of the playlist. */
export function useUpNext(limit: number) {
  const room = useRoom((s) => (s.role === 'host' ? s.room : null))
  const localRequests = usePlayer((s) => s.localRequests)
  // Field selectors: the store's position ticks 10×/s and this list shouldn't re-render with it
  const playlist = usePlayer((s) => s.playlist)
  const order = usePlayer((s) => s.order)
  const orderPos = usePlayer((s) => s.orderPos)
  const repeat = usePlayer((s) => s.repeat)
  return { room, requests: room?.requests ?? localRequests, upcoming: upcomingFromPlaylist(playlist, order, orderPos, limit, repeat), playlist, orderPos }
}

/** The host's single up-next list (the Sandwich Priority Queue, flattened). */
export function QueuePanel({ limit = 30, big = false }: { limit?: number; big?: boolean }) {
  const { room, requests, upcoming, playlist, orderPos } = useUpNext(limit)
  const contextTitle = usePlayer((s) => s.contextTitle)
  const djMode = usePlayer((s) => s.djMode)
  const jumpTo = usePlayer((s) => s.jumpTo)
  const order = usePlayer((s) => s.order)
  const removeUpcoming = usePlayer((s) => s.removeUpcoming)
  // Each upcoming row's spot in `order` (wraps when repeating) — also its stable key, so a removed row's
  // swipe state never carries over to the row that slides into its place
  const posOf = (i: number) => (orderPos + 1 + i) % Math.max(1, order.length)
  return (
    <div className={big ? 'text-xl' : undefined}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className={cx('font-display min-w-0 truncate', big ? 'text-2xl' : 'text-xl')}>
          Up Next
          {room && <span className="text-fg-3"> · {room.code}</span>}
        </h3>
        <div className="flex items-center gap-1">
          {!big && <SaveQueueButton tracks={playlist} title={contextTitle ?? ''} />}
          <ClearQueueButton disabled={!requests.length && !upcoming.length} />
        </div>
      </div>
      {!!requests.length && <RequestList requests={requests} isHost big={big} />}
      {room && !requests.length && (
        <p className={cx('mb-2 flex items-center gap-2 px-2 text-fg-3', big ? 'text-lg' : 'text-sm')}>
          <JukeboxIcon className="h-4 w-4 shrink-0" /> Songs guests add jump in here, ahead of the playlist.
        </p>
      )}
      {!!upcoming.length && contextTitle && (
        <div className={cx('mt-3 mb-1 px-2 text-fg-3', big ? 'text-lg' : 'text-xs uppercase tracking-wide')}>From {contextTitle}</div>
      )}
      <div className="flex flex-col">
        {upcoming.map((t, i) => (
          <SwipeToRemove key={order[posOf(i)]} onRemove={() => removeUpcoming(posOf(i))}>
          <div className="group flex items-center rounded-xl hover:bg-elevated">
          <button
            type="button"
            onClick={() => jumpTo(posOf(i))}
            className={cx('flex min-w-0 flex-1 items-center gap-3 rounded-xl border-l-4 border-transparent px-2 text-left', big ? 'min-h-16 py-2' : 'py-2')}
          >
            <span className={cx('w-5 text-right tabular-nums text-fg-3', big ? 'text-base' : 'text-sm')}>{requests.length + i + 1}</span>
            <Cover thumb={t.thumb} size={96} className={cx('rounded-md', big ? 'h-14 w-14' : 'h-10 w-10')} />
            <div className="min-w-0 flex-1">
              <div className="truncate">{t.title}</div>
              <div className={cx('truncate text-fg-2', big ? 'text-base' : 'text-sm')}>{t.artist}</div>
            </div>
          </button>
          {/* Mouse users get an × on hover; touch users swipe */}
          <button
            type="button"
            aria-label="Remove"
            onClick={() => removeUpcoming(posOf(i))}
            className="mr-1 hidden h-8 w-8 shrink-0 place-items-center rounded-full text-fg-3 hover:bg-canvas hover:text-fg [@media(pointer:fine)]:group-hover:grid"
          >
            <X className="h-4 w-4" />
          </button>
          </div>
          </SwipeToRemove>
        ))}
        {!upcoming.length && <p className={cx('px-2 text-fg-3', big ? 'text-lg' : 'text-sm')}>End of playlist{djMode ? ' — DJ mode will keep it going.' : '.'}</p>}
      </div>
    </div>
  )
}
