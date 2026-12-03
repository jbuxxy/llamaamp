// Types shared by the Bun server and the React client.

export interface Track {
  /** Plex ratingKey */
  id: string
  title: string
  artist: string
  album: string
  albumId?: string
  artistId?: string
  /** milliseconds */
  duration: number
  /** Plex image path, e.g. /library/metadata/123/thumb/456 — turn into a URL with artUrl() */
  thumb?: string
  codec?: string
  bitrate?: number
  /** File size in bytes (for downloads) */
  size?: number
  year?: number
  index?: number
  /** Sonic distance (0 = identical) when the track came from a similarity query */
  distance?: number
  /** Set when the track was read from a playlist (needed to remove it) */
  playlistItemId?: string
  /** Added to the queue after it started: by DJ mode (after the playlist) or Journey Here (next). Shuffle leaves these be. */
  via?: 'dj' | 'journey'
}

export interface Album {
  id: string
  title: string
  artist: string
  artistId?: string
  thumb?: string
  year?: number
  trackCount?: number
  genres?: string[]
}

export interface Artist {
  id: string
  title: string
  thumb?: string
  genres?: string[]
}

export interface Playlist {
  id: string
  title: string
  thumb?: string
  trackCount: number
  duration?: number
  smart?: boolean
  summary?: string
  /** unix seconds */
  updatedAt?: number
}

/** A past (or live) jukebox room: what actually played, in order. */
export interface JukeboxSession {
  id: string
  code: string
  name: string
  startedAt: number
  plays: number
  covers: string[]
  playlistId: string | null
  live: boolean
  /** Set when someone else hosted it and you were a guest */
  hostedBy?: string | null
}

export interface JukeboxPlay {
  track: Track
  requestedBy: Person | null
  playedAt: number
}

export interface Genre {
  id: string
  title: string
  /** artists with this genre/style */
  count?: number
}

/** A "Just Ask" home tile: one tap starts that station. `icon` is a key the client maps to a line icon. */
export interface StationCard {
  id: string
  title: string
  icon: string
  /** in season right now (e.g. Christmas in December) — shown first and highlighted */
  seasonal: boolean
}

/** What a resolved station ask plays. `source`: library filter, DJ Llama's brain, or a plain search. */
export interface StationResult {
  title: string
  tracks: Track[]
  source: 'library' | 'dj' | 'search'
}

export interface Person {
  username: string
  thumb?: string | null
  /** Joined with a name via the QR code (no Plex account) */
  guest?: boolean
}

/** A name-only jukebox guest, as the host sees them. */
export interface GuestInfo {
  id: string
  name: string
  thumb?: string | null
  since: number
}

export type GuestStatus = 'pending' | 'approved' | 'denied' | 'closed'

export interface QueueRequest {
  id: string
  track: Track
  requestedBy: Person
  /** usernames that upvoted */
  voters: string[]
  createdAt: number
}

/** A track as it sits on a deck — may carry jukebox attribution. */
export interface QueueItem extends Track {
  requestId?: string
  requestedBy?: Person
}

/** What a co-host can do to the host's player. */
export type RoomControl = 'toggle' | 'next' | 'remove-upcoming'

/** What a skip vote is for: the song playing now, a guest's request, or a song from the host's playlist. */
export type SkipTarget = `now:${string}` | `req:${string}` | `up:${string}`

export interface RoomSummary {
  code: string
  name: string
  host: Person
  guestCount: number
  nowPlaying: QueueItem | null
  hostOnline: boolean
}

export interface RoomState extends RoomSummary {
  guests: Person[]
  paused: boolean
  /** ms into the current track at updatedAt */
  position: number
  updatedAt: number
  /** Sandwich priority queue, already sorted (votes desc, then oldest first) */
  requests: QueueRequest[]
  /** Next few tracks of the host's original playlist (resumes after requests) */
  upcoming: Track[]
  /** Jukebox history id (the host can save what played as a playlist) */
  historyId?: string
  /** Votes to skip: target → usernames */
  skips?: Partial<Record<SkipTarget, string[]>>
  /** Votes it takes to skip something, for the people in the room right now */
  skipNeeded?: number
  /** Guests the host made co-hosts (usernames): they get the host's controls, except closing the room */
  cohosts?: string[]
  /** Server clock when this state was sent (listen-along: position + serverNow − updatedAt) */
  serverNow?: number
  /** Set when the room has run a long time: it closes then unless the host or a co-host keeps it open */
  closesAt?: number
}


// ---------------- WebSocket protocol ----------------

export type ClientMessage =
  | { t: 'host'; name: string; code?: string }
  | { t: 'join'; code: string }
  | { t: 'leave' }
  | { t: 'close-room' }
  /** Host or co-host: answer "keep the room open?" (2 more hours) */
  | { t: 'keep-open' }
  | { t: 'request'; code: string; track: Track }
  | { t: 'vote'; code: string; requestId: string }
  | { t: 'remove'; code: string; requestId: string }
  /** Vote (again to take it back) to skip something */
  | { t: 'skip-vote'; code: string; target: SkipTarget }
  /** Host only: make someone in the room a co-host, or take it back */
  | { t: 'cohost'; username: string; on: boolean }
  /** Co-hosts: run the host's player (the music plays on the host's device) */
  | { t: 'control'; action: RoomControl; trackId?: string }
  | {
      t: 'host-now'
      nowPlaying: QueueItem | null
      paused: boolean
      position: number
      upcoming: Track[]
    }
  | { t: 'host-consume'; requestId: string }
  | { t: 'guest-decision'; guestId: string; approve: boolean }
  | { t: 'guest-kick'; guestId: string }
  | { t: 'member-kick'; username: string }

