/**
 * Fuzzy bang search shared by the /suggest '!list' handler and the /bangs page.
 * Kept dependency-free so the frontend can bundle it without pulling in axios.
 */

export interface BangEntry {
  trigger: string;
  /** Human name: 'YouTube' or the bang description. */
  name: string;
  /** trigger + aliases, matched case-insensitively */
  names: string[];
  title: string;
  description: string;
  /** Destination template with %s where the query goes (DuckDuckGo bangs). */
  destination?: string;
  /** Invocation syntax (custom bangs). */
  usage?: string;
  topic: string;
  icon: string;
}

/** Per-word edit budget: 0 for 1–2 letters, 1 for 3–5, 2 beyond. */
export function editLimit(word: string): number {
  if (word.length <= 2) return 0;
  if (word.length <= 5) return 1;
  return 2;
}

/** Bounded Levenshtein distance check with an early row-minimum bail-out. */
export function levenshteinWithin(a: string, b: string, limit: number): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > limit) return false;
  let prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      row[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > limit) return false;
    prev = row;
  }
  return prev[b.length] <= limit;
}

/** A query word hits a target word when it is a prefix or within its edit budget. */
export function wordMatches(queryWord: string, target: string): boolean {
  const w = queryWord.toLowerCase();
  const t = target.toLowerCase();
  return t.startsWith(w) || levenshteinWithin(w, t, editLimit(w));
}

interface IndexedEntry extends BangEntry {
  nameWords: string[];
  descriptionWords: string[];
}

/** Words of an entry that each query word is matched against. */
const index = (entry: BangEntry): IndexedEntry => ({
  ...entry,
  nameWords: entry.names.flatMap((n) => n.toLowerCase().split(/[^a-z0-9]+/)).filter(Boolean),
  descriptionWords: entry.description.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean),
});

const indexCache = new WeakMap<BangEntry, IndexedEntry>();
const indexOf = (entry: BangEntry): IndexedEntry => {
  let indexed = indexCache.get(entry);
  if (!indexed) { indexed = index(entry); indexCache.set(entry, indexed); }
  return indexed;
};

/**
 * Every query word must hit the bang's name or description words. Name matches
 * rank above description matches, then by total edit cost and trigger length.
 */
export function searchBangs(query: string, entries: BangEntry[], limit = 60): BangEntry[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const results: Array<{ entry: IndexedEntry; nameHits: number; cost: number }> = [];
  for (const raw of entries) {
    const entry = indexOf(raw);
    let nameHits = 0;
    let cost = 0;
    let ok = true;
    for (const word of words) {
      let inName = entry.nameWords.some((t) => wordMatches(word, t));
      if (!inName && !entry.descriptionWords.some((t) => wordMatches(word, t))) { ok = false; break; }
      if (inName) {
        nameHits++;
      } else {
        const best = Math.min(...entry.descriptionWords
          .filter((t) => t.startsWith(word) || levenshteinWithin(word, t, editLimit(word)))
          .map((t) => (t.startsWith(word) ? 0 : levenshteinSimple(word, t))));
        cost += best;
      }
    }
    if (!ok) continue;
    results.push({ entry, nameHits, cost: nameHits ? 0 : cost });
  }
  results.sort((a, b) =>
    b.nameHits - a.nameHits ||
    a.cost - b.cost ||
    a.entry.trigger.length - b.entry.trigger.length ||
    a.entry.trigger.localeCompare(b.entry.trigger));
  return results.slice(0, limit).map(({ entry }) => stripIndex(entry));
}

function levenshteinSimple(a: string, b: string): number {
  let prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

function stripIndex(entry: IndexedEntry): BangEntry {
  const { nameWords, descriptionWords, ...rest } = entry;
  void nameWords; void descriptionWords;
  return rest;
}

/** Build the searchable entries for a /bangs/data payload (shared by page and server). */
export function catalogEntries(
  docs: Array<{ slugs: string[]; usage: string; description: string; topic: string }>,
  ddg: string[][],
): BangEntry[] {
  const docEntries = docs.map((doc) => ({
    trigger: doc.slugs[0],
    names: doc.slugs,
    title: `!${doc.slugs[0]}`,
    name: doc.description,
    description: doc.description,
    usage: doc.usage,
    topic: doc.topic,
    icon: `/icon/bang/${topicIcon(doc.topic)}.svg`,
  }));
  const ddgEntries = (ddg as string[][]).map(([trigger, name, domain]) => ({
    trigger,
    names: [trigger, name],
    title: `!${trigger}`,
    name,
    description: `${name} — ${domain}`,
    destination: `https://${domain}/?q=%s`,
    topic: 'duckduckgo',
    icon: `https://icons.duckduckgo.com/ip3/${domain}.ico`,
  }));
  return [...docEntries, ...ddgEntries];
}

export function topicIcon(topic: string): string {
  const slugs: Record<string, string> = {
    Networking: 'network',
    Text: 'text',
    'Encoding & Hashing': 'hash',
    Colors: 'color',
    'Dev & Paste': 'dev',
    'Finance & Shopping': 'finance',
    'Math & Stats': 'math',
    Health: 'health',
    'Dates & Time': 'date',
    Travel: 'travel',
    Random: 'random',
    'Lookups & Sites': 'lookup',
    Orders: 'order',
    Search: 'search',
  };
  return slugs[topic] ?? 'search';
}
