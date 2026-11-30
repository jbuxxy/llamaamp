// The sideways player, shared by every view (full player, Drive, music, audiobooks): the title across the top, the
// art on the left, everything else on the right. Sized from its own area (a size container), not the window, so it
// fits beside a sidebar or in the car's split-screen window, and it stacks when that area gets too narrow for two
// columns. `full` is the browsing player, with no visualizer to soak up spare height: art and title sit together in
// the middle of the page, and the right column is as tall as the art, so its top and bottom line up with it. On a big
// screen the art stops growing and the controls scale up instead.
import type { ReactNode } from 'react'
import { cx } from './ui'

export function PlayerLayout({ title, cover, children, full = false }: { title: ReactNode; cover: ReactNode; children: ReactNode; full?: boolean }) {
  return (
    <div className="h-full min-h-0 w-full flex-1 [container-type:size]">
      <div
        className={cx(
          'relative isolate grid h-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-[var(--gap)] gap-y-3 [--cover:min(calc(100cqw-22rem),calc(100cqh-var(--title-h)))] [--gap:1.5rem] [--title-h:4.5rem] short:gap-y-1 short:[--gap:1rem] short:[--title-h:2.25rem]',
          // Stacked: art on top, then the title, then the controls
          '@max-[640px]:grid-cols-[minmax(0,1fr)] @max-[640px]:content-center @max-[640px]:[--cover:max(9rem,min(100cqw,calc(100cqh-24rem)))]',
          full ? 'grid-cols-[auto_minmax(0,40rem)] content-center justify-center [--cover:min(calc(100cqw-22rem),calc(100cqh-var(--title-h)),720px)]' : 'grid-rows-[auto_minmax(0,1fr)] @max-[640px]:grid-rows-none',
        )}
      >
        {/* Starts where the right column starts; a longer title grows leftwards over the space above the art, staying
            right-aligned, and only scrolls if even that isn't enough. Zero width of its own (w-0 min-w-full), or a long
            title would stretch the columns under it and push the controls off screen. */}
        <div className="font-display col-span-2 flex w-0 min-w-full justify-end text-6xl leading-none text-fg short:text-3xl @min-[1200px]:text-7xl @max-[640px]:order-2 @max-[640px]:col-span-1 @max-[640px]:justify-start @max-[640px]:text-4xl">
          <div className="min-w-[calc(100%-var(--cover)-var(--gap))] max-w-full @max-[640px]:min-w-0">{title}</div>
        </div>
        <div className="w-[var(--cover)] @max-[640px]:order-1 @max-[640px]:justify-self-center">{cover}</div>
        <div className={cx('flex min-w-0 flex-col gap-3 short:gap-1 @max-[640px]:order-3', full ? 'min-h-[var(--cover)] @max-[640px]:min-h-0' : 'h-full min-h-0 self-stretch')}>{children}</div>
      </div>
    </div>
  )
}
