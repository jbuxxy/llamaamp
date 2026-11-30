// LlamaAmp service worker: the app shell, cached so the app opens with no signal. Downloads' audio is in the
// Origin Private File System, not here. The API goes to the network, except that a downloaded album or
// playlist (its page, each song's loudness and mix points, cover art) is answered from the copies the app saved
// in llamaamp-offline (offline/downloads.ts) when the server can't be reached. Streams and WebSockets: network.
const CACHE = 'llamaamp-v7'
const OFFLINE = 'llamaamp-offline'
const SAVED = [/^\/api\/albums\/\d+$/, /^\/api\/playlists\/\d+$/, /^\/api\/tracks\/\d+(\/mix)?$/, /^\/api\/art$/]
/** Art is saved once, at one size: look it up by its path alone */
const savedKey = (url) => (url.pathname === '/api/art' ? `/api/art?path=${encodeURIComponent(url.searchParams.get('path') ?? '')}` : url.pathname)
const SHELL = ['/', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png', '/fonts/BebasNeue-Regular.ttf']

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)))
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== OFFLINE).map((k) => caches.delete(k)))))
  self.clients.claim()
})

// The page sends the build files it loaded before this worker controlled it (the first visit), so they're
// cached too and the app opens offline from the start.
self.addEventListener('message', (e) => {
  const urls = e.data?.type === 'cache-urls' && Array.isArray(e.data.urls) ? e.data.urls : []
  const own = urls.filter((u) => {
    try {
      const url = new URL(u, location.origin)
      return url.origin === location.origin && !url.pathname.startsWith('/api/')
    } catch {
      return false
    }
  })
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(own.map((u) => c.match(u).then((hit) => hit || fetch(u).then((res) => res.ok && c.put(u, res)).catch(() => {})))),
    ),
  )
})

const put = (req, res) => {
  if (!res.ok || res.status === 206) return
  const copy = res.clone()
  caches.open(CACHE).then((c) => c.put(req, copy))
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (SAVED.some((re) => re.test(url.pathname))) {
    e.respondWith(savedOrNetwork(e.request, url))
    return
  }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return
  // Media elements ask for ranges: leave those to the network
  if (e.request.headers.has('range')) return
  // Hashed build assets never change: cache-first
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.match(e.request).then(
        (hit) =>
          hit ||
          fetch(e.request).then((res) => {
            put(e.request, res)
            return res
          }),
      ),
    )
    return
  }
  // Navigations: network first (keeping the newest shell for offline), else the cached shell (SPA)
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) put('/', res)
          return res
        })
        .catch(() => caches.match('/')),
    )
    return
  }
  // Everything else (icons, avatars, fonts, the llama clips): network first, keeping a copy for offline
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        put(e.request, res)
        return res
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  )
})

/** The network, unless it fails or hangs (one bar of signal) and there's a saved copy: then that, marked so the
 *  app knows it's offline. A fresh answer refreshes the saved page/track copy (art keeps its one size). */
async function savedOrNetwork(req, url) {
  const cache = await caches.open(OFFLINE)
  const key = savedKey(url)
  const hit = await cache.match(key)
  if (!hit) return fetch(req)
  try {
    const res = await Promise.race([fetch(req), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))])
    if (res.status < 500) {
      if (res.ok && url.pathname !== '/api/art') cache.put(key, res.clone())
      return res
    }
  } catch {
    // offline: the saved copy below
  }
  const headers = new Headers(hit.headers)
  headers.set('X-LlamaAmp-Offline', '1')
  return new Response(hit.body, { status: hit.status, headers })
}
