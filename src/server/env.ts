// All configuration comes from the environment (see docker-compose.yml).
import { readFileSync } from 'node:fs'

const e = process.env

/** A value straight from the env, or read from a Docker-secret file when `<NAME>_FILE` points at one. */
function fromEnvOrFile(name: string): string {
  const file = e[`${name}_FILE`]
  if (file) {
    try {
      return readFileSync(file, 'utf8').trim()
    } catch {
      return ''
    }
  }
  return (e[name] ?? '').trim()
}

export const env = {
  port: Number(e.PORT ?? 3006),
  /** Public origin the browser uses, e.g. https://music.example.com — used for the Plex forwardUrl, cookie Secure, and WS origin checks. */
  publicOrigin: (e.PUBLIC_ORIGIN ?? '').replace(/\/$/, ''),
  /** Restrict sign-in to people who can reach this Plex server (machineIdentifier). Optional: defaults to each user's own first server. */
  plexMachineId: e.PLEX_MACHINE_ID ?? '',
  /** Optional direct URL to that server (LAN), tried before the connections plex.tv advertises. */
  plexUrl: (e.PLEX_URL ?? '').replace(/\/$/, ''),
  /** Comma-separated section ids treated as music libraries (else every "artist" section). */
  plexMusicSectionIds: (e.PLEX_MUSIC_SECTION_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  dataDir: e.DATA_DIR ?? './data',
  /** 32-byte key (64 hex chars or base64) that encrypts Plex tokens at rest. Falls back to DATA_DIR/secret.key. */
  secretKey: e.LLAMAAMP_SECRET_KEY ?? '',
  webDir: e.WEB_DIR ?? './dist/web',
  /** Audiobookshelf, for book metadata / covers / chapters (optional) */
  absUrl: (e.ABS_URL ?? '').replace(/\/$/, ''),
  /** Only to store or replace the server's ABS connection key in the database (see abs.ts); remove it afterwards */
  absApiKey: e.ABS_API_KEY ?? '',
  /** ABS metadata provider for books ABS doesn't hold: audible, audible.uk, google, openlibrary, itunes… */
  absProvider: e.ABS_PROVIDER ?? 'audible',
  /** Anthropic key for DJ Llama's free-text "just ask" fallback. From ANTHROPIC_API_KEY, or a Docker secret
   *  via ANTHROPIC_API_KEY_FILE. Empty = the rule-based stations still work; only free-form phrasing is off. */
  anthropicKey: fromEnvOrFile('ANTHROPIC_API_KEY'),
  /** Which Claude model turns a phrase into song picks (cheap: a short, cached call). */
  anthropicModel: e.ANTHROPIC_MODEL ?? 'claude-haiku-5-5',
}

export const PLEX_CLIENT_ID = e.PLEX_CLIENT_ID ?? 'llamaamp'
export const PLEX_PRODUCT = 'LlamaAmp'
