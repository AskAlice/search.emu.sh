import axios from 'axios';
import { recordCacheLookup } from '../telemetry';
import { UPSTREAM_TIMEOUT_MS } from './http';

// Popular coins kept for reference; Coinbase exchange-rates returns ~500+ symbols in a single fast call.
export const POPULAR = ['btc', 'eth', 'usdt', 'xrp', 'bnb', 'sol', 'usdc', 'doge', 'ada', 'trx', 'link', 'avax', 'xlm',
  'sui', 'bch', 'hbar', 'ltc', 'dot', 'shib', 'xmr', 'ton', 'uni', 'pepe', 'near', 'apt', 'icp', 'etc', 'atom',
  'fil', 'arb', 'op', 'algo', 'vet', 'aave', 'pol', 'kas', 'render', 'inj', 'stx', 'imx', 'grt', 'dai', 'zec', 'xtz'];
const FRESH_MS = 120_000;
const REDIS_TTL_SEC = 180;
const REDIS_KEY = 'crypto:usd:v1';
const prices = new Map<string, { usd: number; at: number }>();
let inflight: Promise<void> | undefined;
let batchAt = 0;

function redisCmd(command: (string | number)[], timeout = 150) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return undefined;
  return axios
    .post(url, command, { timeout, headers: { Authorization: `Bearer ${token}` } })
    .then(({ data }) => data?.result)
    .catch(() => undefined);
}

function populate(table: Record<string, number>, at: number) {
  for (const [sym, usd] of Object.entries(table)) {
    if (usd > 0) prices.set(sym.toLowerCase(), { usd, at });
  }
  batchAt = at;
}

async function refreshBatch(): Promise<void> {
  if (inflight) return inflight;
  const run = (async () => {
    const t0 = performance.now();
    const cached = await redisCmd(['GET', REDIS_KEY]);
    if (typeof cached === 'string') {
      try {
        const parsed = JSON.parse(cached) as { at: number; rates: Record<string, number> };
        if (parsed?.rates && Date.now() - parsed.at < REDIS_TTL_SEC * 1000) {
          populate(parsed.rates, parsed.at);
          recordCacheLookup('l2_redis', 'hit', 'api.coinbase.com', Math.max(0, performance.now() - t0));
          recordCacheLookup('overall', 'hit', 'api.coinbase.com');
          return;
        }
      } catch { /* fall through to upstream */ }
    }
    if (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL) {
      recordCacheLookup('l2_redis', 'miss', 'api.coinbase.com', Math.max(0, performance.now() - t0));
    }
    recordCacheLookup('overall', 'miss', 'api.coinbase.com');

    const { data } = await axios.get('https://api.coinbase.com/v2/exchange-rates?currency=USD', { timeout: UPSTREAM_TIMEOUT_MS });
    const rawRates: Record<string, string> = data?.data?.rates ?? {};
    const table: Record<string, number> = {};
    for (const [sym, perUsd] of Object.entries(rawRates)) {
      const n = Number(perUsd);
      if (n > 0 && Number.isFinite(n)) table[sym.toLowerCase()] = 1 / n;
    }
    const at = Date.now();
    populate(table, at);
    await redisCmd(['SET', REDIS_KEY, JSON.stringify({ at, rates: table }), 'EX', REDIS_TTL_SEC], 350);
  })()
    .catch(() => {})
    .finally(() => { if (inflight === run) inflight = undefined; });
  inflight = run;
  return run;
}

async function fetchLongTail(symbol: string): Promise<void> {
  try {
    const { data } = await axios.get(
      `https://api.coingecko.com/api/v3/simple/price?symbols=${encodeURIComponent(symbol)}&vs_currencies=usd`,
      { timeout: UPSTREAM_TIMEOUT_MS }
    );
    const usd = Number(data?.[symbol]?.usd);
    if (usd > 0) prices.set(symbol, { usd, at: Date.now() });
  } catch { /* ignore long-tail failure */ }
}

/** Optional warmer; no longer fires outbound calls on non-crypto suggest requests. */
export function warmCryptoPrices() {
  // Intentionally lazy so non-crypto /suggest requests don't trigger upstream price fetches.
}

/** USD price, served from L1 memory -> L2 Redis -> Coinbase exchange-rates (with CoinGecko long-tail fallback). */
export async function usdPrice(symbol: string): Promise<number | undefined> {
  const key = symbol.toLowerCase();
  const hit = prices.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) {
    recordCacheLookup('l1_memory', 'hit', 'api.coinbase.com');
    recordCacheLookup('overall', 'hit', 'api.coinbase.com');
    return hit.usd;
  }
  recordCacheLookup('l1_memory', 'miss', 'api.coinbase.com');
  const stale = hit?.usd;
  const fetching = refreshBatch();
  if (stale !== undefined) return stale;
  await fetching;
  const afterBatch = prices.get(key)?.usd;
  if (afterBatch !== undefined) return afterBatch;
  if (!POPULAR.includes(key)) {
    await fetchLongTail(key);
    return prices.get(key)?.usd;
  }
  return undefined;
}

export const resetCryptoPrices = () => { prices.clear(); inflight = undefined; batchAt = 0; };
