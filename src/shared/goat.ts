// Name-only jukebox guests: a derpy goat in a dunce cap, drawn fresh from the guest's id. Eyes pointing in opposite
// directions, tongue hanging out the side, and a randomly colored cap. The same id always gives the same goat.
const INK = '#121612'
const FURS = [
  ['#F4F0E4', '#DDD5C2'], // white
  ['#E8D8BC', '#CDB892'], // cream
  ['#C9A77E', '#A98658'], // tan
  ['#A9ADB3', '#878C93'], // gray
  ['#8C6A4F', '#6F513A'], // brown
  ['#5D5A5E', '#464347'], // charcoal
]

/** Small seeded random numbers (mulberry32), seeded by a hash of the id */
function randoms(id: string) {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return () => {
    h = (h + 0x6d2b79f5) | 0
    let t = Math.imul(h ^ (h >>> 15), 1 | h)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function goatSvg(id: string): string {
  const r = randoms(id)
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const [fur, shade] = pick(FURS)
  const hue = Math.floor(r() * 360)
  const cap = `hsl(${hue} 85% 58%)`
  const capDark = `hsl(${hue} 80% 42%)`
  const disc = `hsl(${hue} 30% 13%)`
  const tilt = (6 + r() * 9) * (r() < 0.5 ? -1 : 1)
  // The tongue hangs out one side; the mouth's low corner goes with it
  const flip = r() < 0.5 ? -1 : 1
  const droop = 30 + r() * 16
  // One eye looks up and out, the other down and the opposite way
  const a = pick([-145, -120, -60, -35])
  const eye = (cx: number, cy: number, size: number, deg: number) => {
    const rad = (deg * Math.PI) / 180
    const px = cx + Math.cos(rad) * size * 0.45
    const py = cy + Math.sin(rad) * size * 0.45
    return `<circle cx="${cx}" cy="${cy}" r="${size}" fill="#fff" stroke="${INK}" stroke-width="6"/><rect x="${(px - size * 0.5).toFixed(1)}" y="${(py - size * 0.24).toFixed(1)}" width="${size}" height="${(size * 0.48).toFixed(1)}" rx="${(size * 0.2).toFixed(1)}" fill="${INK}" transform="rotate(${(deg / 4).toFixed(0)} ${px.toFixed(1)} ${py.toFixed(1)})"/>`
  }
  const big = 27 + r() * 4
  const small = 20 + r() * 4
  const leftBig = r() < 0.5
  const horn = (s: number) => `M${128 + s * 26} 92 C${128 + s * 42} 66 ${128 + s * 66} 58 ${128 + s * 84} 72`
  const ear = (s: number) =>
    `<g transform="rotate(${s * 18} ${128 + s * 56} 118)"><ellipse cx="${128 + s * 84}" cy="118" rx="34" ry="15" fill="${fur}" stroke="${INK}" stroke-width="6"/><ellipse cx="${128 + s * 88}" cy="119" rx="20" ry="7" fill="#E9A8A8"/></g>`
  const hornPath = (s: number) => `<path d="${horn(s)}" fill="none" stroke="${INK}" stroke-width="19" stroke-linecap="round"/><path d="${horn(s)}" fill="none" stroke="#D9C28F" stroke-width="9" stroke-linecap="round"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"><clipPath id="d"><circle cx="128" cy="128" r="128"/></clipPath><g clip-path="url(#d)"><rect width="256" height="256" fill="${disc}"/>
${hornPath(-1)}${hornPath(1)}${ear(-1)}${ear(1)}
<path d="M128 214 l-17 -22 h34 z" transform="translate(${flip * -5} 22)" fill="${shade}" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/>
<path d="M128 76 C172 76 188 106 182 146 C178 176 164 212 128 212 C92 212 78 176 74 146 C68 106 84 76 128 76 Z" fill="${fur}" stroke="${INK}" stroke-width="6"/>
<path d="M128 156 C158 156 166 176 160 192 C154 208 142 212 128 212 C114 212 102 208 96 192 C90 176 98 156 128 156 Z" fill="${shade}"/>
<ellipse cx="116" cy="168" rx="4.5" ry="3.5" fill="${INK}"/><ellipse cx="140" cy="168" rx="4.5" ry="3.5" fill="${INK}"/>
<g transform="translate(128 0) scale(${flip} 1) translate(-128 0)">
<path d="M136 190 C146 194 150 ${190 + droop * 0.5} 150 ${190 + droop * 0.75} C150 ${190 + droop + 8} 174 ${190 + droop + 8} 172 ${190 + droop * 0.7} C171 ${190 + droop * 0.4} 164 192 158 186 Z" fill="#F0789A" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/>
<path d="M155 196 L160 ${190 + droop * 0.8}" stroke="#B9405F" stroke-width="3.5" stroke-linecap="round"/>
<path d="M100 182 C116 194 142 196 164 182" fill="none" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>
<path d="M112 188 h13 v13 a3 3 0 0 1 -3 3 h-7 a3 3 0 0 1 -3 -3 z" fill="#FFFBE8" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
</g>
${eye(98, 126 + (leftBig ? 0 : 4), leftBig ? big : small, a)}${eye(158, 126 + (leftBig ? 5 : -2), leftBig ? small : big, a + 180)}
<g transform="rotate(${tilt.toFixed(1)} 128 92)"><path d="M88 94 L128 8 L168 94 C150 104 106 104 88 94 Z" fill="${cap}" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/>
<path d="M88 94 C106 104 150 104 168 94 L163 82 C146 92 110 92 93 82 Z" fill="${capDark}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
<path d="M118 42 h8 c10 0 16 6 16 15 s-6 15 -16 15 h-8 z M126 50 v14 c5 0 8 -2.500 8 -7 s-3 -7 -8 -7 z" fill="#fff" fill-rule="evenodd" stroke="${INK}" stroke-width="2"/></g>
</g></svg>`
}
