// Share the app: the phone's own share sheet where there is one; elsewhere (the car, desktops)
// a QR code to scan with a phone, plus the link to copy.
import { Copy, Share2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from '../store/toast'
import { QrCode } from './Room'
import { Modal } from './ui'

const appUrl = () => `${location.origin}/`

export function ShareAppButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)
  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'LlamaAmp', text: 'Music from our Plex, anywhere (even in the car)', url: appUrl() })
        return
      } catch (e) {
        if ((e as Error).name === 'AbortError') return // they closed the share sheet
      }
    }
    setOpen(true)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(appUrl())
      toast('Link copied', 'success')
    } catch {
      toast("Couldn't copy here; scan the code instead", 'info')
    }
  }
  return (
    <>
      <button type="button" onClick={() => void share()} className={className ?? 'touch-lg flex w-full items-center justify-center gap-2 rounded-2xl border border-line px-4 py-3 text-fg-2 hover:border-brand/50 hover:text-fg'}>
        <Share2 className="h-4 w-4" /> Share App
      </button>
      <Modal open={open} onClose={() => setOpen(false)} className="max-w-xs text-center">
        <div className="font-display text-2xl">Share LlamaAmp</div>
        <p className="mt-1 text-sm text-fg-3">Scan with a phone camera to open it.</p>
        <QrCode text={appUrl()} className="mx-auto mt-4" />
        <div className="mt-3 truncate text-sm text-fg-2">{appUrl().replace(/^https?:\/\//, '').replace(/\/$/, '')}</div>
        <button type="button" onClick={() => void copy()} className="touch-lg mx-auto mt-4 flex items-center gap-2 rounded-full border border-line px-5 py-2 text-sm text-fg-2 hover:border-brand/50 hover:text-fg">
          <Copy className="h-4 w-4" /> Copy Link
        </button>
      </Modal>
    </>
  )
}
