// Where LlamaAmp keeps everything: a SQLite file in DATA_DIR (llamaamp.sqlite, built into
// Bun, nothing to set up), or Postgres when DATABASE_URL (or DATABASE_URL_FILE, a Docker
// secret) is set, through Bun's own client. One async API for both:
//
//   await db.all<T>(sql, ...params)  /  db.get<T>(…)  /  db.run(…) -> { changes }
//   await db.tx(async (q) => { await q.run(…) })      all or none
//   db.later(sql, ...params)                           a write in the background, in order
//
// Queries are written for SQLite (? and ?1 parameters); for Postgres they're translated:
// parameters, INSERT OR IGNORE, the column named offset (a reserved word there), and the
// schema's types (INTEGER -> BIGINT, autoincrement keys). Postgres folds camelCase names to lowercase and returns 64-bit integers, counts
// and sums as strings, so rows come back with the schema's names and numbers as numbers.
// The first start with Postgres copies an existing llamaamp.sqlite in (then renames it).
import { Database } from 'bun:sqlite'
import { SQL } from 'bun'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { env } from './env'

export type Params = (string | number | null | undefined)[]
export interface Query {
  all<T = Record<string, unknown>>(sql: string, ...params: Params): Promise<T[]>
  get<T = Record<string, unknown>>(sql: string, ...params: Params): Promise<T | null>
  run(sql: string, ...params: Params): Promise<{ changes: number }>
}
export interface Db extends Query {
  kind: 'sqlite' | 'postgres'
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>
  later(sql: string, ...params: Params): void
  /** Waits for background writes (shutdown). */
  flush(): Promise<void>
}

