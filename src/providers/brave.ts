import { cachedGet, UPSTREAM_TIMEOUT_MS } from './http';
import { recordLog } from '../telemetry';
import { EntityInfo } from '../proto/entity_info_pb';
import type { RichSuggestion } from '../rich';

// The Suggest API is a separate Brave subscription: a Web-Search-only key gets a permanent
// 400 (OPTION_NOT_IN_PLAN) on every call. Stop retrying per keystroke and log it once.
let braveUnavailable = false;

export async function braveSuggestions(query: string, bangSlug?: string, signal?: AbortSignal, options: Record<string, unknown> = {}): Promise<RichSuggestion[]> {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (braveUnavailable || !key || !query.trim() || query.length > 400 || query.trim().split(/\s+/).length > 50) return [];
  try {
    const params = new URLSearchParams();
    params.set('q', query); params.set('rich', 'true'); params.set('count', '8');
    if (typeof options.gl === 'string' && /^[a-z]{2}$/i.test(options.gl)) params.set('country', options.gl.toUpperCase());
    if (typeof options.hl === 'string' && /^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(options.hl)) params.set('lang', options.hl.toLowerCase());
    const data = await cachedGet('https://api.search.brave.com/res/v1/suggest/search?' + params, 300, { headers: { Accept: 'application/json', 'X-Subscription-Token': key }, timeout: UPSTREAM_TIMEOUT_MS, signal });
    if (!Array.isArray(data?.results)) return [];
    // Rich (entity) results only: Brave's plain suggestions duplicate Google's, and rich
    // rows carry the image + description Brave provides. Rank them above Google's rows.
    return data.results.filter(item => item.is_entity && typeof item?.query === 'string' && item.query.trim()).slice(0, 8).map((item, index) => {
      let image: string | undefined;
      try { if (typeof item.img === 'string' && new URL(item.img).protocol === 'https:') image = item.img; } catch { /* Ignore malformed images. */ }
      const title = typeof item.title === 'string' && item.title ? item.title : bangSlug ? `!${bangSlug} ${item.query}` : item.query;
      const description = typeof item.description === 'string' ? item.description : '';
      return {
        suggestion: bangSlug ? `!${bangSlug} ${item.query}` : item.query,
        title,
        annotation: description,
        image, type: 'ENTITY',
        // Carrying EntityInfo makes the row 'rich' for the one-row-per-suggestion dedupe,
        // so Brave's own image and description survive Google's row for the same query.
        entityInfo: Buffer.from(new EntityInfo({
          name: title, imageUrl: image, annotation: description,
        }).toBinary()).toString('base64'),
        relevance: 8000 - index, source: 'brave' as const,
      };
    });
  } catch (error: any) {
    const code = error?.response?.data?.error?.code;
    if (code === 'OPTION_NOT_IN_PLAN') {
      braveUnavailable = true;
      recordLog('brave suggest disabled: plan does not include the Suggest API', {
        host: 'api.search.brave.com',
        code,
        status: String(error?.response?.status ?? ''),
      });
    }
    return [];
  }
}
