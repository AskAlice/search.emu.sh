// Snapshot DuckDuckGo's bang list so bang suggestions never wait on DuckDuckGo.
// Runs before every Vercel build (vercel-build); on failure the committed snapshot is kept.
// Rows are [trigger, name, domain], most used first.
import { writeFileSync } from 'node:fs';

const res = await fetch('https://duckduckgo.com/bang.js', { signal: AbortSignal.timeout(15_000) });
if (!res.ok) throw new Error(`bang.js: HTTP ${res.status}`);
const bangs = await res.json();
if (!Array.isArray(bangs) || bangs.length < 5000) throw new Error(`bang.js: unexpected payload (${bangs?.length} rows)`);
const rows = bangs
  .filter(b => typeof b.t === 'string' && typeof b.d === 'string')
  .sort((a, b) => (b.r || 0) - (a.r || 0))
  .map(b => [b.t.toLowerCase(), b.s || '', b.d]);
writeFileSync(new URL('../src/suggestions/ddg-bangs.json', import.meta.url), JSON.stringify(rows));
console.log(`ddg-bangs.json: ${rows.length} bangs`);
