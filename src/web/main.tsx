import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './styles.css'

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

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
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'))
}