// ---------- the schema (every table, in one place) ----------
const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, accountId INTEGER NOT NULL, username TEXT NOT NULL, thumb TEXT, serverName TEXT NOT NULL,
  serverUrl TEXT NOT NULL, token TEXT NOT NULL, machineId TEXT NOT NULL, sectionId TEXT, createdAt INTEGER NOT NULL,
  lastSeen INTEGER NOT NULL, bookSectionId TEXT, librariesConfirmed INTEGER NOT NULL DEFAULT 0)`,
  'CREATE TABLE IF NOT EXISTS player_state (accountId INTEGER PRIMARY KEY, data TEXT NOT NULL, updatedAt INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, accountId INTEGER NOT NULL, trackId TEXT NOT NULL,
  title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL, artistId TEXT, thumb TEXT,
  duration INTEGER NOT NULL, playedAt INTEGER NOT NULL, requestedBy TEXT)`,
  'CREATE INDEX IF NOT EXISTS history_account ON history (accountId, playedAt)',
  'CREATE TABLE IF NOT EXISTS profiles (accountId INTEGER PRIMARY KEY, avatar TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS guest_passes (key TEXT PRIMARY KEY, data TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS jukebox_sessions (
  id TEXT PRIMARY KEY, hostAccountId INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
  startedAt INTEGER NOT NULL, endedAt INTEGER, playlistId TEXT, hostName TEXT)`,
  `CREATE TABLE IF NOT EXISTS jukebox_plays (
  sessionId TEXT NOT NULL, playedAt INTEGER NOT NULL, trackId TEXT NOT NULL, track TEXT NOT NULL, requestedBy TEXT)`,
  'CREATE INDEX IF NOT EXISTS jukebox_plays_session ON jukebox_plays (sessionId, playedAt)',
  `CREATE TABLE IF NOT EXISTS jukebox_members (
  sessionId TEXT NOT NULL, accountId INTEGER NOT NULL, playlistId TEXT, PRIMARY KEY (sessionId, accountId))`,
  'CREATE TABLE IF NOT EXISTS live_rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS daily_mix (accountId INTEGER NOT NULL, sectionId TEXT NOT NULL, day TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (accountId, sectionId))',
  'CREATE TABLE IF NOT EXISTS abs_meta (plexId TEXT PRIMARY KEY, data TEXT, fetchedAt INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS abs_server (id INTEGER PRIMARY KEY CHECK (id = 1), apiKey TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS abs_links (
  accountId INTEGER PRIMARY KEY, absUserId TEXT NOT NULL, absUsername TEXT NOT NULL, keyId TEXT, apiKey TEXT NOT NULL, linkedAt INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS book_progress (
  accountId INTEGER NOT NULL, bookId TEXT NOT NULL, trackId TEXT NOT NULL, offset INTEGER NOT NULL, position INTEGER NOT NULL,
  duration INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0, speed REAL, updatedAt INTEGER NOT NULL,
  PRIMARY KEY (accountId, bookId))`,
  `CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY, accountId INTEGER NOT NULL, bookId TEXT NOT NULL, trackId TEXT NOT NULL, offset INTEGER NOT NULL,
  position INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', createdAt INTEGER NOT NULL)`,
  'CREATE TABLE IF NOT EXISTS listening (accountId INTEGER NOT NULL, day TEXT NOT NULL, ms INTEGER NOT NULL, PRIMARY KEY (accountId, day))',
  // When each account last opened each book: the front of a stack of versions (versions.ts)
  'CREATE TABLE IF NOT EXISTS book_opens (accountId INTEGER NOT NULL, bookId TEXT NOT NULL, openedAt INTEGER NOT NULL, PRIMARY KEY (accountId, bookId))',
  // Dashboards paired for the now-playing feed (nowplaying.ts): the key's hash only
  'CREATE TABLE IF NOT EXISTS dashboards (id TEXT PRIMARY KEY, name TEXT NOT NULL, keyHash TEXT NOT NULL, webhookUrl TEXT, createdAt INTEGER NOT NULL)',
  // "Just Ask" free-text stations resolved by DJ Llama's brain: the matched tracks, cached per library so a
  // repeat ask is instant and doesn't spend another model call (stations.ts). Rule-based stations aren't cached.
  'CREATE TABLE IF NOT EXISTS station_cache (sectionId TEXT NOT NULL, q TEXT NOT NULL, title TEXT NOT NULL, json TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (sectionId, q))',
]
// Columns added after the first release, for databases made before them (SQLite).
const ADDED: [table: string, column: string, def: string][] = [
  ['sessions', 'bookSectionId', 'TEXT'],
  ['sessions', 'librariesConfirmed', 'INTEGER NOT NULL DEFAULT 0'],
  ['jukebox_sessions', 'hostName', 'TEXT'],
]
/** Tables in the order they're copied (and their rows checked) when moving to Postgres. */
export const TABLES = SCHEMA.map((s) => /^CREATE TABLE IF NOT EXISTS (\w+)/.exec(s)?.[1]).filter((t): t is string => !!t)

// Column names (as written) and which are integers or reals, from the schema.
const NAMES = new Map<string, string>() // lowercase -> as written
const NUMERIC = new Set<string>() // lowercase names of INTEGER/REAL columns
for (const ddl of SCHEMA) {
  const body = /\(([\s\S]*)\)\s*$/.exec(ddl)?.[1]
  if (!body || !/^CREATE TABLE/.test(ddl)) continue
  for (const m of body.matchAll(/(?:^|,)\s*([A-Za-z_]\w*)\s+(TEXT|INTEGER|REAL)\b/g)) {
    NAMES.set(m[1].toLowerCase(), m[1])
    if (m[2] !== 'TEXT') NUMERIC.add(m[1].toLowerCase())
  }
}

