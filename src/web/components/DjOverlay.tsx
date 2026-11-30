// The Drive Mode llamas (Settings → DJ Llama in Drive mode): DJ Llama spinning behind the music player, and the
// reading llama in the corner of the audiobook screen. They stay put while anything is loaded and simply freeze
// when it's paused.
import { AnimatePresence, motion } from 'motion/react'
import { useEffect } from 'react'
import { usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import { DjLlama, ReadingLlama } from './ReadingLlama'
import { cx } from './ui'

/** Is the Drive llama on? (the book screen makes room for him only then) */
export const useDriveLlama = () => useSettings((s) => s.djOverlay)

/** The llama's width in Drive, scaled by the Size setting (also its real size in the Settings preview) */
export const LLAMA_WIDTH = 'w-[calc(min(23vw,265px)*var(--llama-size,1))] short:w-[calc(min(17vw,160px)*var(--llama-size,1))]'

export const LLAMA_BOUNCE_MAX = 1.5

/** Publishes the Size and Bounce settings to the CSS that uses them. */
export function useLlamaStyle() {
  const size = useSettings((s) => s.llamaSize)
  const bounce = useSettings((s) => s.llamaBounce)
  useEffect(() => {
    const root = document.documentElement.style
    root.setProperty('--llama-size', String(size))
    root.setProperty('--llama-bounce', String(Math.min(bounce, LLAMA_BOUNCE_MAX))) // saved values can predate the limit
  }, [size, bounce])
}

export function DjOverlay({ kind = 'dj', className }: { kind?: 'dj' | 'reading'; className?: string }) {
  const on = useDriveLlama()
  const show = usePlayer((s) => (kind === 'dj' ? !s.book && !!s.current : !!s.book))
  const playing = usePlayer((s) => s.playing)
  if (!on) return null
  const Clip = kind === 'dj' ? DjLlama : ReadingLlama
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          key={`${kind}-overlay`}
          initial={{ opacity: 0, y: 30, scale: 0.9 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 30, scale: 0.9 }}
          transition={{ type: 'spring', stiffness: 260, damping: 26 }}
          className={cx('pointer-events-none absolute', className)}
        >
          {/* static soft floor shadow (a drop-shadow filter would be re-rendered on every video frame) */}
          <div className="absolute inset-x-[12%] bottom-0 h-[14%] rounded-[50%] bg-black/45 blur-xl" />
          <div className="bass-fx bass-scale relative origin-bottom">
            <Clip playing={show && playing} />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
