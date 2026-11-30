import { describe, expect, test } from 'bun:test'
import { evenly, reorderUpcoming, resolveNext, shuffledOrder, skipsNeeded, sortRequests, spaceArtists, upcomingFromPlaylist, upcomingPos } from '../src/shared/queue'
import type { QueueRequest, Track } from '../src/shared/types'

const t = (id: string, artist = 'A'): Track => ({ id, title: `T${id}`, artist, album: '', duration: 1000 })
const req = (id: string, votes: number, at: number): QueueRequest => ({
  id: `r${id}`,
  track: t(id),
  requestedBy: { username: 'ollie' },
  voters: Array.from({ length: votes }, (_, i) => `v${i}`),
  createdAt: at,
})
const playlist = [t('1'), t('2'), t('3'), t('4')]
const order = [0, 1, 2, 3]

describe('sandwich priority queue', () => {
  test('plays the next playlist track when no requests are waiting', () => {
    const n = resolveNext({ requests: [], playlist, order, orderPos: 0, repeat: 'off', current: null })
    expect(n).toMatchObject({ kind: 'playlist', orderPos: 1, item: { id: '2' } })
  })

  test('guest requests interleave before the playlist and carry attribution', () => {
    const n = resolveNext({ requests: [req('9', 0, 1)], playlist, order, orderPos: 0, repeat: 'off', current: null })
    expect(n?.kind).toBe('request')
    expect(n?.item.requestedBy?.username).toBe('ollie')
  })

  test('playlist resumes at savedIndex + 1 once requests drain', () => {
    // two requests played while orderPos stayed at 1
    const n = resolveNext({ requests: [], playlist, order, orderPos: 1, repeat: 'off', current: { ...t('9'), requestId: 'r9' } })
    expect(n).toMatchObject({ kind: 'playlist', item: { id: '3' } })
  })

  test('requests sort by votes, then age', () => {
    const s = sortRequests([req('a', 1, 1), req('b', 4, 3), req('c', 4, 2), req('d', 0, 0)])
    expect(s.map((r) => r.track.id)).toEqual(['c', 'b', 'a', 'd'])
  })

  test('end of playlist: stop unless repeat all', () => {
    expect(resolveNext({ requests: [], playlist, order, orderPos: 3, repeat: 'off', current: null })).toBeNull()
    expect(resolveNext({ requests: [], playlist, order, orderPos: 3, repeat: 'all', current: null })).toMatchObject({ orderPos: 0 })
  })

  test('repeat one repeats current', () => {
    expect(resolveNext({ requests: [req('9', 2, 1)], playlist, order, orderPos: 1, repeat: 'one', current: t('2') })).toMatchObject({ kind: 'repeat', item: { id: '2' } })
  })

  test('upcoming preview follows the saved index', () => {
    expect(upcomingFromPlaylist(playlist, order, 1, 5).map((x) => x.id)).toEqual(['3', '4'])
  })

  test('shuffle keeps the pinned track first and is a permutation', () => {
    const o = shuffledOrder(50, 17)
    expect(o[0]).toBe(17)
    expect([...o].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i))
  })

  test('spaceArtists avoids back-to-back repeats', () => {
    const out = spaceArtists([t('1', 'X'), t('2', 'X'), t('3', 'Y'), t('4', 'Y')])
    for (let i = 1; i < out.length; i++) expect(out[i].artist).not.toBe(out[i - 1].artist)
  })
})

describe('skip votes', () => {
  test('2 votes in a room of up to 4 people, 3 beyond', () => {
    expect([1, 2, 3, 4, 5, 9].map(skipsNeeded)).toEqual([2, 2, 2, 2, 3, 3])
  })
  const tr = (id: string) => ({ id, title: id, artist: '', album: '', duration: 0 })
  const list = ['a', 'b', 'c', 'd'].map(tr)
  test('finds a playlist song still to come, in play order', () => {
    expect(upcomingPos(list, [2, 0, 3, 1], 0, 'b')).toBe(3)
    expect(upcomingPos(list, [0, 1, 2, 3], 1, 'd')).toBe(3)
  })
  test("doesn't find the playing song or one already played, unless repeating wraps to it", () => {
    expect(upcomingPos(list, [0, 1, 2, 3], 1, 'b')).toBe(-1)
    expect(upcomingPos(list, [0, 1, 2, 3], 2, 'a')).toBe(-1)
    expect(upcomingPos(list, [0, 1, 2, 3], 2, 'a', 'all')).toBe(0)
  })
})

describe('evenly', () => {
  const path = Array.from({ length: 39 }, (_, i) => i)
  test('keeps a short list whole', () => {
    expect(evenly([1, 2, 3], 12)).toEqual([1, 2, 3])
  })
  test('spreads picks across the whole list, in order, without repeats', () => {
    const picked = evenly(path, 12)
    expect(picked).toHaveLength(12)
    expect(new Set(picked).size).toBe(12)
    expect([...picked].sort((a, b) => a - b)).toEqual(picked)
    expect(picked[0]).toBeLessThan(5)
    expect(picked[11]).toBeGreaterThan(33)
  })
  test('nothing asked, nothing given', () => {
    expect(evenly(path, 0)).toEqual([])
  })
})

describe('reorderUpcoming (shuffle switched mid-queue)', () => {
  // 0-5 the playlist's own songs, 6-7 a journey, 8-9 DJ picks
  const list = [{}, {}, {}, {}, {}, {}, { via: 'journey' as const }, { via: 'journey' as const }, { via: 'dj' as const }, { via: 'dj' as const }]
  const order = [0, 1, 6, 7, 2, 3, 4, 5, 8, 9]

  test('shuffles only the playlist songs still to come; played stays played, DJ stays after', () => {
    for (let n = 0; n < 20; n++) {
      const o = reorderUpcoming(list, order, 1, true)
      expect(o.slice(0, 2)).toEqual([0, 1])
      expect(o.slice(2, 4)).toEqual([6, 7])
      expect([...o.slice(4, 8)].sort()).toEqual([2, 3, 4, 5])
      expect(o.slice(8)).toEqual([8, 9])
    }
  })

  test('shuffle off puts the rest of the playlist back in order', () => {
    expect(reorderUpcoming(list, [0, 4, 6, 2, 5, 3, 1, 8, 9, 7], 1, false)).toEqual([0, 4, 6, 7, 1, 2, 3, 5, 8, 9])
  })

  test('nothing played yet', () => {
    const o = reorderUpcoming(list.slice(0, 6), [0, 1, 2, 3, 4, 5], -1, true)
    expect([...o].sort()).toEqual([0, 1, 2, 3, 4, 5])
  })
})
