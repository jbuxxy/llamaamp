// A song's cover that plays a short preview when tapped (room guests sampling songs before adding them).
import { Pause, Play } from 'lucide-react'
import type { Track } from '@/shared/types'
import { togglePreview, usePreview } from '../audio/preview'
import { Cover, cx, Spinner } from './ui'

export function PreviewCover({ t, code, className, size = 96 }: { t: Track; code: string; className?: string; size?: number }) {
  const on = usePreview((s) => s.id === t.id)
  const loading = usePreview((s) => s.id === t.id && s.loading)
  return (
    <button
      type="button"
      onClick={() => togglePreview(code, t)}
      aria-label={on ? `Stop the preview of ${t.title}` : `Preview ${t.title}`}
      aria-pressed={on}
      className={cx('group/pv relative shrink-0 overflow-hidden', className)}
    >
      <Cover thumb={t.thumb} size={size} room={code} className="h-full w-full" />
      <span className={cx('absolute inset-0 grid place-items-center bg-black/45 text-white transition-opacity', on ? 'opacity-100' : 'opacity-70 group-hover/pv:opacity-100')}>
        {loading ? <Spinner className="h-5 w-5 text-white" /> : on ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
      </span>
      {/* 30 seconds, drawn down the bottom edge */}
      {on && !loading && <span className="absolute inset-x-0 bottom-0 h-1 origin-left animate-[preview-run_30s_linear_forwards] bg-amb" />}
    </button>
  )
}
