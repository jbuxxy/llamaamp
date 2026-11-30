import { cx } from './ui'

/**
 * LLAMA (white) + AMP (green, slanted). Bebas Neue has no italic, so AMP is
 * skewed rather than browser-faux-italicised — keeps the strokes crisp.
 */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx('wordmark inline-flex items-baseline whitespace-nowrap leading-none', className)} aria-label="LlamaAmp">
      <span className="text-fg">LLAMA</span>
      <span className="ml-[0.06em] inline-block -skew-x-12 text-brand" style={{ textShadow: '0 0 18px rgb(34 197 94 / 0.35)' }}>
        AMP
      </span>
    </span>
  )
}
