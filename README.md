<h1 align="center">LlamaAmp</h1>

<p align="center">A music and audiobook player for your Plex server: gapless and crossfaded, a jukebox everyone in the car can add to, and layouts made for the Tesla browser.</p>

<p align="center">
  <a href="https://github.com/jbuxxy/llamaamp/actions/workflows/ci.yml"><img src="https://github.com/jbuxxy/llamaamp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/jbuxxy/llamaamp/pkgs/container/llamaamp"><img src="https://img.shields.io/badge/ghcr.io-jbuxxy%2Fllamaamp-blue?logo=docker" alt="Docker image"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license"></a>
</p>

![LlamaAmp in the car](docs/screenshots/now-playing-tesla.png)

Self-hosted next to your Plex server. Anyone with access to that server signs in with
their own Plex account; friends without one join a jukebox room with a code.

| | |
| --- | --- |
| ![The jukebox room](docs/screenshots/jukebox.png) | ![Audiobooks](docs/screenshots/audiobooks.png) |
| ![Library](docs/screenshots/library.png) | ![Sign in](docs/screenshots/sign-in.png) |

<p align="center"><img src="docs/screenshots/phone.png" width="300" alt="LlamaAmp on a phone"></p>

## Features

| Area | What's there |
|---|---|
| Playback | Dual-deck Web Audio engine, equal-power crossfade (`cos`/`sin` curves), near-gapless at 0 s, ReplayGain from Plex loudness analysis (track/album, peak-limited), 10-band EQ, Media Session controls |
| DJ | Plex Sonic Analysis (`/library/metadata/{id}/nearest`), metadata-similarity fallback, DJ stations, and an optional free-text "just ask" (Claude) |
| Jukebox | 4-letter rooms over WebSockets, QR invites, guest search of the host's library, upvotes, the "sandwich" priority queue (requests interleave, then the playlist resumes at savedIndex + 1) |
| Sharing | PWA Web Share Target (Android) plus link paste (iOS): Spotify / YouTube Music / Apple Music / Deezer / Tidal / Plex links are fuzzy-matched to the library |
| Ambient | Album-art colour (8×8 canvas) or a car interior preset, pulsing with the bass |
| Audiobooks | Bookshelf with progress, Continue Listening, author/series shelves, versions of a book (narrations, editions) stacked, the one you opened last in front; speed (per book, pitch-preserved), skip back/forward, chapters (embedded m4b marks or Audiobookshelf), sleep timer (minutes / end of chapter), bookmarks with notes, smart rewind, progress synced to Plex, weekly stats + streak |
| Resume anywhere | The player state is saved server-side; any device reopens paused at the same spot |
| Layouts | Desktop, Tesla full-screen, Tesla drive (auto when the browser is windowed), phone portrait, phone landscape; System/Dark/Light themes; first-visit install walkthrough |
| Link cards | Open Graph and Twitter tags for iMessage etc.; `/room/CODE` invites show the room name, host and now-playing |

Sign-in uses the Plex OAuth PIN flow: a popup on desktop and phones, same-tab on the Tesla, or a
plex.tv/link code when there's no keyboard. Plex tokens never reach the browser; the server
proxies library, stream and art requests, and keeps the tokens encrypted at rest.

## Quick start

