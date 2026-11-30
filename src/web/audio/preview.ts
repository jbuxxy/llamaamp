// Song previews for room guests: a 30-second taste through the host's library, one at a time, on its own audio
// element. While it plays, listening along goes quiet (and comes back when it stops).
import { create } from 'zustand'
import type { Track } from '@/shared/types'
import { toast } from '../store/toast'
import { engine } from './engine'

export const usePreview = create<{ id: string | null; loading: boolean }>(() => ({ id: null, loading: false }))

let el: HTMLAudioElement | null = null
let timer: ReturnType<typeof setTimeout> | undefined

export function stopPreview() {
  clearTimeout(timer)
  if (el) {
    el.onended = el.onerror = el.onplaying = null
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
  if (usePreview.getState().id) usePreview.setState({ id: null, loading: false })
  engine.setMuted('preview', false)
}

export function togglePreview(code: string, t: Track) {
  const same = usePreview.getState().id === t.id
  stopPreview()
  if (same) return
  el ??= new Audio()
  // From a third of the way in, where most songs have got going
  el.src = `/api/rooms/${encodeURIComponent(code)}/preview/${t.id}?offset=${Math.floor(t.duration / 3000)}`
  usePreview.setState({ id: t.id, loading: true })
  engine.setMuted('preview', true)
  el.onplaying = () => usePreview.setState({ loading: false })
  el.onended = stopPreview
  el.onerror = () => {
    stopPreview()
    toast("Couldn't play a preview of that song", 'error')
  }
  el.play().catch(() => stopPreview())
  timer = setTimeout(stopPreview, 31_000)
}
