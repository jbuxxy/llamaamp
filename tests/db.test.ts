// The database layer, on SQLite (the default) or, with TEST_DATABASE_URL set to an empty,
// throwaway database, on Postgres (and the first-start copy of an old SQLite file into it).
// db.ts opens one database per process: `bun test tests/db.test.ts`, then again with the variable.
import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'llamaamp-db-'))
process.env.DATA_DIR = dir
delete process.env.DATABASE_URL_FILE
const PG = process.env.TEST_DATABASE_URL
if (PG) process.env.DATABASE_URL = PG
else delete process.env.DATABASE_URL

// With Postgres: an older SQLite file is there first, to be copied in on the first start.
if (PG) {
  const old = new Database(join(dir, 'llamaamp.sqlite'), { create: true })
  old.run('CREATE TABLE sessions (id TEXT PRIMARY KEY, accountId INTEGER NOT NULL, username TEXT NOT NULL, thumb TEXT, serverName TEXT NOT NULL, serverUrl TEXT NOT NULL, token TEXT NOT NULL, machineId TEXT NOT NULL, sectionId TEXT, createdAt INTEGER NOT NULL, lastSeen INTEGER NOT NULL, bookSectionId TEXT, librariesConfirmed INTEGER NOT NULL DEFAULT 0)')
  old.run(`INSERT INTO sessions VALUES ('${'a'.repeat(64)}', 1816509, 'old', NULL, 'Srv', 'http://x', 'v1:tok', 'm', '10', 1, ${Date.now()}, '8', 1)`)
  old.run('CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, accountId INTEGER NOT NULL, trackId TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL, artistId TEXT, thumb TEXT, duration INTEGER NOT NULL, playedAt INTEGER NOT NULL, requestedBy TEXT)')
  old.run("INSERT INTO history (accountId, trackId, title, artist, album, duration, playedAt) VALUES (1816509, '5', 'Song', 'Band', 'LP', 200000, 1794237585000)")
  old.close()
}

const { initDb, db, toPostgres } = await import('../src/server/db')
let store: Awaited<ReturnType<typeof initDb>>
beforeAll(async () => {
  store = await initDb()
})
afterAll(async () => {
  await db.flush()
})

test('the driver', () => {
  expect(store.kind).toBe(PG ? 'postgres' : 'sqlite')
})

test('queries written for SQLite read the same on both', async () => {
  const big = 1794237585123 // a millisecond timestamp: past 32 bits
  await db.run('INSERT INTO player_state (accountId, data, updatedAt) VALUES (?, ?, ?)', 42, '{"a":1}', big)
  await db.run(
    'INSERT INTO player_state (accountId, data, updatedAt) VALUES (?, ?, ?) ON CONFLICT (accountId) DO UPDATE SET data = excluded.data, updatedAt = excluded.updatedAt',
    42,
    '{"a":2}',
    big + 1,
  )
  const row = await db.get<{ data: string; updatedAt: number }>('SELECT data, updatedAt FROM player_state WHERE accountId = ?', 42)
  expect(row).toEqual({ data: '{"a":2}', updatedAt: big + 1 })
  // Counts and sums are numbers; camelCase names come back as written (Postgres folds them)
  for (const [i, t] of ['a', 'b', 'a'].entries()) {
    await db.run('INSERT INTO history (accountId, trackId, title, artist, album, artistId, thumb, duration, playedAt, requestedBy) VALUES (?,?,?,?,?,?,?,?,?,?)', 42, t, `T${t}`, 'Band', 'LP', null, null, 1000, big + i, null)
  }
  const stats = await db.get<{ ms: number; n: number }>('SELECT COALESCE(SUM(duration),0) AS ms, COUNT(*) AS n FROM history WHERE accountId = ?', 42)
  expect(stats).toEqual({ ms: 3000, n: 3 })
  const top = await db.all<{ trackId: string; plays: number }>('SELECT trackId, COUNT(*) AS plays FROM history WHERE accountId = ? GROUP BY trackId ORDER BY plays DESC, trackId', 42)
  expect(top).toEqual([{ trackId: 'a', plays: 2 }, { trackId: 'b', plays: 1 }])
  // A count as a whole subquery, under its own name
  const sub = await db.get<{ trackId: string; plays: number }>(
    'SELECT h.trackId, (SELECT COUNT(*) FROM history x WHERE x.trackId = h.trackId) AS plays FROM history h WHERE h.accountId = ? AND h.trackId = ? LIMIT 1',
    42,
    'a',
  )
  expect(sub).toEqual({ trackId: 'a', plays: 2 })
  const recent = await db.get<{ id: string; playedAt: number }>('SELECT trackId AS id, playedAt FROM history WHERE accountId = ? ORDER BY playedAt DESC LIMIT 1', 42)
  expect(recent).toEqual({ id: 'a', playedAt: big + 2 })
})

