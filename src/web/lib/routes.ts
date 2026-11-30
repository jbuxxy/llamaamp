// Which routes own the whole screen. Read by every shell, so a new full-screen
// page is one line here (BrowserRouter has no route `handle` metadata).

interface RouteChrome {
  /** No app header/padding: the page draws edge to edge (the shell still clears the iPhone status bar) */
  bare: boolean
  /** Stays a normal page even in the Drive layout (guests need the full UI) */
  driveExempt: boolean
  /** Show the mini player / now-playing column (pointless on Now Playing itself) */
  miniPlayer: boolean
}

export function routeChrome(path: string): RouteChrome {
  const nowPlaying = path === '/now'
  const guest = path.startsWith('/room/')
  return { bare: nowPlaying || guest, driveExempt: guest, miniPlayer: !nowPlaying }
}
