import { describe, expect, test } from 'bun:test'
import { normalize } from '../src/shared/fuzzy'
import { CATALOG, eraFromText, inSeason, matchDef, parseSongs, tagId, titleCase } from '../src/server/stations'

describe('titleCase', () => {
  test('capitalises words, keeps small words lowercase (not first)', () => {
    expect(titleCase('songs of love and war')).toBe('Songs of Love and War')
    expect(titleCase('the best of jazz')).toBe('The Best of Jazz')
  })
  test('always capitalises the first word', () => {
    expect(titleCase('a christmas mix')).toBe('A Christmas Mix')
  })
})

describe('tagId', () => {
  const map = new Map([
    ['hip-hop/rap', '12'],
    ['jazz', '5'],
    ['smooth jazz', '9'],
  ])
  test('exact match wins', () => {
    expect(tagId(map, ['jazz'])).toBe('5')
  })
  test('falls back to a whole-word match inside a longer tag', () => {
    expect(tagId(map, ['rap'])).toBe('12')
  })
  test('no match returns null', () => {
    expect(tagId(map, ['polka'])).toBeNull()
  })
})

describe('eraFromText', () => {
  const era = (s: string) => eraFromText(s, normalize(s))
  test('two-digit decade → 1900s', () => {
    expect(era('play 80s rock')?.filter).toEqual({ decade: '1980' })
    expect(era('90s hits')?.filter).toEqual({ decade: '1990' })
  })
  test('2000s / 2010s resolve to this century', () => {
    expect(era('2000s music')?.filter).toEqual({ decade: '2000' })
    expect(era('2010s pop')?.filter).toEqual({ decade: '2010' })
  })
  test('spelled-out decades', () => {
    expect(era('the eighties')?.filter).toEqual({ decade: '1980' })
  })
  test('classics → a pre-2000 year range', () => {
    expect(era('classics')?.filter).toEqual({ 'year<<': '1999', 'year>>': '1940' })
  })
  test('fresh → a recent-years range', () => {
    const f = era('something fresh')?.filter
    expect(f && Number(f['year>>'])).toBeGreaterThan(2015)
  })
  test('a plain genre is not an era', () => {
    expect(era('jazz')).toBeNull()
  })
})

describe('matchDef (free-text → station)', () => {
  const find = (s: string) => matchDef(normalize(s))?.id
  test('christmas words route to the Christmas station', () => {
    expect(find('play christmas music')).toBe('christmas')
    expect(find('some xmas carols')).toBe('christmas')
  })
  test('genres route to their station', () => {
    expect(find('jazz')).toBe('jazz')
    expect(find('play some rap')).toBe('rap')
    expect(find('hip hop please')).toBe('rap')
    expect(find('country music')).toBe('country')
  })
  test('moods route to their station', () => {
    expect(find('something chill')).toBe('chill')
    expect(find('party time')).toBe('party')
    expect(find('love songs')).toBe('love')
  })
  test('an unknown phrase matches no station (goes to the brain/search)', () => {
    expect(find('music for doing taxes at 3am')).toBeUndefined()
  })
})

describe('parseSongs (DJ brain output)', () => {
  test('parses a clean JSON object', () => {
    const r = parseSongs('{"title":"Cozy Night","songs":[{"artist":"Bill Evans","title":"Peace Piece"}]}')
    expect(r?.title).toBe('Cozy Night')
    expect(r?.songs).toHaveLength(1)
  })
  test('tolerates code fences and surrounding prose', () => {
    const r = parseSongs('Here you go:\n```json\n{"songs":[{"artist":"A","title":"B"}]}\n```')
    expect(r?.songs[0]).toEqual({ artist: 'A', title: 'B' })
  })
  test('drops malformed entries, returns null when none survive', () => {
    expect(parseSongs('{"songs":[{"artist":"A"}]}')).toBeNull()
    expect(parseSongs('not json at all')).toBeNull()
  })
})

describe('catalog', () => {
  test('ids are unique and every station has a builder', () => {
    const ids = CATALOG.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const d of CATALOG) expect(typeof d.build).toBe('function')
  })
  test('Christmas is in season in December, not in July', () => {
    const xmas = CATALOG.find((d) => d.id === 'christmas')!
    expect(inSeason(xmas, new Date('2026-12-15'))).toBe(true)
    expect(inSeason(xmas, new Date('2026-07-15'))).toBe(false)
  })
  test('era stations are always available; genre stations need a tag or the brain', () => {
    const empty = { artistGenres: new Map(), artistStyles: new Map(), albumGenres: new Map(), albumMoods: new Map(), trackMoods: new Map() }
    expect(CATALOG.find((d) => d.id === 'classics')!.available(empty, false)).toBe(true)
    expect(CATALOG.find((d) => d.id === 'jazz')!.available(empty, false)).toBe(false)
    expect(CATALOG.find((d) => d.id === 'jazz')!.available(empty, true)).toBe(true)
    const withJazz = { ...empty, artistGenres: new Map([['jazz', '5']]) }
    expect(CATALOG.find((d) => d.id === 'jazz')!.available(withJazz, false)).toBe(true)
  })
})

test("the Christmas station leaves out albums for other holidays filed under Holiday", async () => {
  const { christmasAlbum } = await import("../src/server/stations")
  expect(christmasAlbum({ title: "Halloween Howls: Fun & Scary Music" })).toBe(false)
  expect(christmasAlbum({ title: "Mickey\x27s Spooky Songs" })).toBe(false)
  expect(christmasAlbum({ title: "A Charlie Brown Thanksgiving" })).toBe(false)
  expect(christmasAlbum({ title: "Under the Mistletoe" })).toBe(true)
  expect(christmasAlbum({ title: "These Are Special Times" })).toBe(true)
  expect(christmasAlbum({ title: "A Christmas Album" })).toBe(true)
})
