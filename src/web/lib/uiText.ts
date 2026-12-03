// UI text is Title Case, with no emoji: applied once, in toast(), so messages from anywhere (the server's errors too)
// come out the same. Small words stay lowercase unless they start the text or follow a colon; only first letters are
// ever raised, so acronyms (ABS, PC) and names keep their capitals.

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor', 'of', 'on', 'onto', 'or', 'per', 'the', 'to', 'up', 'via', 'vs', 'with'])

/** Emoji and the joiners/variation selectors that build them */
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}‍️]/gu

export function uiText(s: string): string {
  const clean = s.replace(EMOJI, '').replace(/\s{2,}/g, ' ').trim()
  let start = true // the first word, or the first after a colon
  return clean.replace(/\S+/g, (tok) => {
    const first = start
    start = /[:.!?]$/.test(tok)
    // Paths, addresses and the like stay as written
    if (/[/@\\]|:\/\/|^\d/.test(tok)) return tok
    const i = tok.search(/\p{L}/u)
    if (i < 0) return tok
    const word = tok.slice(i).replace(/[^\p{L}'’-].*$/u, '').toLowerCase()
    if (!first && SMALL.has(word)) return tok.slice(0, i) + tok[i].toLowerCase() + tok.slice(i + 1)
    return tok.slice(0, i) + tok[i].toUpperCase() + tok.slice(i + 1)
  })
}
