// Fuzzy title/artist matching used by the Web Share Target flow: a share from
// Spotify / YouTube Music / Apple Music arrives as loose text ("Song by Artist",
// "Artist - Song (Official Video)") and has to be matched against Plex tracks.

const NOISE = [
  /\((?:[^)]*\b(?:feat|ft|with|remaster(?:ed)?|live|version|edit|mix|mono|stereo|deluxe|bonus|official|video|audio|lyrics?|visuali[sz]er|explicit|clean)\b[^)]*)\)/gi,
  /\[(?:[^\]]*)\]/g,
  /\s-\s(?:\d{4}\s)?remaster(?:ed)?(?:\s\d{4})?.*$/i,
  /\s-\s(?:single|radio|album)\s(?:version|edit)$/i,
  /\b(?:feat|ft)\.?\s.+$/i,
  /\bofficial\s(?:music\s)?(?:video|audio)\b/gi,
  /\s-\stopic$/i,
]

export function normalize(s: string): string {
  let out = s.normalize('NFKD').replace(/[̀-ͯ]/g, '')
  for (const re of NOISE) out = out.replace(re, ' ')
  return out
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[‘’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(?:the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>()
  const t = s.replace(/\s/g, '')
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2)
    m.set(g, (m.get(g) ?? 0) + 1)
  }
  return m
}

/** Sørensen–Dice coefficient over character bigrams (0..1). */
export function dice(a: string, b: string): number {
  const na = normalize(a)
  const nb = normalize(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length < 2 || nb.length < 2) return 0
  const A = bigrams(na)
  const B = bigrams(nb)
  let inter = 0
  let total = 0
  for (const [, v] of A) total += v
  for (const [, v] of B) total += v
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0)
  return (2 * inter) / total
}

/** Fraction of `needle`'s words that appear in `hay` (0..1). */
export function containment(needle: string, hay: string): number {
  const n = normalize(needle).split(' ').filter(Boolean)
  if (n.length === 0) return 0
  const h = new Set(normalize(hay).split(' '))
  return n.filter((w) => h.has(w)).length / n.length
}
