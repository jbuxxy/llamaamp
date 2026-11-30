// Profile avatars: DJ Llama recoloured with a prop each (made by scripts/make-avatars.py → public/avatars/).
// A Plex user's default is their Plex picture ('plex'). Name-only guests get a goat instead (see goat.ts).
export const AVATARS = [
  { id: 'classic', label: 'Classic' },
  { id: 'shades', label: 'Shades' },
  { id: 'stache', label: 'Mustache' },
  { id: 'royal', label: 'Royal' },
  { id: 'beanie', label: 'Beanie' },
  { id: 'dapper', label: 'Dapper' },
  { id: 'starry', label: 'Starry' },
  { id: 'cap', label: 'Ball Cap' },
  { id: 'tophat', label: 'Top Hat' },
  { id: 'party', label: 'Party' },
  { id: 'lovestruck', label: 'Lovestruck' },
  { id: 'pirate', label: 'Pirate' },
  { id: 'wizard', label: 'Wizard' },
  { id: 'cowboy', label: 'Cowboy' },
  { id: 'grad', label: 'Graduate' },
  { id: 'nerd', label: 'Nerd' },
] as const

export type AvatarId = (typeof AVATARS)[number]['id']
export const isAvatarId = (v: unknown): v is AvatarId => AVATARS.some((a) => a.id === v)
export const avatarUrl = (id: AvatarId) => `/avatars/${id}.png?v=2`
