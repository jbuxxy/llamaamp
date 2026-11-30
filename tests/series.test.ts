import { describe, expect, mock, test } from 'bun:test'

// Only the series logic is under test; it lives beside its component
mock.module('../src/web/components/Books', () => ({ BookCover: () => null }))
mock.module('../src/web/components/ui', () => ({ Modal: () => null, Spinner: () => null }))
mock.module('../src/web/store/book', () => ({ useBook: {} }))
mock.module('../src/web/store/player', () => ({ BOOK_ENDED: 'x', usePlayer: {} }))
mock.module('../src/web/store/toast', () => ({ toast: () => {} }))
mock.module('../src/web/lib/api', () => ({ Api: {} }))
const { nextInSeries } = await import('../src/web/components/SeriesNext')

const book = (id: string, sequence?: string, finished = false, name = 'Cosmere') => ({ id, title: id, author: 'A', parts: 1, series: sequence === undefined ? undefined : { name, sequence }, progress: finished ? { finished: true } : undefined }) as never

describe('nextInSeries', () => {
  const all = [book('b1', '1', true), book('b2', '2', true), book('b3', '3'), book('b4', '4'), book('other', '9', false, 'Other'), book('none')]
  test('picks the lowest unfinished number after this one', () => expect((nextInSeries(book('b2', '2'), all) as { id: string }).id).toBe('b3'))
  test('skips a later book already finished', () => expect((nextInSeries(book('b1', '1'), [book('b2', '2', true), book('b3', '3')]) as { id: string }).id).toBe('b3'))
  test('handles decimal numbers in order', () => expect((nextInSeries(book('a', '1'), [book('c', '2'), book('n', '1.5')]) as { id: string }).id).toBe('n'))
  test('nothing after the last book', () => expect(nextInSeries(book('b4', '4'), all)).toBeNull())
  test('no series, no suggestion', () => expect(nextInSeries(book('none'), all)).toBeNull())
})
