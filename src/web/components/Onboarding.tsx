// First-visit walkthrough: what LlamaAmp is, how to install it as an app on
import { Wordmark } from './Wordmark'
// this exact device, and how sharing songs into a room works.
import { ArrowRight, Car, Check, Download, MoreVertical, Plus, Radio, Share, Share2, SquarePlus } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { isStandalone } from '../lib/hooks'
import { isTesla } from '../lib/format'
import { useSettings } from '../store/settings'
import { cx, JukeboxIcon } from './ui'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}
let deferred: BeforeInstallPromptEvent | null = null
const listeners = new Set<() => void>()
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  deferred = e as BeforeInstallPromptEvent
  for (const l of listeners) l()
})
window.addEventListener('appinstalled', () => {
  deferred = null
  for (const l of listeners) l()
})

type Platform = 'ios-safari' | 'ios-other' | 'android' | 'desktop-chromium' | 'mac-safari' | 'firefox' | 'tesla'

function detectPlatform(): Platform {
  const ua = navigator.userAgent
  if (isTesla()) return 'tesla'
  const iOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (iOS) return /CriOS|FxiOS|EdgiOS/.test(ua) ? 'ios-other' : 'ios-safari'
  if (/Android/i.test(ua)) return 'android'
  if (/Firefox\//.test(ua)) return 'firefox'
  if (/Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return 'mac-safari'
  return 'desktop-chromium'
}

function useInstallPrompt() {
  const [, force] = useState(0)
  useEffect(() => {
    const l = () => force((n) => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return deferred
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="font-display grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand text-base text-black">{n}</span>
      <span className="pt-0.5 text-fg-2">{children}</span>
    </li>
  )
}

const Key = ({ children }: { children: ReactNode }) => (
  <span className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-line bg-elevated px-1.5 py-0.5 align-middle text-sm text-fg">{children}</span>
)

function InstallSteps({ platform }: { platform: Platform }) {
  const prompt = useInstallPrompt()
  const [installed, setInstalled] = useState(isStandalone())
  if (installed) {
    return (
      <p className="flex items-center gap-2 text-brand">
        <Check className="h-5 w-5" /> Installed — you're running LlamaAmp as an app.
      </p>
    )
  }
  const oneTap = prompt && (
    <button
      type="button"
      onClick={async () => {
        await prompt.prompt()
        const r = await prompt.userChoice
        if (r.outcome === 'accepted') setInstalled(true)
      }}
      className="touch-lg font-display mb-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-brand py-4 text-2xl text-black active:scale-[0.98]"
    >
      <Download className="h-6 w-6" /> Install LlamaAmp
    </button>
  )
  switch (platform) {
    case 'ios-safari':
      return (
        <ol className="space-y-3">
          <Step n={1}>Tap <Key><Share className="h-4 w-4" /> Share</Key> in Safari's toolbar (bottom of the screen, or top-right on iPad).</Step>
          <Step n={2}>Scroll down and tap <Key><SquarePlus className="h-4 w-4" /> Add to Home Screen</Key>.</Step>
          <Step n={3}>Tap <Key>Add</Key>. Open LlamaAmp from your Home Screen — it runs full-screen with lock-screen controls.</Step>
        </ol>
      )
    case 'ios-other':
      return (
        <ol className="space-y-3">
          <Step n={1}>Tap <Key><Share className="h-4 w-4" /> Share</Key> in this browser's menu.</Step>
          <Step n={2}>Choose <Key><SquarePlus className="h-4 w-4" /> Add to Home Screen</Key>. Don't see it? Open <b>{location.host}</b> in Safari and do the same there.</Step>
        </ol>
      )
    case 'android':
      return (
        <>
          {oneTap}
          <ol className="space-y-3">
            <Step n={1}>{prompt ? 'Or open' : 'Open'} Chrome's <Key><MoreVertical className="h-4 w-4" /></Key> menu.</Step>
            <Step n={2}>Tap <Key><Download className="h-4 w-4" /> Install app</Key> (or <Key>Add to Home screen</Key>).</Step>
            <Step n={3}>LlamaAmp then appears in your apps — and in the Share menu of Spotify, YouTube Music and friends.</Step>
          </ol>
        </>
      )
    case 'desktop-chromium':
      return (
        <>
          {oneTap}
          <ol className="space-y-3">
            <Step n={1}>Click the <Key><Download className="h-4 w-4" /> Install</Key> icon at the right end of the address bar.</Step>
            <Step n={2}>Or use the browser menu → <Key>Cast, save and share</Key> → <Key>Install page as app</Key>.</Step>
          </ol>
        </>
      )
    case 'mac-safari':
      return (
        <ol className="space-y-3">
          <Step n={1}>In the menu bar choose <Key>File</Key> → <Key><Plus className="h-4 w-4" /> Add to Dock…</Key></Step>
          <Step n={2}>Click <Key>Add</Key>. LlamaAmp opens from the Dock in its own window.</Step>
        </ol>
      )
    case 'firefox':
      return (
        <ol className="space-y-3">
          <Step n={1}>Firefox on desktop can't install web apps. Bookmark this page, or open it in Chrome, Edge or Safari to install it.</Step>
        </ol>
      )
    case 'tesla':
      return (
        <ol className="space-y-3">
          <Step n={1}>The Tesla browser can't install apps — tap <Key>☆</Key> to bookmark <b>{location.host}</b> so it's one tap away.</Step>
          <Step n={2}>Parked: expand the browser to full screen for the full player, library and EQ.</Step>
          <Step n={3}>Driving: leave the browser windowed — LlamaAmp switches to the big-button <b>Drive</b> layout automatically.</Step>
        </ol>
      )
  }
}

// Not for an installed app, or for someone who just scanned into a jukebox room
export const walkthroughDue = (onboarded: boolean) => !onboarded && !isStandalone() && !location.pathname.startsWith('/room/')

export function Onboarding({ force = false, onDone }: { force?: boolean; onDone?: () => void }) {
  const onboarded = useSettings((s) => s.onboarded)
  const set = useSettings((s) => s.set)
  const platform = detectPlatform()
  const mobile = platform === 'ios-safari' || platform === 'ios-other' || platform === 'android'
  const [step, setStep] = useState(0)
  const open = force || walkthroughDue(onboarded)

  const finish = () => {
    set({ onboarded: true })
    setStep(0)
    onDone?.()
  }

  const steps: { title: string; body: ReactNode }[] = [
    {
      title: 'Welcome to LlamaAmp',
      body: (
        <div className="space-y-4">
          <p className="text-fg-2">The DJ Llama player for your Plex music.</p>
          <ul className="space-y-3">
            <li className="flex gap-3"><Radio className="h-6 w-6 shrink-0 text-brand" /><span><b>Gapless & crossfade</b> playback, EQ, and DJ mode built on Plex Sonic Analysis.</span></li>
            <li className="flex gap-3"><JukeboxIcon className="h-6 w-6 shrink-0 text-brand" /><span><b>Jukebox rooms</b> — friends add and upvote songs from their phones.</span></li>
            <li className="flex gap-3"><Car className="h-6 w-6 shrink-0 text-brand" /><span><b>Tesla-ready</b> — a drive layout and ambient glow that matches your cabin lights.</span></li>
          </ul>
        </div>
      ),
    },
    {
      title: platform === 'tesla' ? 'Set Up in Your Tesla' : 'Install It as an App',
      body: (
        <div className="space-y-4">
          {platform !== 'tesla' && <p className="text-fg-2">Installed, LlamaAmp opens full-screen, keeps playing in the background, and works with your lock screen and headphone controls.</p>}
          <InstallSteps platform={platform} />
        </div>
      ),
    },
    ...(mobile
      ? [
          {
            title: 'Send Songs to the Jukebox',
            body: (
              <div className="space-y-4 text-fg-2">
                <p>Someone hosting a room? Scan the QR code on their screen, or open <b>Rooms</b> and tap the room.</p>
                {platform === 'android' ? (
                  <p className="flex gap-3"><Share2 className="h-6 w-6 shrink-0 text-brand" /><span>Once installed, share any song from Spotify, YouTube Music or Apple Music and pick <b>LlamaAmp</b> — it finds the song in the library and queues it.</span></p>
                ) : (
                  <p className="flex gap-3"><Share2 className="h-6 w-6 shrink-0 text-brand" /><span>Found a song in Spotify, YouTube Music or Apple Music? Tap <b>Share → Copy Link</b>, then paste it into the room's search box — LlamaAmp finds it in the library.</span></p>
                )}
              </div>
            ),
          },
        ]
      : []),
  ]
  const last = step === steps.length - 1
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[95] grid place-items-end bg-black/70 backdrop-blur-sm sm:place-items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div
            initial={{ y: 60, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 32 }}
            className="safe-b relative w-full max-w-lg rounded-t-3xl border border-line bg-surface p-6 shadow-2xl sm:rounded-3xl"
          >
            <div className="mb-5 flex items-center justify-between">
              <Wordmark className="text-2xl" />
              <button type="button" onClick={finish} className="text-sm text-fg-3 hover:text-fg">
                Skip
              </button>
            </div>
            <AnimatePresence mode="wait">
              <motion.div key={step} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.18 }}>
                <h2 className="font-display mb-4 text-4xl">{steps[step].title}</h2>
                <div className="min-h-[220px]">{steps[step].body}</div>
              </motion.div>
            </AnimatePresence>
            <div className="mt-6 flex items-center justify-between">
              <div className="flex gap-1.5">
                {steps.map((s, i) => (
                  <span key={s.title} className={cx('h-1.5 rounded-full transition-all', i === step ? 'w-6 bg-brand' : 'w-1.5 bg-line')} />
                ))}
              </div>
              <button
                type="button"
                onClick={() => (last ? finish() : setStep(step + 1))}
                className="touch-lg font-display flex items-center gap-2 rounded-full bg-fg px-6 py-3 text-xl text-canvas active:scale-95"
              >
                {last ? "Let's go" : 'Next'} <ArrowRight className="h-5 w-5" />
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
