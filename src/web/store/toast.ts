import { create } from 'zustand'
import { uiText } from '../lib/uiText'

export interface ToastAction {
  label: string
  run: () => void
}

export interface Toast {
  id: number
  message: string
  kind: 'info' | 'success' | 'error'
  action?: ToastAction
}
interface ToastStore {
  toasts: Toast[]
  push: (message: string, kind?: Toast['kind'], action?: ToastAction) => void
  dismiss: (id: number) => void
}
let n = 0
export const useToasts = create<ToastStore>((set, get) => ({
  toasts: [],
  push: (raw, kind = 'info', action) => {
    // Title Case and no emoji, whoever wrote it (server errors included): see uiText
    const message = uiText(raw)
    if (action) action = { ...action, label: uiText(action.label) }
    if (get().toasts.some((t) => t.message === message)) return // same error from two paths (e.g. REST + socket)
    const id = ++n
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, kind, action }] }))
    setTimeout(() => get().dismiss(id), action ? 6000 : 3800)
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))
export const toast = (m: string, k?: Toast['kind'], action?: ToastAction) => useToasts.getState().push(m, k, action)