// ---------- SQLite ----------
function openSqlite(file: string): Db {
  mkdirSync(env.dataDir, { recursive: true, mode: 0o700 })
  const db = new Database(file, { create: true })
  db.run('PRAGMA journal_mode = WAL')
  db.run('PRAGMA busy_timeout = 5000')
  // The db holds encrypted Plex tokens and listening history: owner-only
  for (const f of [env.dataDir, file, file + '-wal', file + '-shm']) {
    try {
      chmodSync(f, f === env.dataDir ? 0o700 : 0o600)
    } catch {}
  }
  for (const ddl of SCHEMA) db.run(ddl)
  for (const [table, column, def] of ADDED) {
    const has = (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)
    if (!has) db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`)
  }
  const q: Query = {
    all: async <T>(sql: string, ...p: Params) => db.query(sql).all(...(p as never[])) as T[],
    get: async <T>(sql: string, ...p: Params) => (db.query(sql).get(...(p as never[])) as T | null) ?? null,
    run: async (sql: string, ...p: Params) => ({ changes: db.query(sql).run(...(p as never[])).changes }),
  }
  return withQueue({
    ...q,
    kind: 'sqlite',
    // (Statements run synchronously, so nothing else interleaves while fn awaits them.)
    tx: async (fn) => {
      db.run('BEGIN IMMEDIATE')
      try {
        const out = await fn(q)
        db.run('COMMIT')
        return out
      } catch (e) {
        db.run('ROLLBACK')
        throw e
      }
    },
  })
}

// ---------- Postgres ----------
/** A query written for SQLite, as Postgres wants it. */
export function toPostgres(sql: string): string {
  let n = 0
  let out = sql.replace(/\?(\d+)|\?/g, (_, num: string | undefined) => `$${num ?? ++n}`).replace(/\boffset\b/g, '"offset"')
  if (/^\s*INSERT OR IGNORE\b/i.test(out)) out = `${out.replace(/^\s*INSERT OR IGNORE\b/i, 'INSERT')} ON CONFLICT DO NOTHING`
  return out
}
const pgDdl = (ddl: string) =>
  ddl
    .replace(/\boffset\b/g, '"offset"')
    .replace(/\bINTEGER PRIMARY KEY AUTOINCREMENT\b/g, 'BIGSERIAL PRIMARY KEY')
    .replace(/\bINTEGER\b/g, 'BIGINT')
    .replace(/\bREAL\b/g, 'DOUBLE PRECISION')

/** Rows as SQLite would give them: the schema's names, and numbers as numbers. */
function fromPostgres(sql: string, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  // This query's own names (AS x), and which of them are numbers: counts and sums (also as a
  // whole subquery), or an integer column under another name.
  const own = new Map<string, string>()
  const numeric = new Set<string>()
  for (const m of sql.matchAll(/\s+AS\s+([A-Za-z_]\w*)/gi)) {
    const name = m[1]
    own.set(name.toLowerCase(), name)
    // The expression just before AS: a parenthesized one (with the function name in front, if any), or a column
    let end = m.index ?? 0
    let expr = ''
    if (sql[end - 1] === ')') {
      let depth = 0
      let i = end - 1
      for (; i >= 0; i--) {
        if (sql[i] === ')') depth++
        else if (sql[i] === '(' && --depth === 0) break
      }
      const fn = /([\w.]*)\s*$/.exec(sql.slice(0, i))?.[1] ?? ''
      expr = `${fn}${sql.slice(i, end)}`.toLowerCase()
    } else expr = (/([\w.]+)$/.exec(sql.slice(0, end))?.[1] ?? '').toLowerCase()
    const col = expr.replace(/^.*\(/, '').replace(/\).*$/, '').replace(/^\w+\./, '').trim()
    // (coalesce counts too: only values that look like numbers are ever converted, below)
    if (/^\(?\s*(select\s+)?(count|sum|total|avg|coalesce)\s*\(/.test(expr) || NUMERIC.has(col)) numeric.add(name.toLowerCase())
  }
  return rows.map((r) => {
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) {
      const name = own.get(k) ?? NAMES.get(k) ?? k
      // (By name, and only when it looks like a number: "id" is a number in one table and text in others.)
      o[name] = typeof v === 'string' && (numeric.has(k) || (!own.has(k) && NUMERIC.has(k))) && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v
    }
    return o
  })
}

async function openPostgres(url: string): Promise<Db> {
  const sql = new SQL(url, { max: 5, idleTimeout: 30 })
  for (let attempt = 1; ; attempt++) {
    try {
      await sql.unsafe('SELECT 1')
      break
    } catch (e) {
      if (attempt >= 15) throw e
      console.warn(`[db] waiting for Postgres (${(e as Error).message})`)
      await Bun.sleep(2000)
    }
  }
  for (const ddl of SCHEMA) await sql.unsafe(pgDdl(ddl))
  for (const [table, column, def] of ADDED) await sql.unsafe(pgDdl(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${def}`))
  type Runner = { unsafe: (q: string, p?: unknown[]) => Promise<unknown> }
  const over = (c: Runner): Query => ({
    all: async <T>(q: string, ...p: Params) => fromPostgres(q, (await c.unsafe(toPostgres(q), p.map((v) => v ?? null))) as Record<string, unknown>[]) as T[],
    get: async <T>(q: string, ...p: Params) => (fromPostgres(q, (await c.unsafe(toPostgres(q), p.map((v) => v ?? null))) as Record<string, unknown>[])[0] as T) ?? null,
    run: async (q: string, ...p: Params) => ({ changes: Number(((await c.unsafe(toPostgres(q), p.map((v) => v ?? null))) as { count?: number }).count ?? 0) }),
  })
  return withQueue({
    ...over(sql as unknown as Runner),
    kind: 'postgres',
    tx: (fn) => sql.begin((tx) => fn(over(tx as unknown as Runner))) as never,
  })
}

