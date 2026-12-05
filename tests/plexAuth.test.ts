// Which plex.tv resources count as a Plex server (src/server/plex-auth.ts).
import { expect, test } from "bun:test"
import { isPlexServer } from "../src/server/plex-auth"

test("a Plex server counts even when plex.tv leaves \"server\" out of what it provides", () => {
  expect(isPlexServer({ product: "Plex Media Server", provides: "sync" })).toBe(true)
  expect(isPlexServer({ product: "Plex Media Server", provides: "server" })).toBe(true)
  expect(isPlexServer({ provides: "server,client" })).toBe(true)
  expect(isPlexServer({ product: "Plexamp", provides: "client,player,pubsub-player" })).toBe(false)
  expect(isPlexServer({ product: "Plex for Roku", provides: "player,pubsub-player" })).toBe(false)
})
