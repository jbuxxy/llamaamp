import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../lib/api'

// /books/abs/:absId: opens a book from an Audiobookshelf item id (links from other apps,
// e.g. Marquee). Finds the matching book in this library and replaces the URL with its page.
export function AbsBookRedirect() {
  const { absId = '' } = useParams()
  const navigate = useNavigate()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api<{ id: string }>(`/books/by-abs/${encodeURIComponent(absId)}`)
      .then((r) => live && navigate(`/books/${encodeURIComponent(r.id)}`, { replace: true }))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [absId, navigate])
  if (failed) {
    return (
      <div className="p-6 text-center text-sm opacity-70">
        That audiobook isn't in this library. <a className="underline" href="/books">Open the bookshelf</a>
      </div>
    )
  }
  return <div className="p-6 text-center text-sm opacity-70">Opening audiobook…</div>
}