// Background writes, one after another, so a later change never lands before an earlier one.
function withQueue(d: Omit<Db, 'later' | 'flush'>): Db {
  let chain: Promise<unknown> = Promise.resolve()
  return {
    ...d,
    later(sql, ...params) {
      chain = chain.then(() => d.run(sql, ...params)).catch((e) => console.error(`[db] write failed: ${(e as Error).message}`))
    },
    flush: () => chain.then(() => {}),
  }
}

// ---------- which one ----------
function databaseUrl(): string | null {
  if (process.env.DATABASE_URL_FILE) return readFileSync(process.env.DATABASE_URL_FILE, 'utf8').trim()
  return process.env.DATABASE_URL || null
}

/** Rows copied from an older SQLite file into an empty Postgres database (first start). */
async function importSqlite(to: Db, file: string) {
  const from = new Database(file, { readonly: true })
  let rows = 0
  await to.tx(async (q) => {
    for (const table of TABLES) {
      const exists = from.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      if (!exists) continue
      const cols = (from.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
      for (const r of from.query(`SELECT * FROM ${table}`).all() as Record<string, string | number | null>[]) {
        await q.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => r[c]))
        rows++
      }
    }
  })
  from.close()
  // history's id keeps counting from where the copied rows left off
  await to.run("SELECT setval(pg_get_serial_sequence('history', 'id'), GREATEST((SELECT MAX(id) FROM history), 1))")
  return rows
}

let opened: Db | null = null
/** Opens the database (at start, before anything is read). */
export async function initDb(): Promise<Db> {
  if (opened) return opened
  const file = join(env.dataDir, 'llamaamp.sqlite')
  const url = databaseUrl()
  if (!url) {
    opened = openSqlite(file)
    return opened
  }
  const pg = await openPostgres(url)
  const empty = !(await pg.get('SELECT 1 AS one FROM sessions LIMIT 1')) && !(await pg.get('SELECT 1 AS one FROM history LIMIT 1'))
  if (empty && existsSync(file)) {
    const n = await importSqlite(pg, file)
    for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) renameSync(f, `${f}.imported`)
    console.log(`[db] moved ${n} rows from llamaamp.sqlite into Postgres`)
  }
  opened = pg
  return opened
}

/** The open database (after initDb). */
export const db: Db = new Proxy({} as Db, {
  get(_, prop) {
    if (!opened) throw new Error('The database is not open yet (initDb first)')
    return (opened as unknown as Record<string | symbol, unknown>)[prop]
  },
})
