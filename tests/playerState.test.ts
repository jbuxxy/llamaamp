import { describe, expect, test } from 'bun:test'
import { withStoredQueue } from '../src/shared/playerState'
import type { PlayerSnapshot, Track } from '../src/shared/types'

const playlist = [{ id: '1' }, { id: '2' }] as Track[]
const stored: PlayerSnapshot = { mode: 'music', trackId: '1', offset: 5, current: playlist[0] as never, playlist, order: [1, 0] }
const position: PlayerSnapshot = { mode: 'music', trackId: '1', offset: 90_000, orderPos: 1 }

describe('saving the player position', () => {
  test('a position save keeps the stored queue and takes the new position', () => {
    const merged = withStoredQueue(position, stored)
    expect(merged?.offset).toBe(90_000)
    expect(merged?.orderPos).toBe(1)
    expect(merged?.playlist).toBe(playlist)
    expect(merged?.order).toEqual([1, 0])
    expect(merged?.current).toBe(stored.current)
  })
  test('a different song on the server asks for the whole queue', () => {
    expect(withStoredQueue({ ...position, trackId: '2' }, stored)).toBeNull()
  })
  test('nothing stored asks for the whole queue', () => {
    expect(withStoredQueue(position, null)).toBeNull()
  })
  test('a book saved last asks for the whole queue', () => {
    expect(withStoredQueue(position, { mode: 'book', trackId: '1', offset: 0 })).toBeNull()
  })
  test('a full save replaces what is stored', () => {
    const full: PlayerSnapshot = { ...position, trackId: '9', playlist: [{ id: '9' }] as Track[], order: [0] }
    expect(withStoredQueue(full, stored)).toBe(full)
  })
  test('an empty queue still counts as a full save', () => {
    const empty: PlayerSnapshot = { ...position, playlist: [], order: [] }
    expect(withStoredQueue(empty, stored)).toBe(empty)
  })
})
