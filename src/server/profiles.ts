// Each account's chosen avatar: 'plex' (their Plex picture) or one of the DJ Llama avatars. No row yet = they
// haven't picked (the app asks once, on first sign-in). Kept in memory (loaded at start), written through.
import { type AvatarId, avatarUrl, isAvatarId } from '../shared/avatars'
import { db } from './db'

type AvatarChoice = AvatarId | 'plex'

const avatars = new Map<number, AvatarChoice>()

export async function initProfiles() {
  for (const r of await db.all<{ accountId: number; avatar: string }>('SELECT accountId, avatar FROM profiles')) {
    if (r.avatar === 'plex' || isAvatarId(r.avatar)) avatars.set(r.accountId, r.avatar as AvatarChoice)
  }
}

export function getAvatar(accountId: number): AvatarChoice | null {
  return avatars.get(accountId) ?? null
}

export function setAvatar(accountId: number, avatar: AvatarChoice) {
  avatars.set(accountId, avatar)
  db.later('INSERT INTO profiles (accountId, avatar) VALUES (?, ?) ON CONFLICT (accountId) DO UPDATE SET avatar = excluded.avatar', accountId, avatar)
}

/** The picture to show for this person: their llama, else their Plex picture. */
export function displayThumb(s: { accountId: number; thumb: string | null }): string | null {
  const a = getAvatar(s.accountId)
  return a && a !== 'plex' ? avatarUrl(a) : s.thumb
}
