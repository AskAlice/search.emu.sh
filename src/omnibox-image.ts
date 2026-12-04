import { createHash, createHmac, timingSafeEqual } from 'crypto';
import axios from 'axios';
import NodeCache from 'node-cache';

// Signing keeps /img from being an open proxy: it only serves URLs this server put in a suggestion.
const SECRET = process.env.IMG_PROXY_SECRET || 'emu-search-image-proxy';
export const signImage = (url: string) => createHmac('sha256', SECRET).update(url).digest('base64url').slice(0, 22);
export const validImageSignature = (url: string, signature: string) => {
  const expected = Buffer.from(signImage(url));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
};

const IMAGE_TTL_SECONDS = 24 * 3600;
// L1: this instance's memory; L2: Upstash Redis, because /img may land on another
// instance than the /suggest that offered the image. TTLs prune both lists.
const linkedImages = new NodeCache({ stdTTL: IMAGE_TTL_SECONDS, checkperiod: 3600, useClones: false, maxKeys: 5000 });

const redisCommand = (command: (string | number)[]): Promise<unknown> | undefined => {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return undefined;
  return axios
    .post(url, command, { timeout: 300, headers: { Authorization: `Bearer ${token}` } })
    .then(({ data }) => data?.result)
    .catch(() => undefined);
};

const imageKey = (url: string) => `img:${createHash('sha1').update(url).digest('base64url')}`;

/** Record an image the moment it is linked from a suggestion; /img serves only these, for 24h. */
export function registerImage(url: string): void {
  if (linkedImages.get(url) !== undefined) return;
  linkedImages.set(url, 1);
  void redisCommand(['SETEX', imageKey(url), IMAGE_TTL_SECONDS, 1]);
}

/**
 * Was `url` linked from a recent suggestion?
 * true = registered, false = the shared registry answered and it expired or never was,
 * undefined = the shared registry is unavailable (callers fall back to signatures).
 */
export async function imageWasLinked(url: string): Promise<boolean | undefined> {
  if (linkedImages.get(url) !== undefined) return true;
  const result = await redisCommand(['GET', imageKey(url)]);
  if (result === undefined) return undefined;
  if (result) { linkedImages.set(url, 1); return true; }
  return false;
}

/**
 * Brave (and Chromium) only draw omnibox suggestion images that are bitmaps from the search engine's own
 * origin: SVGs and images on other hosts show a blank colored square or nothing. So SVG icons map to their
 * pre-rendered PNGs in public/icons, and remote images go through the registered /img proxy.
 */
export function omniboxImage(raw: string | undefined, host: string): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw, `https://${host}`); } catch { return undefined; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (url.host === host) {
    const chromium = url.pathname.match(/^\/icon\/chromium\/(\w+)\.svg$/);
    if (chromium) return `https://${host}/icons/chromium/${chromium[1]}.png`;
    const swatch = url.pathname.match(/^\/color\/([0-9a-f]{3}|[0-9a-f]{6})\.svg$/i);
    if (swatch) return `https://${host}/color/${swatch[1].toUpperCase()}.png`;
    const bang = url.pathname.match(/^\/icon\/bang\/(\w+)\.svg$/);
    if (bang) return `https://${host}/icons/bang/${bang[1]}.png`;
    const glyph = url.pathname.match(/^\/icon\/([^/]+)\.svg$/);
    if (glyph) return `https://${host}/icons/glyph/${glyph[1].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'EMU'}.png`;
    return url.href;
  }
  const flag = url.hostname === 'flagcdn.com' && url.pathname.match(/^\/([a-z]{2})\.svg$/);
  if (flag) url = new URL(`https://flagcdn.com/w80/${flag[1]}.png${url.search}`);
  const proxied = `https://${host}/img?u=${encodeURIComponent(url.href)}&s=${signImage(url.href)}`;
  registerImage(url.href);
  return proxied;
}
