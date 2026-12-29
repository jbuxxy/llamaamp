import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { watchForUpdates } from './lib/autoUpdate'
import './styles.css'

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

watchForUpdates()

// Links opened while the installed app is already running (manifest launch_handler:
// focus-existing) arrive here instead of reloading the window, so playback keeps going:
// move to the linked page in-app. BrowserRouter follows popstate.
interface LaunchParams { targetURL?: string }
const launchQueue = (window as unknown as { launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void } }).launchQueue
launchQueue?.setConsumer((params) => {
  if (!params.targetURL) return
  const url = new URL(params.targetURL)
  if (url.origin !== location.origin) return
  const next = url.pathname + url.search + url.hash
  if (next === location.pathname + location.search + location.hash) return
  history.pushState(null, '', next)
  window.dispatchEvent(new PopStateEvent('popstate'))
})

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
    // Hand the worker every build file this page loaded (on a first visit it wasn't there to see them), so the
    // app opens with no signal: downloaded audiobooks need the app, not just their audio
    void navigator.serviceWorker.ready.then((reg) => {
      const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.includes('/assets/'))
      reg.active?.postMessage({ type: 'cache-urls', urls: [location.origin + '/', ...urls] })
    })
  })
}
