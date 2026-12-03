export function artUrl(thumb: string | undefined, w = 300, room?: string): string | undefined {
  if (!thumb) return undefined
  const base = room ? `/api/rooms/${room}/art` : '/api/art'
  return `${base}?path=${encodeURIComponent(thumb)}&w=${w}`
}

export function fmtTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60000)
  return min >= 60 ? `${Math.floor(min / 60)} hr ${min % 60} min` : `${min} min`
}

export function qualityLabel(t: { codec?: string; bitrate?: number }): string {
  if (!t.codec) return ''
  const c = t.codec.toUpperCase()
  return t.bitrate ? `${c} · ${t.bitrate} kbps` : c
}

/** The Tesla browser usually doesn't name itself: it reports plain Linux Chrome ("X11; Linux x86_64"). What sets it
 *  apart is the touchscreen, which Linux desktops almost never have (Android and ChromeOS identify themselves).
 *  Same check as FSP / Frunk. */
export const isTesla = () => {
  const ua = navigator.userAgent
  if (/\bTesla\b/i.test(ua)) return true
  return /X11; Linux/.test(ua) && !/Android|CrOS/.test(ua) && navigator.maxTouchPoints > 0
}

/** Same-origin WebSocket URL for a path. */
export const wsUrl = (path: string) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`

/** Compact listening time: "1h 05m" / "42m". */
export function fmtHours(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000))
  const h = Math.floor(m / 60)
  return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`
}

export const bookCoverUrl = (id: string, w = 400, v?: string) => `/api/books/${id}/cover?w=${w}${v ? `&v=${v}` : ''}`
