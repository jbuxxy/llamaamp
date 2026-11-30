// A book played through to its end: offer the next one in its series, one tap to start it.
import { useEffect, useState } from 'react'
import type { Book } from '@/shared/types'
import { Api } from '../lib/api'
import { useBook } from '../store/book'
import { BOOK_ENDED, usePlayer } from '../store/player'
import { toast } from '../store/toast'
import { BookCover } from './Books'
import { Modal, Spinner } from './ui'

const seq = (b: Book) => Number.parseFloat(b.series?.sequence ?? '')

/** The unfinished book with the lowest number after this one in the same series */
export function nextInSeries(finished: Pick<Book, 'id' | 'series'>, all: Book[]): Book | null {
  const name = finished.series?.name
  if (!name) return null
  const at = Number.parseFloat(finished.series?.sequence ?? '')
  const later = all.filter((b) => b.id !== finished.id && b.series?.name === name && !b.progress?.finished && Number.isFinite(seq(b)) && (!Number.isFinite(at) || seq(b) > at))
  return later.sort((a, b) => seq(a) - seq(b))[0] ?? null
}

export function SeriesNext() {
  const [next, setNext] = useState<Book | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const ended = () => {
      const book = usePlayer.getState().book?.book
      if (!book?.series) return
      Api.books('titleSort')
        .then((r) => setNext(nextInSeries(book, r.items)))
        .catch(() => {})
    }
    window.addEventListener(BOOK_ENDED, ended)
    return () => window.removeEventListener(BOOK_ENDED, ended)
  }, [])
  if (!next) return null
  const start = async () => {
    setBusy(true)
    try {
      useBook.getState().open(await Api.book(next.id))
      setNext(null)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open onClose={() => setNext(null)} className="max-w-md p-6">
      <div className="flex items-center gap-5">
        <BookCover book={next} w={300} className="w-28 shrink-0 rounded-lg" />
        <div className="min-w-0">
          <div className="font-display text-sm text-brand">Next in {next.series?.name}</div>
          <div className="font-display line-clamp-3 text-3xl leading-tight">{next.title}</div>
          <div className="truncate text-fg-3">{next.author}</div>
        </div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={() => setNext(null)} className="touch-lg rounded-full px-5 py-2.5 text-fg-3 hover:text-fg">Not Now</button>
        <button type="button" onClick={() => void start()} disabled={busy} className="touch-lg font-display flex items-center gap-2 rounded-full bg-brand px-7 py-2.5 text-xl text-black disabled:opacity-50">
          {busy && <Spinner className="h-4 w-4 text-black" />} Start It
        </button>
      </div>
    </Modal>
  )
}
