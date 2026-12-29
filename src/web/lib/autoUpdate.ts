// A page left open (the car's browser keeps it for days) reloads itself once a new version is live, but only
// when nothing would be interrupted. Where you were comes back by itself (store/persist, restorePlayer).
import { useDownloads } from '../offline/downloads'
import { usePlayer } from '../store/player'
import { useRoom } from '../store/room'
import { canReload, isStale } from './freshness'

const CHECK_MS = 5 * 60_000
const TRIED = 'llamaamp-reloaded-for'
const mine = document.querySelector<HTMLMetaElement>('meta[name="llamaamp-build"]')?.content ?? ''

let lastUse = Date.now()
let live: string | undefined

const tried = () => {
  try {
    return sessionStorage.getItem(TRIED)
  } catch {
    return null
  }
}

function reloadIfQuiet() {
  if (!isStale(mine, live, tried())) return
  const p = usePlayer.getState()
  const r = useRoom.getState()
  const el = document.activeElement
  const quiet = canReload({
    playing: p.playing,
    buffering: p.buffering,
    inRoom: !!r.room || !!p.follow,
    playNext: p.localRequests.length,
    downloading: Object.values(useDownloads.getState().items).some((d) => d.status === 'downloading' || d.status === 'queued'),
    typing: el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement,
    quietMs: Date.now() - lastUse,
  })
  if (!quiet) return
  try {
    sessionStorage.setItem(TRIED, live as string)
  } catch {
    return // it couldn't be remembered, so a page that stays old would reload over and over
  }
  location.reload()
}

async function check() {
  try {
    const res = await fetch('/api/version', { cache: 'no-store' })
    if (res.ok) live = ((await res.json()) as { build?: string }).build
  } catch {
    return // offline, or the server is restarting
  }
  reloadIfQuiet()
}

export function watchForUpdates() {
  if (!mine) return // the dev server's page has no build
  const used = () => (lastUse = Date.now())
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchmove']) window.addEventListener(e, used, { capture: true, passive: true })
  usePlayer.subscribe((s, p) => (s.playing || p.playing) && used())
  setInterval(() => void check(), CHECK_MS)
  setInterval(reloadIfQuiet, 30_000) // a known update waits here for the music to stop
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void check())
}
