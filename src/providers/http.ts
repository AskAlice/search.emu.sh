import axios, { AxiosRequestConfig } from 'axios';
import { createHash } from 'crypto';
import NodeCache from 'node-cache';
import { recordCacheLookup } from '../telemetry';

const hostOf = (url: string) => { try { return new URL(url).hostname || 'unknown'; } catch { return 'unknown'; } };

// Omnibox fires a request per keystroke, so backspacing or retyping repeats identical upstream calls.
// Per-call cap for suggestion-list upstreams. /suggest's handler deadline (700ms) stays strictly greater,
// so a stalled upstream lets the reply go out at ~600ms instead of waiting for the deadline.
export const UPSTREAM_TIMEOUT_MS = 600;

// L1: this instance's memory.
export const httpCache = new NodeCache({ checkperiod: 60, useClones: false, maxKeys: 5000 });

// L2: Upstash Redis over REST, shared by every Vercel instance, so a cold instance reuses a warm one's lookups.
// The Vercel marketplace integration sets KV_REST_API_*; unset means memory only.
// Lookups cached under 10 minutes are per-keystroke (Google, Brave) and rarely repeat across instances: not worth a round trip.
const SHARED_MIN_TTL = 600;
const SHARED_GET_TIMEOUT_MS = 150;
function sharedStore() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return;
  return (command: (string | number)[], config: AxiosRequestConfig) =>
    axios.post(url, command, { ...config, headers: { Authorization: `Bearer ${token}` } }).then(({ data }) => data?.result);
}

/** GET `url` and cache successful response data for `ttl` seconds. Failures are never cached. */
export async function cachedGet<T = any>(url: string, ttl: number, config: AxiosRequestConfig = {}): Promise<T> {
  const host = hostOf(url);
  const hit = httpCache.get<T>(url);
  if (hit !== undefined) {
    recordCacheLookup('l1_memory', 'hit', host);
    recordCacheLookup('overall', 'hit', host);
    return hit;
  }
  recordCacheLookup('l1_memory', 'miss', host);
  const remember = (data: T) => { try { httpCache.set(url, data, ttl); } catch { /* Cache full: serve uncached until entries expire. */ } };
  const redis = ttl >= SHARED_MIN_TTL ? sharedStore() : undefined;
  // Hashed: some URLs carry API keys.
  const key = 'http:' + createHash('sha1').update(url).digest('base64url');
  if (redis) {
    const t0 = performance.now();
    let failed = false;
    const stored = await redis(['GET', key], { timeout: SHARED_GET_TIMEOUT_MS, signal: config.signal }).catch(() => { failed = true; return undefined; });
    const dur = Math.max(0, performance.now() - t0);
    if (typeof stored === 'string') {
      recordCacheLookup('l2_redis', 'hit', host, dur);
      recordCacheLookup('overall', 'hit', host);
      // ponytail: local copy gets a full ttl, so data can be up to 2x ttl old; use PTTL if that matters.
      const data = JSON.parse(stored) as T;
      remember(data);
      return data;
    }
    recordCacheLookup('l2_redis', failed ? 'error' : 'miss', host, dur);
  }
  recordCacheLookup('overall', 'miss', host);
  const { data } = await axios.get<T>(url, config);
  remember(data);
  redis?.(['SET', key, JSON.stringify(data), 'EX', ttl], { timeout: 1000 }).catch(() => {});
  return data;
}
