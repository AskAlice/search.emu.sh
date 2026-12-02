import { FastifyPluginAsync } from 'fastify';
import { extractGeo, parseUserAgent, recordBrowserSession } from '../telemetry';

const ALLOWED_EVENTS = new Set([
  'query_typed',
  'suggestion_selected',
  'search_submitted',
  'starter_clicked',
  'bangs_opened',
  'install_copied',
]);

const telemetryRoute: FastifyPluginAsync = async (fastify): Promise<void> => {
  // navigator.sendBeacon sends text/plain by default when passed a string/Blob without application/json.
  fastify.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => {
    try { done(null, JSON.parse(String(body || '{}'))); } catch { done(null, {}); }
  });

  fastify.post('/telemetry', async (request: any, reply) => {
    const body = (request.body && typeof request.body === 'object') ? request.body : {};
    const durationMs = Number(body.durationMs);
    const engaged = Boolean(body.engaged);
    const rawEvents = body.events && typeof body.events === 'object' ? body.events : {};
    const events: Record<string, number> = {};
    for (const [k, v] of Object.entries(rawEvents)) {
      if (ALLOWED_EVENTS.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        events[k] = Math.min(Math.floor(v), 1000);
      }
    }
    const ua = parseUserAgent(String(request.headers?.['user-agent'] || ''));
    const geo = extractGeo(request.headers || {});
    recordBrowserSession({
      engaged,
      durationSec: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs / 1000 : 0,
      browser: ua.browser,
      os: ua.os,
      country: geo.country,
      events,
    });
    return reply.code(204).header('Cache-Control', 'no-store').send();
  });
};

export default telemetryRoute;
