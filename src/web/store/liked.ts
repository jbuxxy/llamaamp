// Favorites are Plex ratings on the signed-in user's own account (Plexamp's star), so they also fill the
// "❤️ Tracks" smart playlist. Loaded once, then kept in step locally as stars are tapped.
import { create } from 'zustand'
import { Api } from '../lib/api'
import { toast } from './toast'

interface LikedStore {
  ids: Set<string>
  state: 'idle' | 'loading' | 'ready'
  load: () => void
  toggle: (id: string) => Promise<void>
}

export const useLiked = create<LikedStore>((set, get) => ({
  ids: new Set(),
  state: 'idle',
  load: () => {
    if (get().state !== 'idle') return
    set({ state: 'loading' })
    Api.liked()
      .then((r) => set({ ids: new Set(r.ids), state: 'ready' }))
      .catch(() => set({ state: 'idle' }))
  },
  toggle: async (id) => {
    const liked = !get().ids.has(id)
    const flip = (on: boolean) =>
      set((s) => {
        const ids = new Set(s.ids)
        if (on) ids.add(id)
        else ids.delete(id)
        return { ids }
      })
    flip(liked) // the star answers at once; undone if Plex refuses
    try {
      await Api.like(id, liked)
    } catch (e) {
      flip(!liked)
      toast((e as Error).message, 'error')
    }
  },
}))
