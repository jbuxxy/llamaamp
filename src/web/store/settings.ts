import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const

//                       32  64 125 250 500  1k  2k  4k  8k 16k
export const EQ_PRESET_GROUPS: { group: string; presets: Record<string, number[]> }[] = [
  {
    group: 'Basics',
    presets: {
      Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
  },
  {
    group: 'Genres',
    presets: {
      Rock: [4.5, 3.5, 2, -1, -2, -0.5, 1.5, 3, 3.5, 3.5],
      Pop: [-1, 1, 3, 4, 3, 0.5, -1, -1, 0.5, 1.5],
      Electronic: [5, 4.5, 2, 0, -1.5, 0.5, 1, 2.5, 4, 4.5],
      'Hip-Hop': [5.5, 5, 2.5, 1, -1, -1, 1, 0.5, 1.5, 2.5],
      Jazz: [3, 2, 1, 1.5, -1.5, -1.5, 0, 1.5, 2.5, 3],
      Classical: [3.5, 2.5, 1.5, 0.5, -1, -1, 0, 1.5, 2.5, 3],
      Acoustic: [3, 2.5, 1.5, 0.5, 1, 1, 2, 2.5, 2, 1.5],
    },
  },
  {
    group: 'Fixes',
    presets: {
      'Bass Boost': [6, 5, 3.5, 1.5, 0, 0, 0, 0, 0, 0],
      'Bass Cut': [-6, -5, -3.5, -1.5, 0, 0, 0, 0, 0, 0],
      Treble: [0, 0, 0, 0, 0, 0.5, 2, 3.5, 5, 6],
      'Vocal / Podcast': [-3, -2, -1, 1, 3, 4, 3.5, 2, 0, -1],
      'Late Night': [5, 4, 2, 0, -1, -1, 0, 2, 3.5, 4],
      'Small Speaker': [-4, -2, 1, 2.5, 2, 1, 1, 2, 1, 0],
      'Car Cabin': [2.5, 2, 0.5, -1, -1.5, 0, 1, 2, 2.5, 2],
    },
  },
]
export const EQ_PRESETS: Record<string, number[]> = Object.assign({}, ...EQ_PRESET_GROUPS.map((g) => g.presets))

export const CAR_PRESETS = [
  { key: 'ice', label: 'Ice Blue', hex: '#38BDF8' },
  { key: 'red', label: 'Deep Red', hex: '#E11D48' },
  { key: 'amber', label: 'Warm Amber', hex: '#FDE047' },
  { key: 'purple', label: 'Neon Purple', hex: '#A855F7' },
  { key: 'white', label: 'Pure White', hex: '#F8FAFC' },
  { key: 'green', label: 'Grass Green', hex: '#22C55E' },
] as const

export type AmbientMode = 'art' | 'car'
export type AmbientStyle = 'edge' | 'lava' | 'aurora'
export type Normalization = 'off' | 'track' | 'album'
export type Theme = 'system' | 'dark' | 'light'
export type LayoutPref = 'auto' | 'desktop' | 'drive'

interface Settings {
  volume: number
  crossfade: number
  /** Fit each crossfade to the songs: over a fade-out, briefly at a hard ending, none within an album */
  smartFade: boolean
  normalization: Normalization
  eqEnabled: boolean
  eq: number[]
  eqPreset: string
  ambientOn: boolean
  ambientMode: AmbientMode
  /** Edge Glow (corner washes, and the border pulse in Drive), Lava Lamp or Aurora */
  ambientStyle: AmbientStyle
  /** Seconds the beat pulse runs behind the music */
  beatOffset: number
  /** How bright the glow is, 0.1 to 1 */
  ambientLevel: number
  /** The glow's color in car mode: a swatch or anything off the color slider */
  carHex: string
  roomName: string
  lastRoom: string | null
  hostedRoom: string | null
  theme: Theme
  layout: LayoutPref
  onboarded: boolean
  /** default audiobook speed, and per-book overrides */
  bookSpeed: number
  bookSpeeds: Record<string, number>
  skipBack: number
  skipForward: number
  /** Audiobooks: even out narration and lift it over road noise */
  voiceBoost: boolean
  /** How loud Voice Boost is, as a multiple of its normal level */
  voiceBoostLevel: number
  /** DJ Llama corner overlay while music plays */
  djOverlay: boolean
  /** Tesla: the media card and a solid light color follow each cover, or the lights pulse to the music. The car can't do both. */
  carDisplay: 'art' | 'lights'
  /** Drive llama size and bass bounce, as multiples of the defaults */
  llamaSize: number
  llamaBounce: number
  /** stop the phone/car screen from sleeping */
  keepAwake: 'always' | 'playing' | 'off'
  /** user-saved EQ curves */
  customEq: Record<string, number[]>
  /** visualizer look (tap the bars to cycle) */
  vizStyle: VizStyle
  set: (p: Partial<Omit<Settings, 'set'>>) => void
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      volume: 0.85,
      crossfade: 6,
      smartFade: true,
      normalization: 'track',
      eqEnabled: false,
      eq: [...EQ_PRESETS.Flat],
      eqPreset: 'Flat',
      voiceBoost: false,
      voiceBoostLevel: 1,
      ambientOn: true,
      ambientMode: 'art',
      ambientStyle: 'edge',
      beatOffset: 0,
      ambientLevel: 1,
      carHex: CAR_PRESETS[0].hex,
      roomName: '',
      lastRoom: null,
      hostedRoom: null,
      theme: 'system',
      layout: 'auto',
      onboarded: false,
      bookSpeed: 1,
      bookSpeeds: {},
      skipBack: 15,
      skipForward: 30,
      djOverlay: true,
      carDisplay: 'art',
      llamaSize: 1,
      llamaBounce: 1,
      keepAwake: 'always',
      customEq: {},
      vizStyle: 'bars',
      set: (p) => set(p),
    }),
    { name: 'llamaamp-settings' },
  ),
)

export type VizStyle = 'bars' | 'peaks' | 'led' | 'wave'
export const VIZ_STYLES: { key: VizStyle; label: string }[] = [
  { key: 'bars', label: 'Bars' },
  { key: 'peaks', label: 'Peaks' },
  { key: 'led', label: 'LED Meter' },
  { key: 'wave', label: 'Wave' },
]

export const hexToRgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Playback speed for a book: this device's per-book choice, else the speed saved with its progress, else the default. */
export function bookSpeedFor(bookId: string, saved?: number): number {
  const s = useSettings.getState()
  return s.bookSpeeds[bookId] ?? saved ?? s.bookSpeed
}

// LED mode was removed: saved settings that still say 'led' fall back to album art
if ((useSettings.getState().ambientMode as string) === 'led') useSettings.setState({ ambientMode: 'art' })

// The color used to be stored as a preset's key: keep the one you picked
const oldPreset = CAR_PRESETS.find((p) => p.key === (useSettings.getState() as unknown as { carPreset?: string }).carPreset)
if (oldPreset) useSettings.setState({ carHex: oldPreset.hex, carPreset: undefined } as never)
