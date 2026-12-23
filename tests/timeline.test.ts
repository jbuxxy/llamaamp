// Plex timeline reports from player heartbeats (src/server/plex-timeline.ts), so songs
// played in LlamaAmp land in Plex's play history.
import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "llamaamp-tl-"))
delete process.env.DATABASE_URL
delete process.env.DATABASE_URL_FILE
const { initDb } = await import("../src/server/db")
await initDb()
const np = await import("../src/server/nowplaying")
const tl = await import("../src/server/plex-timeline")

const sent: Array<{ url: URL; headers: Record<string, string> }> = []
tl.setTimelineSender(async (url, headers) => {
  sent.push({ url: new URL(url), headers })
})
afterAll(() => tl.setTimelineSender(null))

const session = { accountId: 7, username: "riley", serverUrl: "http://plex.local:32400", token: "tok", sectionId: "1" }
const hb = (over: Record<string, unknown> = {}) => ({
  player: "tab-abc123", state: "playing", mode: "music", id: "101", title: "Blue Train", subtitle: "John Coltrane",
  position: 60_000, duration: 400_000, client: "LlamaAmp web", ...over,
}) as never
const states = () => sent.map((s) => `${s.url.searchParams.get("ratingKey")}:${s.url.searchParams.get("state")}`)

beforeEach(() => {
  np.clearNowPlaying()
  sent.length = 0
})

test("each heartbeat is a Plex timeline report for that player", () => {
  np.recordHeartbeat(session, hb(), { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })
  np.recordHeartbeat(session, hb({ position: 75_000 }), { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })
  np.recordHeartbeat(session, hb({ state: "paused", position: 80_000 }), { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })
  expect(states()).toEqual(["101:playing", "101:playing", "101:paused"])
  const last = sent[2]!
  expect(last.url.pathname).toBe("/:/timeline")
  expect(last.url.searchParams.get("time")).toBe("80000")
  expect(last.url.searchParams.get("duration")).toBe("400000")
  expect(last.url.searchParams.get("key")).toBe("/library/metadata/101")
  expect(last.headers["X-Plex-Token"]).toBe("tok")
  expect(last.headers["X-Plex-Client-Identifier"]).toMatch(/^llamaamp-[0-9a-f]{16}$/)
  expect(last.headers["X-Plex-Device-Name"]).toBe("LlamaAmp web · iPhone")
})

test("a new track stops the last one where it got to, so a finished song counts", () => {
  np.recordHeartbeat(session, hb({ position: 380_000 }))
  np.recordHeartbeat(session, hb({ id: "102", title: "Moment's Notice", position: 0 }))
  expect(states()).toEqual(["101:playing", "101:stopped", "102:playing"])
  // Kept playing since its last heartbeat: never reported short of where it was.
  expect(Number(sent[1]!.url.searchParams.get("time"))).toBeGreaterThanOrEqual(380_000)
})

test("stopping, or going away mid-song, ends the play in Plex", () => {
  np.recordHeartbeat(session, hb())
  np.recordHeartbeat(session, hb({ state: "stopped" }))
  expect(states()).toEqual(["101:playing", "101:stopped"])

  sent.length = 0
  np.recordHeartbeat(session, hb({ position: 390_000 }))
  np.feed(Date.now() + np.PLAYING_STALE_MS + 1000)
  expect(states()).toEqual(["101:playing", "101:stopped"])
  expect(sent[1]!.url.searchParams.get("time")).toBe("400000") // capped at the end
})

test("audiobooks report the file playing and the position within it", () => {
  const book = (part: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    hb({ mode: "book", id: "500", title: "The Long Field", position: 5_000_000, duration: 36_000_000, part, ...over })
  np.recordHeartbeat(session, book({ id: "501", position: 1_200_000, duration: 3_600_000 }))
  np.recordHeartbeat(session, book({ id: "501", position: 1_215_000, duration: 3_600_000 }, { state: "paused" }))
  // The next file ends the last one where it got to.
  np.recordHeartbeat(session, book({ id: "502", position: 0, duration: 3_000_000 }))
  expect(states()).toEqual(["501:playing", "501:paused", "501:stopped", "502:playing"])
  expect(sent[1]!.url.searchParams.get("time")).toBe("1215000")
  expect(sent[1]!.url.searchParams.get("duration")).toBe("3600000")
  expect(sent[2]!.url.searchParams.get("time")).toBe("1215000") // paused: didn't move on
  np.recordHeartbeat(session, book({ id: "502", position: 10_000, duration: 3_000_000 }, { state: "stopped" }))
  expect(states().at(-1)).toBe("502:stopped")
})

test("books without a Plex file, and anything that isn't a Plex track, are not reported", () => {
  np.recordHeartbeat(session, hb({ mode: "book", id: "500", title: "The Long Field" }))
  np.recordHeartbeat(session, hb({ player: "abs-only01", mode: "book", id: "li_abc", title: "X", part: { id: "li_abc-1", position: 0, duration: 1 } }))
  np.recordHeartbeat(session, hb({ player: "car-xyz789", id: "../../x" }))
  expect(sent).toHaveLength(0)
})

test("Plex sees one device across app launches, not a new one each time", () => {
  np.recordHeartbeat(session, hb({ player: "launch-one1", device: "phone-dev01" }))
  np.recordHeartbeat(session, hb({ player: "launch-one1", device: "phone-dev01", state: "stopped" }))
  np.clearNowPlaying()
  np.recordHeartbeat(session, hb({ player: "launch-two2", device: "phone-dev01" }))
  const ids = new Set(sent.map((s) => s.headers["X-Plex-Client-Identifier"]))
  expect(ids.size).toBe(1)
  np.recordHeartbeat(session, hb({ player: "other-tab3", device: "laptop-dev2" }))
  expect(new Set(sent.map((s) => s.headers["X-Plex-Client-Identifier"])).size).toBe(2)
})
