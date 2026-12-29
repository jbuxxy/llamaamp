import { describe, expect, test } from 'bun:test'
import { canReload, isStale, QUIET_MS, type PageUse } from '../src/web/lib/freshness'

const idle: PageUse = { playing: false, buffering: false, inRoom: false, playNext: 0, downloading: false, typing: false, quietMs: QUIET_MS }

describe('reloading for a new version', () => {
  test('only when nothing would be interrupted or lost', () => {
    expect(canReload(idle)).toBe(true)
    for (const busy of [{ playing: true }, { buffering: true }, { inRoom: true }, { playNext: 1 }, { downloading: true }, { typing: true }, { quietMs: QUIET_MS - 1 }])
      expect(canReload({ ...idle, ...busy })).toBe(false)
  })
  test('once per version, and never without knowing both', () => {
    expect(isStale('a', 'b', null)).toBe(true)
    expect(isStale('a', 'c', 'b')).toBe(true)
    expect(isStale('a', 'a', null)).toBe(false)
    expect(isStale('a', 'b', 'b')).toBe(false)
    expect(isStale('', 'b', null)).toBe(false)
    expect(isStale('a', undefined, null)).toBe(false)
  })
})
