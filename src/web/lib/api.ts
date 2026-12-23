import type { MixPoints } from '@/shared/mix'
import type {
  Album,
  Artist,
  Book,
  BookDetail,
  Bookmark,
  Genre,
  GuestStatus,
  JukeboxPlay,
  JukeboxSession,
  ListeningStats,
  Me,
  MusicStats,
  PlayerSnapshot,
  Playlist,
  RoomState,
  StationCard,
  StationResult,
  Track,
} from '@/shared/types'
import { isNetworkError, markOnline } from '../offline/net'

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export const AUTH_EXPIRED = 'llamaamp:auth-expired'

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase()
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(method === 'GET' ? {} : { 'X-LlamaAmp': '1' }),
        ...(init?.headers as Record<string, string>),
      },
    })
  } catch (e) {
    if (isNetworkError(e) && !init?.signal?.aborted) markOnline(false)
    throw e
  }
  // A reverse proxy answers 502/504 while the server itself is unreachable; sw.js marks the saved copies it
  // answers with when the server can't be reached (downloaded albums and playlists)
  markOnline(res.status !== 502 && res.status !== 504 && !res.headers.has('x-llamaamp-offline'))
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    if (res.status === 401 && !path.startsWith('/auth/plex') && !path.startsWith('/guest/')) window.dispatchEvent(new Event(AUTH_EXPIRED))
    throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`)
  }
  return res.json() as Promise<T>
}

const post = <T>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) })
const q = encodeURIComponent

export const Api = {
  me: () => api<Me>('/auth/me'),
  startPlex: (sameTab: boolean) => post<{ authAppUrl: string }>(`/auth/plex/start${sameTab ? '?sameTab=1' : ''}`),
  pollPlex: () => api<{ status: 'pending' | 'complete' }>('/auth/plex/poll'),
  linkPlex: () => post<{ code: string; qrUrl: string; expiresIn: number }>('/auth/plex/link'),
  logout: () => post('/auth/logout'),
  libraryCounts: () => api<Record<string, number>>('/auth/library-counts'),
  setLibraries: (sectionId: string | null, bookSectionId: string | null) => post('/auth/libraries', { sectionId, bookSectionId }),

  books: (sort = 'titleSort') => api<{ configured: boolean; items: Book[] }>(`/books?sort=${sort}`),
  book: (id: string) => api<BookDetail>(`/books/${id}`),
  bookStats: () => api<ListeningStats>('/books/stats'),
  saveProgress: (id: string, b: { trackId: string; offset: number; position: number; duration: number; finished?: boolean; speed?: number; device?: string; at?: number }, keepalive = false) =>
    api<{ ok: true; finished: boolean }>(`/books/${id}/progress`, { method: 'POST', body: JSON.stringify(b), keepalive }),
  addBookmark: (id: string, b: { trackId: string; offset: number; position: number; note?: string }) => post<Bookmark>(`/books/${id}/bookmarks`, b),
  bookmarkCounts: () => api<Record<string, number>>('/bookmarks/counts'),
  editBookmark: (id: string, note: string) => api(`/bookmarks/${id}`, { method: 'PATCH', body: JSON.stringify({ note }) }),
  deleteBookmark: (id: string) => api(`/bookmarks/${id}`, { method: 'DELETE' }),
  absStatus: () => api<{ enabled: boolean; linked: { username: string } | null }>('/abs'),
  absLink: (username: string, password: string) => post<{ ok: true; username: string }>('/abs/link', { username, password }),
  absUnlink: () => api('/abs/link', { method: 'DELETE' }),

  home: () => api<{ recentAlbums: Album[]; playlists: Playlist[]; recentlyPlayed: Track[] }>('/home'),
  search: (s: string) => api<{ tracks: Track[]; albums: Album[]; artists: Artist[]; playlists: Playlist[] }>(`/search?q=${q(s)}`),
  playlists: () => api<Playlist[]>('/playlists'),
  playlist: (id: string) => api<{ playlist: Playlist; tracks: Track[] }>(`/playlists/${id}`),
  // Playlists are created/edited in Plex itself, so they appear in every Plex app
  createPlaylist: (title: string, trackIds: string[]) => post<Playlist>('/playlists', { title, trackIds }),
  addToPlaylist: (id: string, trackIds: string[]) => post<{ ok: true; added: number }>(`/playlists/${id}/items`, { trackIds }),
  removeFromPlaylist: (id: string, itemId: string) => api(`/playlists/${id}/items/${itemId}`, { method: 'DELETE' }),
  renamePlaylist: (id: string, title: string) => api(`/playlists/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deletePlaylist: (id: string) => api(`/playlists/${id}`, { method: 'DELETE' }),
  jukeboxSessions: () => api<JukeboxSession[]>('/jukebox/sessions'),
  jukeboxSession: (id: string) => api<{ session: JukeboxSession; plays: JukeboxPlay[] }>(`/jukebox/sessions/${id}`),
  saveJukebox: (id: string, title?: string) => post<{ playlistId: string; added: number; created: boolean }>(`/jukebox/sessions/${id}/playlist`, { title }),
  deleteJukebox: (id: string) => api(`/jukebox/sessions/${id}`, { method: 'DELETE' }),
  artists: (start = 0, size = 200) => api<{ items: Artist[]; total: number }>(`/artists?start=${start}&size=${size}`),
  artist: (id: string) => api<{ artist: Artist & { summary?: string; art?: string }; albums: Album[]; topTracks: Track[] }>(`/artists/${id}`),
  albums: (start = 0, size = 200, sort = 'titleSort') => api<{ items: Album[]; total: number }>(`/albums?start=${start}&size=${size}&sort=${sort}`),
  album: (id: string) => api<{ album: Album & { summary?: string; studio?: string }; tracks: Track[] }>(`/albums/${id}`),
  genres: () => api<{ genres: Genre[]; styles: Genre[] }>('/genres'),
  genre: (id: string) => api<{ items: Album[]; total: number }>(`/genres/${id}`),
  genreRadio: (id: string) => api<{ tracks: Track[] }>(`/genres/${id}/radio`),
  // "Just Ask" stations: the home tiles, and resolving a tile (by id) or a typed/spoken ask (by text) into songs
  stations: () => api<{ season: string | null; stations: StationCard[] }>('/stations'),
  station: (opts: { id?: string; q?: string }) => api<StationResult>(`/station?${opts.id ? `id=${q(opts.id)}` : `q=${q(opts.q ?? '')}`}`),
  track: (id: string) => api<{ track: Track; gain?: number; albumGain?: number; peak?: number }>(`/tracks/${id}`),
  mixPoints: (id: string) => api<{ mix: MixPoints | null }>(`/tracks/${id}/mix`),
  journey: (from: string, to: string, steps = 12) => api<{ tracks: Track[]; total: number }>(`/journey?from=${q(from)}&to=${q(to)}&steps=${steps}`),
  similar: (id: string, limit = 25) => api<{ tracks: Track[]; source: 'sonic' | 'metadata' }>(`/similar/${id}?limit=${limit}`),
  randomTrack: () => api<Track | null>('/random-track'),
  mix: (kind: 'daily' | 'sonic' | 'dj', seed?: string) => api<{ title: string; tracks: Track[]; source?: string }>(`/mix/${kind}${seed ? `?seed=${q(seed)}` : ''}`),
  history: (t: Track & { requestedBy?: string }) => post('/history', t),
  stats: () => api<MusicStats>('/stats'),
  playerState: () => api<(PlayerSnapshot & { updatedAt: number }) | null>('/player/state'),
  savePlayerState: (s: PlayerSnapshot, keepalive = false) => api<{ ok: true; needQueue?: boolean }>('/player/state', { method: 'PUT', body: JSON.stringify(s), keepalive }),
  setBookSeries: (id: string, name: string, sequence: string) =>
    api<{ ok: true; series: { name: string; sequence?: string } | null }>(`/books/${id}/series`, { method: 'PUT', body: JSON.stringify({ name, sequence }) }),
  quickMatchBook: (id: string) => post<{ ok: true; series: { name: string; sequence?: string } | null }>(`/books/${id}/quick-match`),
  refreshBookMeta: (id: string) => post<{ ok: true; source: string | null }>(`/books/${id}/refresh-metadata`),

  room: (code: string) => api<RoomState>(`/rooms/${q(code)}`),
  // name-only jukebox guests
  guestJoin: (code: string, name: string) => post<GuestPassInfo>('/guest/join', { code, name }),
  setAvatar: (avatar: string) => post<{ ok: true; thumb: string | null }>('/me/avatar', { avatar }),
  guestMe: () => api<GuestPassInfo>('/guest/me'),
  guestLeave: () => post('/guest/leave'),
  roomSearch: (code: string, s: string) => api<{ tracks: Track[]; artists: Artist[] }>(`/rooms/${q(code)}/search?q=${q(s)}`),
  roomSuggest: (code: string) => api<{ tracks: Track[] }>(`/rooms/${q(code)}/suggest`),
  artistPick: (code: string, artistId: string) => api<{ track: Track; why: 'sonic' | 'hit' }>(`/rooms/${q(code)}/artist-pick?artist=${q(artistId)}`),
  liked: () => api<{ ids: string[] }>('/liked'),
  like: (id: string, liked: boolean) => post<{ ok: true }>(`/tracks/${q(id)}/like`, { liked }),
}


export interface GuestPassInfo {
  status: GuestStatus
  name: string
  code: string
}
