/**
 * Remembers how a query's recommendations actually rendered, so a repeat query — or an
 * example starter — paints exactly the same way before the network answers.
 * Backed by localStorage; storage is optional so this stays importable under node tests.
 */

export type SuggestionDetail = {
  a?: string
  i?: string
  t?: string
  dc?: string
  entityInfo?: string
  template?: string
  website?: string
  category?: string | string[]
}

export type Suggestion = {
  suggestion: string
  suggestType?: string | string[]
  suggestSubtypes?: Array<string | number>
  suggestDetail?: SuggestionDetail
}

/** The rendered appearance of one palette row. */
export type Appearance = {
  suggestion: string
  tag: string
  tone: string
  title: string
  sub: string
  detail?: SuggestionDetail
}

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void }
type Entry = { at: number; rows: Appearance[] }
type Store = Record<string, Entry>

const KEY = 'emu:suggestion-appearance:v1'
const MAX_QUERIES = 200

let injected: StorageLike | null | undefined
/** Test seam: inject a storage implementation (or null) without a browser. */
export function useStorage(store: StorageLike | null): void {
  injected = store
}

function storage(): StorageLike | null {
  if (injected !== undefined) return injected
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function read(): Store {
  const raw = storage()?.getItem(KEY)
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Store) : {}
  } catch {
    return {}
  }
}

function save(store: Store): void {
  try {
    storage()?.setItem(KEY, JSON.stringify(store))
  } catch {
    // Quota exceeded or storage disabled; the cache is best-effort.
  }
}

export function readAppearances(query: string): Appearance[] | null {
  const entry = read()[query]
  return entry && Array.isArray(entry.rows) ? entry.rows : null
}

export function writeAppearances(query: string, rows: Appearance[]): void {
  if (!query || rows.length === 0) return
  const store = read()
  store[query] = { at: Date.now(), rows }
  const keys = Object.keys(store)
  if (keys.length > MAX_QUERIES) {
    keys.sort((a, b) => store[a].at - store[b].at)
    for (const key of keys.slice(0, keys.length - MAX_QUERIES)) delete store[key]
  }
  save(store)
}
