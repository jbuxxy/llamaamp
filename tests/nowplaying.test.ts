// The now-playing feed for dashboards and its pairing (src/server/nowplaying.ts).
import { beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "llamaamp-np-"))
delete process.env.DATABASE_URL
delete process.env.DATABASE_URL_FILE
const { initDb } = await import("../src/server/db")
await initDb()
const np = await import("../src/server/nowplaying")
await np.initNowPlaying()
const { Hono } = await import("hono")

const session = { accountId: 7, username: "riley", serverUrl: "http://plex.invalid:32400", token: "t", sectionId: "1" }
const hb = (over: Record<string, unknown> = {}) => ({
  player: "tab-abc123", state: "playing", mode: "music", id: "101", title: "Blue Train", subtitle: "John Coltrane",
  position: 60_000, duration: 400_000, thumb: "/library/metadata/101/thumb/5", client: "LlamaAmp web", ...over,
}) as never

beforeEach(() => np.clearNowPlaying())

test("heartbeats become feed sessions; only real changes count", () => {
  expect(np.recordHeartbeat(session, hb(), { ip: "203.0.113.9", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })).toBe(true)
  expect(np.recordHeartbeat(session, hb({ position: 75_000 }))).toBe(false) // position only
  expect(np.recordHeartbeat(session, hb({ state: "paused" }))).toBe(true)
  const s = np.feed().sessions
  expect(s).toHaveLength(1)
  expect(s[0]).toMatchObject({ user: "riley", title: "Blue Train", subtitle: "John Coltrane", type: "music", state: "paused", position: 60_000, duration: 400_000 })
  expect(s[0].artUrl).toMatch(/^\/api\/now-playing\/art\/[0-9a-f]{16}$/)
  expect(JSON.stringify(s)).not.toContain("plex.invalid")
  np.recordHeartbeat(session, hb({ player: "car-xyz789", mode: "book", id: "b1", title: "The Long Field", thumb: "../etc" }))
  const book = np.feed().sessions.find((x) => x.title === "The Long Field")!
  expect(book.type).toBe("audiobook")
  expect(book.artUrl).toBeUndefined()
  expect(np.recordHeartbeat(session, hb({ state: "stopped" }))).toBe(true)
  expect(np.feed().sessions).toHaveLength(1)
})

test("stale players drop out; bad heartbeats are ignored", () => {
  np.recordHeartbeat(session, hb())
  expect(np.feed(Date.now() + np.PLAYING_STALE_MS + 1000).sessions).toHaveLength(0)
  expect(np.recordHeartbeat(session, hb({ player: "x" }))).toBe(false)
  expect(np.recordHeartbeat(session, hb({ title: "" }))).toBe(false)
  expect(np.recordHeartbeat(session, hb({ mode: "video" }))).toBe(false)
})

test("pairing: a one-time code buys a key; the feed needs it", async () => {
  const app = new Hono()
  np.nowPlayingPublicRoutes(app)
  np.recordHeartbeat(session, hb())
  expect(await (await app.request("/.well-known/now-playing")).json()).toEqual({ version: 1, feed: "/api/now-playing", auth: "bearer", webhook: true, pair: "/api/now-playing/pair", history: "/api/now-playing/history" })
  expect((await app.request("/api/now-playing")).status).toBe(404)

  const post = (body: unknown) => app.request("/api/now-playing/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  expect((await post({ code: "AAAA-AAAA" })).status).toBe(403) // no code issued yet
  const { code } = np.newPairingCode()
  expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  const ok = await post({ code: code.toLowerCase(), name: "BuxFlix", webhookUrl: "https://dash.example/api/activity-hook/x/y" })
  expect(ok.status).toBe(200)
  const { key, feed } = await ok.json()
  expect(feed).toBe("/api/now-playing")
  expect((await post({ code })).status).toBe(403) // used once
  const r = await app.request("/api/now-playing", { headers: { authorization: `Bearer ${key}` } })
  expect(r.status).toBe(200)
  expect((await r.json()).sessions[0].title).toBe("Blue Train")
  expect((await app.request("/api/now-playing", { headers: { authorization: "Bearer " + "x".repeat(43) } })).status).toBe(404)

  // History: songs and per-day audiobook listening, with the same key.
  const { db } = await import("../src/server/db")
  const now = Date.now()
  await db.run("INSERT INTO history (accountId, trackId, title, artist, album, duration, playedAt) VALUES (?,?,?,?,?,?,?)", 7, "101", "Blue Train", "John Coltrane", "Blue Train", 643000, now - 3600_000)
  await db.run("INSERT INTO listening (accountId, day, ms) VALUES (?,?,?)", 7, new Date(now).toISOString().slice(0, 10), 1800_000)
  expect((await app.request("/api/now-playing/history")).status).toBe(404)
  const h = await (await app.request(`/api/now-playing/history?from=${now - 86400_000 * 2}&to=${now}`, { headers: { authorization: `Bearer ${key}` } })).json()
  expect(h.plays.find((p: { type: string }) => p.type === "music")).toMatchObject({ title: "Blue Train", subtitle: "John Coltrane", duration: 643000 })
  expect(h.plays.some((p: { allDay?: boolean }) => p.allDay)).toBe(true)

  // Wrong guesses burn the code.
  const second = np.newPairingCode()
  for (let i = 0; i < 5; i++) await post({ code: "ZZZZ-ZZZZ" })
  expect((await post({ code: second.code })).status).toBe(403)
  expect(np.deviceName("Mozilla/5.0 (X11; Linux) Tesla/2024")).toBe("Tesla")
})
