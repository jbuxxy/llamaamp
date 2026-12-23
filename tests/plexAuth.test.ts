// Which plex.tv resources count as a Plex server (src/server/plex-auth.ts).
import { expect, test } from "bun:test"
import { authAppUrl, checkPins, isPlexServer } from "../src/server/plex-auth"

test("a Plex server counts even when plex.tv leaves \"server\" out of what it provides", () => {
  expect(isPlexServer({ product: "Plex Media Server", provides: "sync" })).toBe(true)
  expect(isPlexServer({ product: "Plex Media Server", provides: "server" })).toBe(true)
  expect(isPlexServer({ provides: "server,client" })).toBe(true)
  expect(isPlexServer({ product: "Plexamp", provides: "client,player,pubsub-player" })).toBe(false)
  expect(isPlexServer({ product: "Plex for Roku", provides: "player,pubsub-player" })).toBe(false)
})

test("any of the open sign-ins finishes it, and one that ran out doesn't spoil the rest", async () => {
  const check = async (id: number) => {
    if (id === 1) throw new Error("ran out")
    return id === 3 ? "token" : null
  }
  expect(await checkPins([1, 2, 3], check)).toBe("token")
  expect(await checkPins([1, 2], check)).toBe(null)
  await expect(checkPins([1], check)).rejects.toThrow()
})

test("a scanned sign-in stays on the phone", () => {
  expect(authAppUrl("abc")).not.toContain("forwardUrl")
  expect(authAppUrl("abc", "https://x/?plexAuthWindow=1")).toContain("forwardUrl")
})
