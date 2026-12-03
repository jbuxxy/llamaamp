// Versions: one book in several copies (narrations, a full-cast edition) is stacked on the shelf, each copy its own Plex
// album. Copies belong together when their folders name the same book: author, the title's core and its number in the
// series ("…/Book 1 - Harry Potter and the Sorcerer's Stone, Book 1 (Stephen Fry)" and "…/Harry Potter (Full-Cast
// Editions)/Book 1 - Harry Potter and the Sorcerer's Stone (Full-Cast Edition)"), as Llibro and most tools lay a
// library out. A folder's version label and edition notes don't count; neither does a title an edition renamed
// ("Philosopher's Stone"). Without a folder, the album's own title is used the same way.
//
// The front of a stack: the copy this account opened or listened to last, else the first.
import type { Plex, Raw } from './plex'

// ---------- each book's folder, from Plex ----------
const FOLDERS_MS = 5 * 60_000
const folderCache = new Map<string, { at: number; map: Map<string, string>; loading?: Promise<Map<string, string>> }>()

/** Album (book) id -> the folder its first file is in, for a library section. Cached a few minutes. */
export async function bookFolders(plex: Plex, sectionId: string): Promise<Map<string, string>> {
  const hit = folderCache.get(sectionId)
  if (hit && Date.now() - hit.at < FOLDERS_MS) return hit.map
  if (hit?.loading) return hit.map.size ? hit.map : hit.loading
  const loading = (async () => {
    const map = new Map<string, string>()
    for (let start = 0; ; start += 5000) {
      const { items } = await plex.list(10, { start, size: 5000 })
      for (const t of items as Raw[]) {
        const file: string | undefined = t.Media?.[0]?.Part?.[0]?.file
        const album = t.parentRatingKey ? String(t.parentRatingKey) : ''
        if (file && album && !map.has(album)) map.set(album, file.slice(0, file.lastIndexOf('/')))
      }
      if (items.length < 5000) break
    }
    folderCache.set(sectionId, { at: Date.now(), map })
    return map
  })().catch(() => hit?.map ?? new Map<string, string>())
  folderCache.set(sectionId, { at: hit?.at ?? 0, map: hit?.map ?? new Map(), loading })
  return hit?.map.size ? hit.map : loading
}

/** A book's folder, if a shelf load has learnt it already (no Plex call). */
export function cachedFolder(bookId: string): string | undefined {
  for (const { map } of folderCache.values()) {
    const f = map.get(bookId)
    if (f) return f
  }
  return undefined
}

// ---------- the work key ----------
const fold = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

const normSeq = (s: string) => {
  const m = s.match(/\d+(?:\.\d+)?/)
  return m ? String(Number.parseFloat(m[0])) : ''
}

/** "J. R. R. Tolkien" -> "jrr tolkien" */
function authorKey(author: string): string {
  const first = author.split(/,|&|;| and /)[0] ?? ''
  const out: string[] = []
  let initials = false
  for (const w of fold(first.replace(/\([^)]*\)/g, ' ')).split(' ').filter(Boolean)) {
    if (w.length === 1 && initials) out[out.length - 1] += w
    else out.push(w)
    initials = w.length === 1
  }
  return out.join(' ')
}

const VOLUME = /(?:\b(?:vol(?:ume)?|book|bk|part|no|number)\.?\s*|#)(\d+(?:\.\d+)?)\b/g

/** Identifies a book across its editions: author, the title's core (brackets, "Book N" and a leading article dropped)
 *  and its number. '' when there's too little to go on. */
export function workKey(title: string, author: string, seq?: string): string {
  let main = title.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ')
  main = main.split(':')[0] ?? main
  let num = ''
  main = main.replace(VOLUME, (_, n: string) => {
    num ||= normSeq(n)
    return ' '
  })
  const t = fold(main).replace(/^(the|a|an) (?=.)/, '')
  const a = authorKey(author)
  if (!t || !a) return ''
  if (seq && normSeq(seq)) num = normSeq(seq)
  return `a:${a}|t:${t}${num ? `#${num}` : ''}`
}

/** Folders that only split a book into parts, not books themselves */
const PART_DIR = /^(cd|disc|disk|part|vol(ume)?)\s*\d+$/i

/** The work key from a book's folder ('' when its name doesn't say enough). */
export function folderKey(folder: string | undefined, author: string): string {
  if (!folder) return ''
  const parts = folder.split('/').filter(Boolean)
  let leaf = parts.pop() ?? ''
  if (PART_DIR.test(leaf.trim())) leaf = parts.pop() ?? ''
  return workKey(leaf, author)
}

/** A production that is a different listen from a plain narration, named for the shelf: 'Full Cast', 'Dramatized',
 *  'Abridged' (from the title or folder: '(Full-Cast Edition)', 'Harry Potter (Full-Cast Editions)'). */
export function editionName(...texts: (string | undefined)[]): string | undefined {
  const hay = texts.filter(Boolean).join(' ').toLowerCase()
  if (/full[\s-]?cast/.test(hay)) return 'Full Cast'
  if (/dramati[sz](ed|ation)|radio (drama|play)|bbc radio|audio drama/.test(hay)) return 'Dramatized'
  if (/(^|[^n])\babridged\b/.test(hay)) return 'Abridged'
  return undefined
}

/** The version label a copy's folder ends with ('…/Book 1 - The Hobbit (Andy Serkis)' -> 'Andy Serkis'), unless it's
 *  part of the title or an edition note. */
export function folderLabel(folder: string | undefined, title: string): string | undefined {
  const leaf = folder?.split('/').filter(Boolean).pop() ?? ''
  const m = leaf.match(/ \(([^()]+)\)$/)
  if (!m || fold(title).includes(fold(m[1])) || editionName(m[1])) return undefined
  return m[1]
}

/** A title without the version label a copy's album carries ("The Hobbit (Andy Serkis)" -> "The Hobbit", label "Andy
 *  Serkis"), when that label names one of its narrators or is "Version N". */
export function withoutLabel(title: string, narrators: (string | undefined)[]): { title: string; label?: string } {
  const m = title.match(/^(.+?) \(([^()]+)\)$/)
  if (!m) return { title }
  const label = m[2]
  const surname = (s: string) => fold(s).split(' ').pop() ?? ''
  const named = /^version \d+$/i.test(label) || narrators.some((n) => n && (fold(n) === fold(label) || surname(n) === surname(label)))
  // "(Narrated by Stephen Fry)": the narrator is the version's name
  return named ? { title: m[1], label: label.replace(/^narrated by\s+/i, '') } : { title }
}