export type ServerMessage =
  | { t: 'hello'; user: Person }
  | { t: 'hosted'; code: string }
  | { t: 'room'; state: RoomState }
  /** reason: closed by the server after sitting idle, or nobody kept it open; absent when the host ended it */
  | { t: 'room-closed'; code: string; reason?: 'idle' | 'expired' }
  | { t: 'booted'; code: string }
  /** A removed Plex guest coming back: the host is being asked, said no, or the room is gone */
  | { t: 'rejoin'; code: string; status: 'waiting' | 'refused' | 'closed' }
  | { t: 'rooms'; rooms: RoomSummary[] }
  | { t: 'toast'; message: string; kind?: 'info' | 'success' | 'error' }
  | { t: 'error'; message: string }
  /** host only: the room voted this out (the playing song, or a playlist song still to come) */
  | { t: 'skip'; target: SkipTarget }
  /** host only: a co-host pressed a control (on the host's player) */
  | { t: 'control'; action: RoomControl; trackId?: string }
  /** host only: people waiting / let in by name */
  | { t: 'guests'; pending: GuestInfo[]; approved: GuestInfo[] }
  /** name-only guest: where their request stands */
  | { t: 'guest-status'; status: GuestStatus; code: string; name: string }

export interface Me {
  username: string
  /** What to show for you: your llama avatar, else your Plex picture */
  thumb: string | null
  /** Your Plex picture (the picker's "Plex" option) */
  plexThumb: string | null
  /** Your choice; null until you've picked one (asked once, on first sign-in) */
  avatar: string | null
  serverName: string
  sectionId: string | null
  bookSectionId: string | null
  librariesConfirmed: boolean
  sections: { id: string; title: string }[]
}

// ---------------- Audiobooks ----------------

export interface BookProgress {
  trackId: string
  /** ms into trackId */
  offset: number
  /** ms into the whole book */
  position: number
  /** whole-book length in ms (as last measured by a client) */
  duration: number
  finished: boolean
  updatedAt: number
  speed?: number
}

export interface Book {
  id: string
  title: string
  author: string
  authorId?: string
  thumb?: string
  year?: number
  addedAt?: number
  parts: number
  progress?: BookProgress
  subtitle?: string
  narrator?: string
  series?: { name: string; sequence?: string }
  /** Versions of one book (narrations, editions) share a stack key; only set when there are several on the shelf */
  stack?: string
  /** This copy is the stack's front cover: the one opened or listened to last */
  stackFront?: boolean
  /** Which cover it has: changes when its source does (Plex's until matched to Audiobookshelf), so a cached cover
   *  isn't kept past it */
  coverV?: string
  /** What sets this copy apart, from its folder or album ("Andy Serkis") */
  version?: string
}

/** One navigable chapter. Multi-file books: one per file. Single .m4b: embedded chapter marks. */
export interface Chapter {
  index: number
  title: string
  trackId: string
  /** ms offset inside trackId where the chapter starts */
  start: number
  duration: number
  /** ms offset inside the whole book */
  bookStart: number
}

export interface Bookmark {
  id: string
  bookId: string
  trackId: string
  offset: number
  position: number
  note: string
  createdAt: number
}

export interface BookDetail {
  book: Book & { summary?: string; genres?: string[]; publisher?: string; metaSource?: 'plex' | 'abs-item' | 'abs-lookup' }
  tracks: Track[]
  chapters: Chapter[]
  duration: number
  bookmarks: Bookmark[]
  /** The server owner, on a book matched to an Audiobookshelf item */
  canEditSeries?: boolean
}

export interface ListeningStats {
  /** last 7 days, oldest first: ms listened */
  days: { date: string; ms: number }[]
  weekMs: number
  streak: number
  finished: number
  inProgress: number
}

/** Cross-device "pick up where you left off" (server: player_state). */
export interface PlayerSnapshot {
  mode: 'music' | 'book'
  bookId?: string
  trackId: string
  offset: number
  current?: QueueItem
  playlist?: Track[]
  order?: number[]
  orderPos?: number
  contextTitle?: string
  /** Plex playlist the queue came from */
  playlistId?: string
  shuffle?: boolean
  repeat?: 'off' | 'all' | 'one'
  djMode?: boolean
  device?: string
}

export interface MusicStats {
  music: {
    weekMs: number
    totalPlays: number
    topArtists: { artist: string; artistId: string | null; thumb: string | null; plays: number }[]
    topTracks: { trackId: string; title: string; artist: string; thumb: string | null; plays: number }[]
    recent: (Track & { playedAt: number; requestedBy: string | null })[]
    byDay: { day: string; ms: number }[]
  }
}