test('numbered parameters, INSERT OR IGNORE, the offset column, and transactions', async () => {
  await db.run('INSERT INTO jukebox_sessions (id, hostAccountId, hostName, code, name, startedAt) VALUES (?, ?, ?, ?, ?, ?)', 'r1', 42, 'Host', 'ABCD', 'Room', 1)
  await db.run('INSERT OR IGNORE INTO jukebox_members (sessionId, accountId) VALUES (?, ?)', 'r1', 7)
  await db.run('INSERT OR IGNORE INTO jukebox_members (sessionId, accountId) VALUES (?, ?)', 'r1', 7)
  const mine = await db.get<{ id: string; playlistId: string | null; hostedBy: string | null }>(
    `SELECT s.id, CASE WHEN s.hostAccountId = ?1 THEN s.playlistId ELSE m.playlistId END AS playlistId,
       CASE WHEN s.hostAccountId = ?1 THEN NULL ELSE COALESCE(s.hostName, 'the host') END AS hostedBy
     FROM jukebox_sessions s LEFT JOIN jukebox_members m ON m.sessionId = s.id AND m.accountId = ?1
     WHERE (s.hostAccountId = ?1 OR m.accountId IS NOT NULL) AND s.id = ?2`,
    7,
    'r1',
  )
  expect(mine).toEqual({ id: 'r1', playlistId: null, hostedBy: 'Host' })
  await db.run('INSERT INTO bookmarks (id, accountId, bookId, trackId, offset, position, note, createdAt) VALUES (?,?,?,?,?,?,?,?)', 'b1', 42, 'k', 't', 1500, 9000, '', 1)
  expect(await db.get('SELECT offset, position FROM bookmarks WHERE id = ?', 'b1')).toEqual({ offset: 1500, position: 9000 })
  await db.run('INSERT INTO listening (accountId, day, ms) VALUES (?, ?, ?) ON CONFLICT(accountId, day) DO UPDATE SET ms = listening.ms + excluded.ms', 42, '2026-11-09', 1000)
  await db.run('INSERT INTO listening (accountId, day, ms) VALUES (?, ?, ?) ON CONFLICT(accountId, day) DO UPDATE SET ms = listening.ms + excluded.ms', 42, '2026-11-09', 500)
  expect(await db.get('SELECT ms FROM listening WHERE accountId = ?', 42)).toEqual({ ms: 1500 })
  // All or none
  await expect(
    db.tx(async (q) => {
      await q.run('DELETE FROM jukebox_members WHERE sessionId = ?', 'r1')
      throw new Error('stop')
    }),
  ).rejects.toThrow('stop')
  expect((await db.all('SELECT * FROM jukebox_members WHERE sessionId = ?', 'r1')).length).toBe(1)
  // Background writes land in order
  db.later('UPDATE jukebox_sessions SET name = ? WHERE id = ?', 'first', 'r1')
  db.later('UPDATE jukebox_sessions SET name = ? WHERE id = ?', 'second', 'r1')
  await db.flush()
  expect(await db.get('SELECT name FROM jukebox_sessions WHERE id = ?', 'r1')).toEqual({ name: 'second' })
})

test.if(!!PG)('an older SQLite file was copied in once, and history ids keep counting', async () => {
  expect(existsSync(join(dir, 'llamaamp.sqlite.imported'))).toBe(true)
  expect(await db.get('SELECT username, lastSeen > 0 AS ok FROM sessions WHERE accountId = ?', 1816509)).toMatchObject({ username: 'old' })
  const song = await db.get<{ id: number; playedAt: number }>("SELECT id, playedAt FROM history WHERE trackId = '5'")
  expect(song?.playedAt).toBe(1794237585000)
  const next = await db.get<{ id: number }>('SELECT MAX(id) AS id FROM history')
  expect((next?.id ?? 0) > (song?.id ?? 0)).toBe(true)
})

test('Postgres translation', () => {
  expect(toPostgres('SELECT * FROM t WHERE a = ? AND b = ?')).toBe('SELECT * FROM t WHERE a = $1 AND b = $2')
  expect(toPostgres('SELECT 1 WHERE x = ?1 OR y = ?1 LIMIT ?2')).toBe('SELECT 1 WHERE x = $1 OR y = $1 LIMIT $2')
  expect(toPostgres('INSERT OR IGNORE INTO m (a) VALUES (?)')).toBe('INSERT INTO m (a) VALUES ($1) ON CONFLICT DO NOTHING')
  expect(toPostgres('SELECT offset FROM bookmarks')).toBe('SELECT "offset" FROM bookmarks')
})
