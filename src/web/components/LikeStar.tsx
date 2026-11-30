// The favorite star under a song, like Plexamp's: an outline until tapped, then filled in the ambient color.
import { Star } from 'lucide-react'
import { useEffect } from 'react'
import { useLiked } from '../store/liked'
import { useRoom } from '../store/room'
import { cx } from './ui'

export function LikeStar({ trackId, size = 'md', className }: { trackId?: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const nameGuest = useRoom((s) => !!s.guest)
  const load = useLiked((s) => s.load)
  const liked = useLiked((s) => !!trackId && s.ids.has(trackId))
  const toggle = useLiked((s) => s.toggle)
  useEffect(() => {
    if (!nameGuest) load()
  }, [nameGuest, load])
  // Name-only guests have no Plex account to keep favorites in
  if (nameGuest || !trackId) return null
  const icon = size === 'lg' ? 'h-8 w-8' : size === 'sm' ? 'h-5 w-5' : 'h-6 w-6'
  return (
    <button
      type="button"
      onClick={() => void toggle(trackId)}
      aria-pressed={liked}
      aria-label={liked ? 'Remove from favorites' : 'Add to favorites'}
      title={liked ? 'Favorite (in ❤️ Tracks)' : 'Favorite'}
      className={cx('touch-lg -m-2 grid shrink-0 place-items-center p-2 transition-transform active:scale-90', className)}
    >
      <Star className={cx(icon, 'transition-colors', liked ? 'fill-current text-amb' : 'text-fg-3 hover:text-fg')} strokeWidth={liked ? 1.5 : 2} />
    </button>
  )
}
