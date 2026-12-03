import { describe, expect, test } from 'bun:test'
import type { Book } from '../src/shared/types'
import { uiText } from '../src/web/lib/uiText'
import { inProgress } from '../src/web/lib/bookProgress'

describe('UI text', () => {
  test('Title Case, small words lowercase unless first or after a colon', () => {
    expect(uiText('Marked as not finished')).toBe('Marked as Not Finished')
    expect(uiText("Can't reach the server: the full shelf comes back with signal.")).toBe("Can't Reach the Server: The Full Shelf Comes Back with Signal.")
    expect(uiText('Not In The Library')).toBe('Not in the Library')
    expect(uiText('a book is being added to the library right now')).toBe('A Book Is Being Added to the Library Right Now')
  })
  test('acronyms, paths and numbers are left as they are', () => {
    expect(uiText('Audiobookshelf said 502 for ABS item')).toBe('Audiobookshelf Said 502 for ABS Item')
    expect(uiText('couldn’t open /api/books/1')).toBe('Couldn’t Open /api/books/1')
  })
  test('no emoji', () => {
    expect(uiText('Marked as finished 🎉')).toBe('Marked as Finished')
    expect(uiText('👍🏽 Saved')).toBe('Saved')
  })
})

describe('continue listening', () => {
  const p = (position: number, finished = false, updatedAt = 1) => ({ trackId: 't', offset: 0, position, duration: 3_600_000, finished, updatedAt })
  const book = (id: string, progress?: Book['progress']): Book => ({ id, title: id, author: 'A', parts: 1, progress })
  test('started and not at the end; the latest first', () => {
    const got = inProgress([
      book('new'),
      book('finished', p(3_600_000, true)),
      book('at the end, not marked', p(3_600_000)),
      book('nearly at the end', p(3_590_000)),
      book('older', p(60_000, false, 1)),
      book('newer', p(120_000, false, 2)),
    ])
    expect(got.map((b) => b.id)).toEqual(['newer', 'older'])
  })
})
