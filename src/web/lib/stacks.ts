// Stacks on the shelf: copies of one book (versions, see server/versions.ts) share a spot, the one opened or listened
// to last in front. And where a stack's covers float to when it's opened.
import type { Book } from '@/shared/types'

/** One spot on the shelf: a book, or a stack of its versions. */
export interface ShelfEntry {
  key: string
  front: Book
  books: Book[]
}

/** The shelf's spots, in order: copies of one book join the spot of the first of them. */
export function stackEntries(books: Book[]): ShelfEntry[] {
  const out: ShelfEntry[] = []
  const at = new Map<string, ShelfEntry>()
  for (const b of books) {
    if (!b.stack) {
      out.push({ key: b.id, front: b, books: [b] })
      continue
    }
    let e = at.get(b.stack)
    if (!e) {
      e = { key: `stack:${b.stack}`, front: b, books: [] }
      at.set(b.stack, e)
      out.push(e)
    }
    e.books.push(b)
  }
  // The filter may have left one copy of a stack: that's just the book
  for (const e of at.values()) e.front = e.books.find((b) => b.stackFront) ?? e.books[0]
  return out
}

export interface Box {
  left: number
  top: number
  width: number
  height: number
}
/** Where one floating cover hovers: its center, and a slight turn (the ends of the fan). */
export interface FloatSlot {
  x: number
  y: number
  rotate: number
}
export interface FloatLayout {
  size: number
  slots: FloatSlot[]
  /** the heading: its center, and the top of the covers it sits above */
  headX: number
  headY: number
}

/** Room under each cover for its shadow and name */
export const FLOAT_LABEL = 64
const GAP = 20
const EDGE = 16
const HEAD = 72

/** Where n covers float out of a stack at origin to: a gentle fan above it (or below, or in the middle of the screen,
 *  wherever there's room), as big as fits, in rows when they don't fit in one. */
export function floatLayout(n: number, origin: Box, view: { width: number; height: number }, maxSize = 170): FloatLayout {
  const room = view.width - EDGE * 2
  let size = Math.min(maxSize, (room - GAP * (n - 1)) / n)
  size = Math.max(Math.min(84, maxSize), Math.floor(size))
  const perRow = Math.max(1, Math.min(n, Math.floor((room + GAP) / (size + GAP))))
  const rows = Math.ceil(n / perRow)
  const blockW = perRow * size + (perRow - 1) * GAP
  const blockH = rows * (size + FLOAT_LABEL) + (rows - 1) * GAP
  const ox = origin.left + origin.width / 2
  const cx = Math.min(Math.max(ox, blockW / 2 + EDGE), view.width - blockW / 2 - EDGE)
  // Above the stack if it fits under the heading; else below it; else the middle of the screen
  let top = origin.top - 28 - blockH
  if (top < HEAD + EDGE) {
    top = origin.top + origin.height + 28 + HEAD
    if (top + blockH > view.height - EDGE) top = Math.max(HEAD + EDGE, (view.height - blockH + HEAD) / 2)
  }
  const slots: FloatSlot[] = []
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / perRow)
    const col = i % perRow
    const inRow = Math.min(perRow, n - row * perRow)
    const rowW = inRow * size + (inRow - 1) * GAP
    // -1 … 1 across the row: the ends sit a little lower and turn outwards, like a fan
    const t = inRow > 1 ? (col - (inRow - 1) / 2) / ((inRow - 1) / 2) : 0
    slots.push({
      x: cx - rowW / 2 + col * (size + GAP) + size / 2,
      y: top + row * (size + FLOAT_LABEL + GAP) + size / 2 + Math.abs(t) * 14,
      rotate: t * 6,
    })
  }
  return { size, slots, headX: cx, headY: top - 14 }
}
