// Which books are under way: started, not finished, and not sitting at the end (a book marked finished and then not,
// or one that ran out without the last save saying so). The latest listened first.
import type { Book } from '@/shared/types'

/** Closer to the end than this counts as done */
const AT_END_MS = 30_000

export const inProgress = (books: Book[]) =>
  books
    .filter((b) => {
      const p = b.progress
      return !!p && !p.finished && p.position > 0 && !(p.duration > 0 && p.duration - p.position <= AT_END_MS)
    })
    .sort((a, b) => b.progress!.updatedAt - a.progress!.updatedAt)
