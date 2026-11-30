// Are we reaching the server? navigator.onLine only knows about the radio: with one bar of signal on a trail
// it says "online" while every request hangs. So a request that fails to connect also marks us offline, and the
// next one that gets through (or the browser's own "online" event) marks us back.
import { create } from 'zustand'

export const useNet = create<{ online: boolean }>(() => ({ online: navigator.onLine }))

const listeners = new Set<() => void>()
/** Called each time the connection comes back (flush queued writes, resume downloads). */
export function onReconnect(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function markOnline(online: boolean) {
  if (useNet.getState().online === online) return
  useNet.setState({ online })
  if (online) for (const fn of listeners) fn()
}

window.addEventListener('online', () => markOnline(true))
window.addEventListener('offline', () => markOnline(false))

/** fetch() rejects with a TypeError when it never reached the server; timeouts abort. HTTP errors are not this. */
export const isNetworkError = (e: unknown) => e instanceof TypeError || (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError'))
