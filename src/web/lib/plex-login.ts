// Same pattern as DJ Llama: Plex sign-in opens a popup while this tab polls.
// Car browsers (Tesla) and framed launches can't do popups, so the whole tab
// goes to Plex and resumes polling when Plex sends it back with ?plexAuthReturn=1.
import { Api } from './api'
import { isTesla } from './format'

function usesSameTab(): boolean {
  let framed = false
  try {
    framed = window.self !== window.top
  } catch {
    framed = true
  }
  return framed || isTesla()
}

export function consumeQueryFlag(name: string): boolean {
  const p = new URLSearchParams(location.search)
  if (!p.has(name)) return false
  p.delete(name)
  const qs = p.toString()
  history.replaceState(history.state, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`)
  return true
}

const RETURN_KEY = 'llamaamp-return-to'

export async function startLogin(): Promise<void> {
  const sameTab = usesSameTab()
  // Open the popup synchronously inside the click so it isn't blocked
  const popup = sameTab ? null : window.open('about:blank', 'plex-auth', 'width=600,height=720')
  const { authAppUrl } = await Api.startPlex(sameTab)
  if (sameTab) {
    try {
      sessionStorage.setItem(RETURN_KEY, location.pathname + location.search)
    } catch {}
    try {
      if (window.top && window.top !== window.self) {
        window.top.location.href = authAppUrl
        return
      }
    } catch {}
    location.href = authAppUrl
    return
  }
  if (popup) popup.location.href = authAppUrl
  else window.open(authAppUrl, '_blank')
}

export function takeReturnPath(): string | null {
  try {
    const p = sessionStorage.getItem(RETURN_KEY)
    sessionStorage.removeItem(RETURN_KEY)
    return p
  } catch {
    return null
  }
}

/** Poll until Plex hands back a token (≈3 min max). */
export async function pollLogin(signal: AbortSignal): Promise<void> {
  const until = Date.now() + 3 * 60_000
  while (!signal.aborted && Date.now() < until) {
    const r = await Api.pollPlex()
    if (r.status === 'complete') return
    await new Promise((res) => setTimeout(res, 1500))
  }
  throw new Error(signal.aborted ? 'cancelled' : 'Sign-in timed out')
}
