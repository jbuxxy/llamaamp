import { describe, expect, test } from 'bun:test'
import type { Book } from '../src/shared/types'
import { editionName, folderKey, folderLabel, withoutLabel, workKey } from '../src/server/versions'
import { floatLayout, stackEntries } from '../src/web/lib/stacks'

describe('versions', () => {
  test('copies of one book share a key by their folders, editions and renamed titles included', () => {
    const hp = '/audiobooks/J.K. Rowling/Harry Potter'
    const dale = folderKey(`${hp}/Book 1 - Harry Potter and the Sorcerer's Stone, Book 1 (Jim Dale)`, 'J.K. Rowling')
    expect(dale).toBe('a:jk rowling|t:harry potter and the sorcerers stone#1')
    // Stephen Fry's album says "Philosopher's Stone"; its folder doesn't
    expect(folderKey(`${hp}/Book 1 - Harry Potter and the Sorcerer's Stone, Book 1 (Stephen Fry)`, 'J.K. Rowling')).toBe(dale)
    expect(folderKey('/audiobooks/J.K. Rowling/Harry Potter (Full-Cast Editions)/Book 1 - Harry Potter and the Sorcerer’s Stone (Full-Cast Edition)', 'J. K. Rowling')).toBe(dale)
    expect(folderKey(`${hp}/Book 2 - Harry Potter and the Chamber of Secrets, Book 2 (Jim Dale)`, 'J.K. Rowling')).not.toBe(dale)
    const lotr = '/audiobooks/J. R. R. Tolkien/The Lord of the Rings/Book 1 - The Fellowship of the Ring'
    expect(folderKey(`${lotr} (Rob Inglis)`, 'J. R. R. Tolkien')).toBe(folderKey(`${lotr} (Andy Serkis)`, 'J. R. R. Tolkien'))
  })

  test('a folder that only splits a book into discs goes by the one above it', () => {
    expect(folderKey('/audiobooks/Andy Weir/Artemis/CD 2', 'Andy Weir')).toBe(workKey('Artemis', 'Andy Weir'))
  })

  test('a version is named for its edition, else the label in its folder', () => {
    expect(editionName('Harry Potter and the Sorcerer’s Stone (Full-Cast Edition)')).toBe('Full Cast')
    expect(editionName('The Hobbit', 'The Lord of the Rings Book 0.5 - The Hobbit (Andy Serkis)')).toBeUndefined()
    expect(editionName('Dune (Unabridged)')).toBeUndefined()
    const hp = "/audiobooks/J.K. Rowling/Harry Potter/Book 1 - Harry Potter and the Sorcerer's Stone, Book 1"
    expect(folderLabel(`${hp} (Jim Dale)`, "Harry Potter and the Sorcerer's Stone, Book 1")).toBe('Jim Dale')
    expect(folderLabel(hp, "Harry Potter and the Sorcerer's Stone, Book 1")).toBeUndefined()
    expect(folderLabel('/a/Book 1 - X (Full-Cast Edition)', 'X')).toBeUndefined()
  })

  test('the title is the fallback key', () => {
    expect(workKey('The Fellowship of the Ring (Andy Serkis)', 'J. R. R. Tolkien', '1')).toBe('a:jrr tolkien|t:fellowship of the ring#1')
    expect(workKey('', 'Someone')).toBe('')
  })

  test('a version label comes off the title only when it names the narrator', () => {
    expect(withoutLabel('The Hobbit (Andy Serkis)', ['Andy Serkis'])).toEqual({ title: 'The Hobbit', label: 'Andy Serkis' })
    expect(withoutLabel('Holes (Version 2)', [])).toEqual({ title: 'Holes', label: 'Version 2' })
    expect(withoutLabel("Harry Potter and the Philosopher's Stone (Narrated by Stephen Fry)", ['Stephen Fry'])).toEqual({
      title: "Harry Potter and the Philosopher's Stone",
      label: 'Stephen Fry',
    })
    expect(withoutLabel('Harry Potter and the Sorcerer’s Stone (Full-Cast Edition)', ['Hugh Laurie'])).toEqual({ title: 'Harry Potter and the Sorcerer’s Stone (Full-Cast Edition)' })
  })
})

describe('shelf stacks', () => {
  const book = (id: string, extra: Partial<Book> = {}): Book => ({ id, title: `Book ${id}`, author: 'A', parts: 1, ...extra })

  test('copies join the spot of the first, the one opened last in front', () => {
    const e = stackEntries([book('1'), book('2', { stack: 's' }), book('3'), book('4', { stack: 's', stackFront: true })])
    expect(e.map((x) => x.books.map((b) => b.id))).toEqual([['1'], ['2', '4'], ['3']])
    expect(e[1].front.id).toBe('4')
  })

  test('a stack the filter left one copy of is just that book', () => {
    const e = stackEntries([book('2', { stack: 's' })])
    expect(e[0].books.length).toBe(1)
    expect(e[0].front.id).toBe('2')
  })
})

describe('floating versions', () => {
  const phone = { width: 390, height: 844 }
  const inside = (l: ReturnType<typeof floatLayout>, v: { width: number; height: number }) =>
    l.slots.every((s) => s.x - l.size / 2 >= 0 && s.x + l.size / 2 <= v.width && s.y - l.size / 2 >= 0 && s.y + l.size / 2 <= v.height)

  test('they float to the middle of the screen, side by side', () => {
    const l = floatLayout(3, { left: 20, top: 600, width: 94, height: 94 }, phone)
    expect(inside(l, phone)).toBe(true)
    expect(new Set(l.slots.map((s) => Math.round(s.y - Math.abs(s.rotate) * (14 / 6)))).size).toBe(1) // one row
    expect(Math.abs(l.slots[1].y - phone.height / 2)).toBeLessThan(80)
    expect(l.slots[0].rotate).toBeLessThan(0) // fanned
  })

  test('wherever the stack is, the same place', () => {
    const low = floatLayout(3, { left: 20, top: 600, width: 94, height: 94 }, phone)
    const high = floatLayout(3, { left: 140, top: 10, width: 94, height: 94 }, phone)
    expect(high).toEqual(low)
  })

  test('more than fit in a row wrap, and still stay on screen', () => {
    const l = floatLayout(7, { left: 140, top: 400, width: 94, height: 94 }, phone)
    expect(inside(l, phone)).toBe(true)
    expect(l.size).toBeGreaterThanOrEqual(84)
  })

  test('a wide screen gives them room to be big', () => {
    expect(floatLayout(2, { left: 600, top: 700, width: 128, height: 128 }, { width: 1440, height: 900 }).size).toBe(170)
  })
})
