import axios from 'axios';
import { UPSTREAM_TIMEOUT_MS } from './http';

// Every price fetch also refreshes these, so popular coins are almost always answered from memory.
export const POPULAR = ['btc', 'eth', 'usdt', 'xrp', 'bnb', 'sol', 'usdc', 'doge', 'ada', 'trx', 'link', 'avax', 'xlm',
  'sui', 'bch', 'hbar', 'ltc', 'dot', 'shib', 'xmr', 'ton', 'uni', 'pepe', 'near', 'apt', 'icp', 'etc', 'atom',
  'fil', 'arb', 'op', 'algo', 'vet', 'aave', 'pol', 'kas', 'render', 'inj', 'stx', 'imx', 'grt', 'dai', 'zec', 'xtz'];
const FRESH_MS = 60_000;
const prices = new Map<string, { usd: number; at: number }>();
let inflight: Promise<void> | undefined;
let batchAt = 0;

function refresh(extra?: string): Promise<void> {
  if (inflight && !extra) return inflight;
  batchAt = Date.now();
  const symbols = [...new Set([...POPULAR, ...(extra ? [extra] : [])])].join(',');
  const run = axios.get(`https://api.coingecko.com/api/v3/simple/price?symbols=${encodeURIComponent(symbols)}&vs_currencies=usd`,
    { timeout: UPSTREAM_TIMEOUT_MS })
    .then(({ data }) => {
      const at = Date.now();
      for (const [symbol, quote] of Object.entries<any>(data ?? {})) {
        const usd = Number(quote?.usd);
        if (usd > 0) prices.set(symbol, { usd, at });
      }
    })
    .catch(() => {})
    .finally(() => { if (inflight === run) inflight = undefined; });
  if (!extra) inflight = run;
  return run;
}

/** Called on every suggest request so prices are already in memory by the time a coin is typed. */
export function warmCryptoPrices() {
  if (Date.now() - batchAt >= FRESH_MS) refresh();
}

/** USD price, served from memory when possible; a stale price is returned at once and refreshed in the background. */
export async function usdPrice(symbol: string): Promise<number | undefined> {
  const key = symbol.toLowerCase();
  const known = POPULAR.includes(key);
  const hit = prices.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.usd;
  const fetching = known ? refresh() : refresh(key);
  if (hit) return hit.usd;
  await fetching;
  return prices.get(key)?.usd;
}

export const resetCryptoPrices = () => { prices.clear(); inflight = undefined; batchAt = 0; };
