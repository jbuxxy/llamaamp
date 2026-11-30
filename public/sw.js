// LlamaAmp service worker: the app shell, cached so the app opens with no signal (downloaded audiobooks play
// offline; their audio is in the Origin Private File System, not here). API, streams and WebSockets always go
// to the network.
const CACHE = 'llamaamp-v6'
const SHELL = ['/', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png', '/fonts/BebasNeue-Regular.ttf']

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)))
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))))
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
