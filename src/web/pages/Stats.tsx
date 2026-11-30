import { BarChart3, Headphones, Music2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { fmtHours } from '../lib/format'
import { Cover, ErrorNote, Loading, SectionTitle } from '../components/ui'
import { Api } from '../lib/api'
import { useAsync } from '../lib/hooks'

export function StatsPage() {
  const music = useAsync(() => Api.stats(), [])
  const books = useAsync(() => Api.bookStats().catch(() => null), [])
  if (music.loading) return <Loading />
  if (music.error || !music.data) return <ErrorNote message={music.error ?? 'No stats'} retry={music.reload} />
  const m = music.data.music
  const maxArtist = Math.max(1, ...m.topArtists.map((a) => a.plays))
  return (
    <div className="mx-auto max-w-4xl space-y-10 pb-10">
      <h1 className="font-display flex items-center gap-3 text-5xl">
        <BarChart3 className="h-9 w-9 text-brand" /> Your Listening
      </h1>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile icon={<Music2 className="h-4 w-4" />} label="Music This Week" value={fmtHours(m.weekMs)} />
        <Tile icon={<Music2 className="h-4 w-4" />} label="Songs Played" value={m.totalPlays.toLocaleString()} />
        <Tile icon={<Headphones className="h-4 w-4" />} label="Books This Week" value={books.data ? fmtHours(books.data.weekMs) : '—'} />
        <Tile icon={<Headphones className="h-4 w-4" />} label="Books Finished" value={String(books.data?.finished ?? 0)} />
      </div>
      {m.topArtists.length > 0 && (
        <section>
          <SectionTitle>Top Artists · 30 Days</SectionTitle>
          <div className="space-y-2">
            {m.topArtists.map((a) => (
              <Link key={a.artist} to={a.artistId ? `/artists/${a.artistId}` : '#'} className="flex items-center gap-3">
                <Cover thumb={a.thumb ?? undefined} size={96} className="h-10 w-10 rounded-full" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{a.artist}</div>
                  <div className="mt-1 h-1.5 rounded-full bg-line">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${(a.plays / maxArtist) * 100}%` }} />
                  </div>
                </div>
                <span className="w-12 text-right text-sm tabular-nums text-fg-3">{a.plays}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
      {m.recent.length > 0 && (
        <section>
          <SectionTitle>Recently Played</SectionTitle>
          <div className="flex flex-col">
            {m.recent.map((t, i) => (
              <div key={`${t.id}-${i}`} className="flex items-center gap-3 rounded-xl px-2 py-2">
                <Cover thumb={t.thumb ?? undefined} size={80} className="h-10 w-10 rounded" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{t.title}</div>
                  <div className="truncate text-xs text-fg-3">
                    {t.artist}
                    {t.requestedBy ? ` · requested by ${t.requestedBy}` : ''}
                  </div>
                </div>
                <span className="text-xs text-fg-3">{new Date(t.playedAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {!m.totalPlays && <p className="text-fg-3">Play some music — your stats build up as you listen.</p>}
    </div>
  )
}

function Tile({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface/80 p-4">
      <div className="flex items-center gap-1.5 text-xs text-fg-3">
        {icon} {label}
      </div>
      <div className="font-display mt-1 text-4xl">{value}</div>
    </div>
  )
}