You need a Plex Media Server with a music library (and, for audiobooks, an audiobook library;
[Audiobookshelf](https://www.audiobookshelf.org/) is optional). Images are published for
`linux/amd64` and `linux/arm64`.

```yaml
# docker-compose.yml
services:
  llamaamp:
    image: ghcr.io/jbuxxy/llamaamp:stable
    container_name: llamaamp
    restart: unless-stopped
    network_mode: host # reach Plex on the same machine; listens on :3006
    environment:
      TZ: America/New_York
      PUBLIC_ORIGIN: https://music.example.com
      PLEX_URL: http://127.0.0.1:32400
      PLEX_MACHINE_ID: <your server's machine id>
    volumes:
      - ./llamaamp:/data
```

```sh
docker compose up -d
```

Then open `PUBLIC_ORIGIN` and sign in with Plex.

- **Machine ID:** open `http://<plex>:32400/identity` and copy `machineIdentifier`. With it set,
  only accounts that can reach that server can sign in.
- **Networking:** host networking lets LlamaAmp reach Plex (and Audiobookshelf) on the same
  machine. Without it, publish port 3006 and set `PLEX_URL` to an address the container can reach.
- **HTTPS:** put it behind a reverse proxy with HTTPS and WebSockets enabled. The PWA install,
  share target and secure session cookies need HTTPS.
- **Data:** `/data` holds the SQLite database and, unless `LLAMAAMP_SECRET_KEY` is set, the key
  that encrypts Plex tokens. Back it up.

Tags: `:stable` is the latest release (`:YYYY.M.N` pins one), `:latest` follows `main`.

## Configuration

| Var | Purpose |
|---|---|
| `PUBLIC_ORIGIN` | The URL people open, e.g. `https://music.example.com` (Plex forward URL, cookie Secure, WebSocket origin check, link cards) |
| `PLEX_URL` | Direct LAN URL to Plex, tried before plex.tv's advertised connections |
| `PLEX_MACHINE_ID` | Only accounts with access to this server can sign in. Without it, each user's own first server is used |
| `PLEX_MUSIC_SECTION_IDS` | Comma-separated library section ids to treat as music (default: every music library) |
| `PORT` | Listen port (default `3006`) |
| `TZ` | Time zone for daily mixes, listening stats and streaks |
| `DATA_DIR` | Where the SQLite file lives (default `/data` in the image): sessions, progress, bookmarks, history, rooms |
| `DATABASE_URL` or `DATABASE_URL_FILE` | Optional Postgres instead of SQLite. The first start with it copies an existing `llamaamp.sqlite` in (and renames it `*.imported`) |
| `LLAMAAMP_SECRET_KEY` | 32-byte key (64 hex chars or base64) that encrypts Plex tokens at rest. Default: a key generated in `DATA_DIR/secret.key` |
| `ABS_URL`, `ABS_API_KEY` | Audiobookshelf for book metadata, covers and chapters. The key (admin, from ABS → Settings → API Keys) is stored encrypted in the database on the first start: remove `ABS_API_KEY` afterwards. Each user links their own ABS login in Settings to sync progress |
| `ABS_PROVIDER` | Lookup provider for books ABS doesn't hold (`audible` by default, `audible.uk`, `google`, `openlibrary`, …) |
| `ANTHROPIC_API_KEY` or `ANTHROPIC_API_KEY_FILE` | Optional. Lets DJ Llama turn free-text requests ("rainy Sunday indie") into stations. Without it the rule-based stations still work |
| `ANTHROPIC_MODEL` | Model for those requests (default `claude-haiku-5-5`) |

Every `*_FILE` variable reads the value from a file, for Docker secrets.

## Dashboards (Now Playing)

Dashboards such as [Marquee](https://github.com/jbuxxy/marquee) can show who is listening to what. As the Plex server owner, open **Settings → Dashboards → Connect a dashboard** and enter the code it shows in the dashboard (valid for 10 minutes, once). The dashboard gets its own key and gives LlamaAmp its webhook URL, so it updates the moment playback starts, pauses, stops or changes track. Nothing goes in config files; remove a dashboard there to cut it off. Players report in only while signed in, and nothing about playback is stored.

For dashboard authors: discovery at `/.well-known/now-playing`, pairing at `POST /api/now-playing/pair` (`{ code, name, webhookUrl }` → `{ key, feed }`, with the `X-LlamaAmp: 1` header), the feed at `GET /api/now-playing` with `Authorization: Bearer <key>`.

## Develop

Needs [Bun](https://bun.sh) 1.4+.

```sh
bun install
bun run dev        # API on :3006
bun run dev:web    # Vite on :5173 (proxies /api and /ws)
bun test && bun run typecheck
```

- **Stack:** Bun + Hono server, Vite + React 19 + Tailwind v4 + Zustand + Motion client; state in SQLite (`bun:sqlite`, built in) or Postgres (Bun's own client), one async API for both (`src/server/db.ts`).
- **Image:** `docker build -t llamaamp .`

## Media

`public/media/reading-llama.*` is the audiobook mascot, keyed from a green-screen clip with ffmpeg. The loop runs 1.5 s → 7.5 s of the source with a 0.4 s blend at the best-matching frame pair. Formats: VP9+alpha WebM, plus an H.264 green-screen MP4 that is chroma-keyed live on a canvas for Safari.

## License

MIT. The DJ Llama and reading llama artwork in `public/media/` is part of this project.
LlamaAmp is not affiliated with Plex, Tesla or Anthropic.
