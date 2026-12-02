import AutoLoad, { AutoloadPluginOptions } from '@fastify/autoload';
import fastifyStatic from '@fastify/static';
import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import fastifyRacing from 'fastify-racing';
import { join } from 'path';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { existsSync } from 'fs';
import {
  extractClientIp,
  extractGeo,
  getTracer,
  initTelemetry,
  isTelemetryEnabled,
  parseUserAgent,
  recordRequestMetrics,
} from './telemetry';
export type AppOptions = {} & Partial<AutoloadPluginOptions>;

const normalizeRoute = (request: any) =>
  request.routeOptions?.url || request.routerPath || (request.url || '/').split('?')[0];

const app: FastifyPluginAsync<AppOptions> = async (fastify: FastifyInstance<any>, opts): Promise<void> => {
  initTelemetry();
  if (isTelemetryEnabled()) {
    fastify.addHook('onRequest', (request: any, _reply, done) => {
      const route = normalizeRoute(request);
      const method = (request.method || 'GET').toUpperCase();
      const geo = extractGeo(request.headers || {});
      const ua = parseUserAgent(String(request.headers?.['user-agent'] || ''));
      const span = getTracer().startSpan(`${method} ${route}`, {
        kind: SpanKind.SERVER,
        attributes: {
          'http.request.method': method,
          'http.route': route,
          'url.path': (request.url || '/').split('?')[0],
          'client.address': extractClientIp(request),
          'geo.country': geo.country,
          'geo.region': geo.region,
          'geo.city': geo.city,
          'user_agent.browser': ua.browser,
          'user_agent.os': ua.os,
          'user_agent.device': ua.device,
        },
      });
      request.__otelStart = performance.now();
      request.__otelSpan = span;
      context.with(trace.setSpan(context.active(), span), done);
    });
    fastify.addHook('onError', async (request: any, _reply, error) => {
      const span = request.__otelSpan;
      if (span) {
        span.recordException(error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: error?.message || 'error' });
      }
    });
    fastify.addHook('onResponse', async (request: any, reply) => {
      const route = normalizeRoute(request);
      const durationMs = request.__otelStart ? Math.max(0, performance.now() - request.__otelStart) : 0;
      recordRequestMetrics(request, route, reply.statusCode, durationMs);
      const span = request.__otelSpan;
      if (span) {
        span.setAttribute('http.response.status_code', reply.statusCode);
        span.setAttribute('http.route', route);
        if (reply.statusCode >= 500) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${reply.statusCode}` });
        }
        span.end();
      }
    });
  }
  await fastify.register(AutoLoad, {
    dir: join(__dirname, 'plugins'),
    options: Object.assign({}, opts),
  });
  await fastify.register(fastifyRacing, { handleError: true });
  await fastify.register(AutoLoad, {
    dir: join(__dirname, 'routes'),
    options: Object.assign({}, opts),
    ignorePattern: /.*(model|schema)\.js/,
  });
  // Icons are normally built into dist/web/icons and served by the web root below. Registering
  // /icons/ for a folder that does not exist would shadow them with 404s.
  const iconRoot = join(__dirname, 'suggestions/icons');
  if (!process.env.VERCEL && existsSync(iconRoot)) {
    await fastify.register(fastifyStatic, {
      root: iconRoot,
      prefix: '/icons/',
    });
  }
  const webRoot = join(__dirname, '../dist/web');
  if (!process.env.VERCEL && existsSync(webRoot)) {
    await fastify.register(fastifyStatic, {
      root: webRoot,
      prefix: '/',
      decorateReply: false,
      index: false,
      // Vite content-hashes everything under /assets, so those files never change at a given URL.
      setHeaders: (res, path) => {
        if (path.startsWith(join(webRoot, 'assets'))) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
  }
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
  });
};

export default app;
export { app };
