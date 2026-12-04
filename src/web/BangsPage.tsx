import { useEffect, useMemo, useRef, useState } from 'react'
import { catalogEntries, searchBangs, type BangEntry } from '../bangSearch'

const API_BASE = (import.meta.env.VITE_API_BASE_URL || window.location.origin).replace(/\/$/, '')
const BATCH = 20

type Catalog = { topics: string[]; docs: Array<{ slugs: string[]; usage: string; description: string; topic: string }>; ddg: string[][]; userBangs?: UserBang[] }
type UserBang = { name: string; aliases: string[]; url: string; description: string }

function Thumb({ entry }: { entry: BangEntry }) {
  const [failed, setFailed] = useState(false)
  const letter = entry.trigger.slice(0, 2).toUpperCase()
  return failed || !entry.icon ? (
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-raise text-11px font-bold text-muted">{letter}</span>
  ) : (
    <img src={entry.icon} alt="" loading="lazy" onError={() => setFailed(true)} className="h-9 w-9 shrink-0 rounded-md object-contain" />
  )
}

export default function BangsPage() {
  const params = new URLSearchParams(window.location.search)
  const initialPage = Math.max(1, Number(params.get('page') ?? 1) || 1)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState(() => params.get('q') ?? '')
  const [category, setCategory] = useState('All')
  // Suggestion pages are 10 rows; the page loads through the requested page so
  // arriving from '!list 3' lands among those bangs.
  const [visible, setVisible] = useState(() => Math.max(BATCH, initialPage * 10))
  const inputRef = useRef<HTMLInputElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      fetch(`${API_BASE}/bangs/data`, { signal: controller.signal }).then(r => { if (!r.ok) throw new Error('Bang directory is unavailable right now.'); return r.json() as Promise<Catalog> }),
      fetch(`${API_BASE}/bangs/settings`, { credentials: 'include', signal: controller.signal }).then(r => (r.ok ? r.json() : { bangs: [] })).catch(() => ({ bangs: [] })) as Promise<{ bangs: UserBang[] }>,
    ]).then(([data, settings]) => {
      setCatalog({ ...data, userBangs: settings.bangs } as Catalog)
      if (initialPage > 1) requestAnimationFrame(() => document.getElementById(`bang-row-${(initialPage - 1) * 10}`)?.scrollIntoView({ block: 'start' }))
    })
      .catch(cause => setError(cause instanceof Error ? cause.message : 'Bang directory is unavailable right now.'))
    return () => controller.abort()
  }, [])

  const entries = useMemo<BangEntry[]>(() => {
    if (!catalog) return []
    const base = catalogEntries(catalog.docs, catalog.ddg)
    const mine = (catalog.userBangs ?? []).map((bang): BangEntry => ({
      trigger: bang.name, names: [bang.name, ...bang.aliases], title: `!${bang.name}`,
      name: bang.description || 'Custom bang', description: bang.description || 'Custom bang',
      usage: `!${bang.name} [query]`, destination: bang.url.includes('~QUERYHERE~') ? bang.url.replace('~QUERYHERE~', '%s') : bang.url,
      topic: 'Your bangs', icon: '',
    }))
    return [...mine, ...base]
  }, [catalog])

  const topics = useMemo(() => {
    const list = ['duckduckgo', ...(catalog?.topics ?? [])]
    if (catalog?.userBangs?.length) list.push('Your bangs')
    return list
  }, [catalog])

  const matches = useMemo(() => {
    const scoped = category === 'All' ? entries : entries.filter(entry => entry.topic === category)
    return query.trim() ? searchBangs(query, scoped, 2000) : scoped
  }, [entries, query, category])

  useEffect(() => { setVisible(BATCH) }, [query, category])
  useEffect(() => {
    history.replaceState(null, '', `${window.location.pathname}${query ? `?q=${encodeURIComponent(query)}` : ''}`)
  }, [query])

  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) setVisible(count => Math.min(count + BATCH, matches.length))
    }, { rootMargin: '200px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [matches.length, visible < matches.length])

  const shown = matches.slice(0, visible)

  const pick = (entry: BangEntry) => {
    setQuery(entry.usage ? entry.usage.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim() + ' ' : `!${entry.trigger} `)
    inputRef.current?.focus()
  }

  return (
    <div className="min-h-screen bg-night pb-px font-mono text-sm leading-normal text-sand">
      <a href="#bang-list" className="absolute left-3 z-50 -translate-y-24 rounded bg-mint px-3.5 py-2.5 text-night focus:translate-y-3">Skip to results</a>
      <header className="shell flex items-center gap-2 py-3.5 md:gap-5">
        <a href="/" className="flex items-center gap-2.5 font-bold text-sand no-underline"><img src="/favicon.svg" alt="" className="h-6 w-6" />search.emu.sh</a>
        <nav aria-label="Main navigation" className="ml-auto flex gap-0.5">
          <a href="/" className="rounded-1.5 px-2 py-2 text-muted no-underline hover:bg-raise hover:text-sand md:px-3">search</a>
          <a href="/#bangs" className="rounded-1.5 px-2 py-2 text-muted no-underline hover:bg-raise hover:text-sand md:px-3">settings</a>
        </nav>
      </header>

      <main id="main" className="shell">
        <h1 className="max-w-[26ch] pb-2 pt-5.5 text-26px font-bold leading-tight tracking-tighter md:pt-9 md:text-40px">Every bang, searchable.</h1>
        <p className="pb-4 font-sans text-sm text-muted">Fuzzy-matches names and descriptions. Type <code className="text-ember">!list [query] [page]</code> in the omnibox for the same results inline.</p>

        <form role="search" onSubmit={event => event.preventDefault()} className="overflow-hidden rounded-2.5 border border-line bg-panel shadow-[0_30px_60px_-30px_#000] focus-within:border-[#4b7a74]">
          <div className="flex h-14.5 items-center gap-3 px-4.5">
            <label htmlFor="bang-q" className="whitespace-nowrap font-bold text-ember">bangs ›<span className="sr-only"> search</span></label>
            <input
              ref={inputRef} id="bang-q" type="text" enterKeyHint="search" autoFocus spellCheck={false} autoComplete="off"
              className="h-full min-w-0 flex-1 border-0 bg-transparent text-17px caret-ember outline-none placeholder:text-[#8a9f99]"
              placeholder="fuzzy-search bang names and descriptions…"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            <kbd className="kbd">/</kbd>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line bg-deep px-4.5 py-2.5 text-xs text-muted">
            <span className="mr-1">Category</span>
            {['All', ...topics].map(topic => (
              <button key={topic} type="button" aria-pressed={category === topic}
                onClick={() => setCategory(topic)}
                className={`rounded-1.5 px-2 py-1 ${category === topic ? 'bg-raise text-sand' : 'hover:bg-raise hover:text-sand'}`}>{topic}</button>
            ))}
          </div>

          <div id="bang-list" role="list" aria-label="Bangs" className="scroll-dark divide-y divide-line border-t border-line">
            {error && <p className="px-4.5 py-6 text-danger">{error}</p>}
            {!error && !catalog && <p className="px-4.5 py-6 text-muted">Loading the bang directory…</p>}
            {!error && catalog && shown.map((entry, index) => (
              <div key={`${entry.topic}-${entry.trigger}`} role="listitem" id={`bang-row-${index}`}>
                <button type="button" onClick={() => pick(entry)}
                  className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4.5 py-2.5 text-left hover:bg-raise">
                  <Thumb entry={entry} />
                  <span className="min-w-0">
                    <span className="block truncate font-bold">{entry.title} <span className="font-normal text-muted">{entry.name}</span></span>
                    <span className="block truncate text-xs text-muted">
                      {entry.destination ? <span className="break-anywhere">{entry.destination}</span> : entry.usage}
                    </span>
                  </span>
                  <span className={`truncate text-xs ${entry.topic === 'duckduckgo' ? 'text-blue' : entry.topic === 'Your bangs' ? 'text-mint' : 'text-ember'}`}>{entry.topic}</span>
                </button>
              </div>
            ))}
            {!error && catalog && shown.length === 0 && <p className="px-4.5 py-6 text-muted">No bangs match “{query.trim()}”. Loosen the spelling — fuzzy matching allows 1–2 edits for longer words.</p>}
            {visible < matches.length && <div ref={sentinelRef} className="px-4.5 py-4 text-xs text-muted">Loading more…</div>}
            {!error && catalog && visible >= matches.length && matches.length > 0 && (
              <p className="px-4.5 py-4 text-xs text-muted">{matches.length.toLocaleString()} bang{matches.length === 1 ? '' : 's'}{category === 'All' ? '' : ` in ${category}`}{query.trim() ? ` matching “${query.trim()}”` : ''}</p>
            )}
          </div>
        </form>
      </main>

      <footer className="mt-20 border-t border-line p-6 text-center font-sans text-13px leading-relaxed text-muted">
        DuckDuckGo bangs open through duckduckgo.com; emu bangs run on search.emu.sh.
      </footer>
    </div>
  )
}
