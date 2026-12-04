import { context, metrics, Span, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { Resource } from '@opentelemetry/resources';
import {
  AggregationTemporality,
  ExplicitBucketHistogramAggregation,
  InstrumentType,
  MeterProvider,
  PeriodicExportingMetricReader,
  View,
} from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import axios from 'axios';

const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || 'search-emu-sh';
const SERVICE_VERSION = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || 'dev';
const DEPLOY_ENV = process.env.VERCEL_ENV || process.env.NODE_ENV || 'development';
const DEPLOY_REGION = process.env.VERCEL_REGION || 'local';

const DURATION_BUCKETS_MS = [5, 10, 25, 50, 100, 150, 250, 400, 600, 1000, 2000, 5000];
const SESSION_BUCKETS_S = [1, 3, 5, 10, 20, 30, 60, 120, 300, 600, 1800];
const COUNT_BUCKETS = [0, 1, 2, 4, 6, 9, 15, 30];
const QUERY_LEN_BUCKETS = [1, 2, 4, 8, 16, 32, 64, 128];

let initialized = false;
let enabled = false;
let tracerProvider: NodeTracerProvider | undefined;
let meterProvider: MeterProvider | undefined;
let loggerProvider: LoggerProvider | undefined;

function parseOtlpHeaders(raw = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of raw.split(',')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key && val) out[key] = decodeURIComponent(val);
  }
  return out;
}

function safeHost(rawUrl?: string): string {
  if (!rawUrl) return 'unknown';
  try {
    return new URL(rawUrl).hostname || 'unknown';
  } catch {
    return 'unknown';
  }
}

function safeUrlPath(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

function installAxiosInterceptor() {
  axios.interceptors.request.use((config: any) => {
    const host = safeHost(config.url);
    const otlpHost = safeHost(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
    if (host === otlpHost) return config;
    const start = performance.now();
    const span = getTracer().startSpan(`upstream ${host}`, {
      kind: SpanKind.CLIENT,
      attributes: {
        'server.address': host,
        'http.request.method': (config.method || 'GET').toUpperCase(),
        'url.full': safeUrlPath(config.url),
      },
    });
    config.__otel = { start, span, host };
    return config;
  });

  const finish = (config: any, status: number | undefined, err?: any) => {
    const meta = config?.__otel as { start: number; span: Span; host: string } | undefined;
    if (!meta) return;
    const durationMs = Math.max(0, performance.now() - meta.start);
    const aborted = err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || err?.name === 'AbortError';
    const timedOut = err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message || '');
    const outcome = !err ? 'ok' : aborted ? 'aborted' : timedOut ? 'timeout' : 'error';
    const statusClass = status ? `${Math.floor(status / 100)}xx` : outcome;

    meta.span.setAttribute('upstream.duration_ms', Math.round(durationMs));
    meta.span.setAttribute('upstream.outcome', outcome);
    if (status) meta.span.setAttribute('http.response.status_code', status);
    if (err && !aborted) {
      meta.span.recordException(err);
      meta.span.setStatus({ code: SpanStatusCode.ERROR, message: err.message || outcome });
    }
    meta.span.end();

    recordUpstreamCall(meta.host, statusClass, outcome, durationMs);
  };

  axios.interceptors.response.use(
    (res) => {
      finish(res.config, res.status);
      return res;
    },
    (err) => {
      finish(err?.config, err?.response?.status, err);
      return Promise.reject(err);
    }
  );
}

export function initTelemetry() {
  if (initialized) return;
  initialized = true;

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim().replace(/\/$/, '');
  if (!endpoint || process.env.OTEL_SDK_DISABLED === 'true') return;
  enabled = true;

  const headers = parseOtlpHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS || '');
  const resource = new Resource({
    [ATTR_SERVICE_NAME]: SERVICE_NAME,
    [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
    'deployment.environment': DEPLOY_ENV,
    'cloud.region': DEPLOY_REGION,
  });

  tracerProvider = new NodeTracerProvider({ resource });
  tracerProvider.addSpanProcessor(
    new BatchSpanProcessor(
      new OTLPTraceExporter({ url: `${endpoint}/v1/traces`, headers, timeoutMillis: 2500 }),
      { maxQueueSize: 512, maxExportBatchSize: 128, scheduledDelayMillis: 500, exportTimeoutMillis: 2500 }
    )
  );
  tracerProvider.register({ contextManager: new AsyncLocalStorageContextManager().enable() });

  const metricExporter = new OTLPMetricExporter({
    url: `${endpoint}/v1/metrics`,
    headers,
    temporalityPreference: AggregationTemporality.DELTA,
    timeoutMillis: 2500,
  });

  meterProvider = new MeterProvider({
    resource,
    views: [
      new View({
        instrumentName: 'search_emu_*_duration',
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation(DURATION_BUCKETS_MS),
      }),
      new View({
        instrumentName: 'search_emu_browser_session_duration_seconds',
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation(SESSION_BUCKETS_S),
      }),
      new View({
        instrumentName: 'search_emu_suggest_results_count',
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation(COUNT_BUCKETS),
      }),
      new View({
        instrumentName: 'search_emu_suggest_query_length',
        instrumentType: InstrumentType.HISTOGRAM,
        aggregation: new ExplicitBucketHistogramAggregation(QUERY_LEN_BUCKETS),
      }),
    ],
    readers: [
      new PeriodicExportingMetricReader({
        exporter: metricExporter,
        exportIntervalMillis: 15000,
        exportTimeoutMillis: 2500,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);

  loggerProvider = new LoggerProvider({ resource });
  loggerProvider.addLogRecordProcessor(
    new BatchLogRecordProcessor(
      new OTLPLogExporter({ url: `${endpoint}/v1/logs`, headers, timeoutMillis: 2500 }),
      { maxQueueSize: 1024, maxExportBatchSize: 256, scheduledDelayMillis: 1000, exportTimeoutMillis: 2500 }
    )
  );
  logs.setGlobalLoggerProvider(loggerProvider);

  installAxiosInterceptor();
}

export function isTelemetryEnabled(): boolean {
  return enabled;
}

export function getTracer() {
  return trace.getTracer(SERVICE_NAME, SERVICE_VERSION);
}

// Lazily instantiated instruments so they always bind to the active global MeterProvider.
type Instruments = ReturnType<typeof createInstruments>;
let cachedInstruments: Instruments | undefined;

function createInstruments() {
  const meter = metrics.getMeter(SERVICE_NAME, SERVICE_VERSION);
  return {
    httpRequests: meter.createCounter('search_emu_http_requests_total', { description: 'Total HTTP requests handled by search.emu.sh' }),
    httpDuration: meter.createHistogram('search_emu_http_request_duration', { description: 'HTTP request duration in ms', unit: 'ms' }),
    httpErrors: meter.createCounter('search_emu_http_errors_total', { description: 'HTTP 4xx/5xx responses and unhandled errors' }),
    searches: meter.createCounter('search_emu_searches_total', { description: 'Total /search executions by engine and bang' }),
    suggestRequests: meter.createCounter('search_emu_suggest_requests_total', { description: 'Total /suggest requests by client and outcome' }),
    suggestResults: meter.createHistogram('search_emu_suggest_results_count', { description: 'Number of suggestions returned per /suggest call' }),
    suggestQueryLen: meter.createHistogram('search_emu_suggest_query_length', { description: 'Query string length on /suggest' }),
    richHits: meter.createCounter('search_emu_rich_hits_total', { description: 'Rich/instant suggestion provider hits' }),
    cacheLookups: meter.createCounter('search_emu_cache_lookups_total', { description: 'L1/L2 cache hit and miss counts' }),
    cacheDuration: meter.createHistogram('search_emu_cache_lookup_duration', { description: 'Cache lookup duration in ms', unit: 'ms' }),
    upstreamRequests: meter.createCounter('search_emu_upstream_requests_total', { description: 'Upstream reverse-proxy/API requests by hostname' }),
    upstreamDuration: meter.createHistogram('search_emu_upstream_duration', { description: 'Upstream reverse-proxy/API latency by hostname in ms', unit: 'ms' }),
    geoRequests: meter.createCounter('search_emu_geo_requests_total', { description: 'Requests by visitor geolocation' }),
    queriesByIp: meter.createCounter('search_emu_queries_by_ip_total', { description: 'Search and suggest queries by client IP' }),
    userAgents: meter.createCounter('search_emu_user_agent_requests_total', { description: 'Requests by parsed user-agent browser, OS, and device' }),
    browserSessions: meter.createCounter('search_emu_browser_sessions_total', { description: 'Browser sessions reported by frontend beacon' }),
    browserSessionDuration: meter.createHistogram('search_emu_browser_session_duration_seconds', { description: 'Browser session duration in seconds', unit: 's' }),
    browserEvents: meter.createCounter('search_emu_browser_engagement_events_total', { description: 'Frontend engagement actions' }),
  };
}

function inst(): Instruments {
  if (!cachedInstruments) cachedInstruments = createInstruments();
  return cachedInstruments;
}

export function parseUserAgent(ua = ''): { browser: string; os: string; device: string } {
  const s = ua || '';
  const isBot = /bot|crawler|spider|slurp|pingdom|uptime|headless|lighthouse/i.test(s);
  const isCli = /^(curl|wget|httpie|node|undici|axios|python|go-http-client)/i.test(s);
  const browser = isBot ? 'Bot'
    : /curl/i.test(s) ? 'curl'
    : isCli ? 'CLI'
    : /EdgA?\/|EdgiOS\//i.test(s) ? 'Edge'
    : /OPR\/|Opera/i.test(s) ? 'Opera'
    : /Brave/i.test(s) ? 'Brave'
    : /Vivaldi/i.test(s) ? 'Vivaldi'
    : /Firefox\/|FxiOS\//i.test(s) ? 'Firefox'
    : /CriOS\/|Chrome\//i.test(s) ? 'Chrome'
    : /Safari\//i.test(s) ? 'Safari'
    : 'Other';
  const os = /iPhone|iPad|iPod/i.test(s) ? 'iOS'
    : /Android/i.test(s) ? 'Android'
    : /Mac OS X|Macintosh/i.test(s) ? 'macOS'
    : /Windows/i.test(s) ? 'Windows'
    : /CrOS/i.test(s) ? 'ChromeOS'
    : /Linux|X11/i.test(s) ? 'Linux'
    : 'Other';
  const device = isBot ? 'bot'
    : isCli ? 'cli'
    : /iPhone|iPod|Android.*Mobile|Mobile/i.test(s) ? 'mobile'
    : /iPad|Tablet/i.test(s) ? 'tablet'
    : 'desktop';
  return { browser, os, device };
}

function headerStr(headers: Record<string, any>, name: string): string {
  const v = headers?.[name];
  const raw = Array.isArray(v) ? v[0] : v;
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try { return decodeURIComponent(raw.trim()); } catch { return raw.trim(); }
}

export function extractGeo(headers: Record<string, any>) {
  const country = headerStr(headers, 'x-vercel-ip-country') || headerStr(headers, 'cf-ipcountry') || 'unknown';
  const region = headerStr(headers, 'x-vercel-ip-country-region') || 'unknown';
  const city = headerStr(headers, 'x-vercel-ip-city') || 'unknown';
  const latNum = Number(headerStr(headers, 'x-vercel-ip-latitude'));
  const lonNum = Number(headerStr(headers, 'x-vercel-ip-longitude'));
  const lat = Number.isFinite(latNum) && headerStr(headers, 'x-vercel-ip-latitude') ? latNum.toFixed(1) : '';
  const lon = Number.isFinite(lonNum) && headerStr(headers, 'x-vercel-ip-longitude') ? lonNum.toFixed(1) : '';
  return { country, region, city, lat, lon };
}

export function extractClientIp(request: any): string {
  const headers = request?.headers || {};
  const raw = headerStr(headers, 'x-vercel-forwarded-for')
    || headerStr(headers, 'cf-connecting-ip')
    || headerStr(headers, 'x-forwarded-for')
    || request?.ip
    || 'unknown';
  return raw.split(',')[0].trim().replace(/^::ffff:/, '') || 'unknown';
}

export function recordRequestMetrics(request: any, route: string, statusCode: number, durationMs: number) {
  if (!enabled) return;
  const m = inst();
  const method = (request?.method || 'GET').toUpperCase();
  const statusClass = `${Math.floor(statusCode / 100)}xx`;
  m.httpRequests.add(1, { route, method, status_class: statusClass, status_code: String(statusCode) });
  m.httpDuration.record(durationMs, { route, method, status_class: statusClass });
  if (statusCode >= 400) {
    m.httpErrors.add(1, { route, status_code: String(statusCode), error_type: statusCode >= 500 ? 'server_error' : 'client_error' });
  }

  const ua = parseUserAgent(headerStr(request?.headers || {}, 'user-agent'));
  m.userAgents.add(1, { browser: ua.browser, os: ua.os, device: ua.device, route });

  const geo = extractGeo(request?.headers || {});
  if (geo.country !== 'unknown' || route === '/search' || route === '/suggest') {
    m.geoRequests.add(1, { country: geo.country, region: geo.region, city: geo.city, lat: geo.lat, lon: geo.lon, route });
  }
  if (route === '/search' || route === '/suggest') {
    const ip = extractClientIp(request);
    m.queriesByIp.add(1, { client_ip: ip, country: geo.country, route });
  }
}

export function recordUpstreamCall(host: string, statusClass: string, outcome: string, durationMs: number) {
  if (!enabled) return;
  const m = inst();
  m.upstreamRequests.add(1, { host, status_class: statusClass, outcome });
  m.upstreamDuration.record(durationMs, { host, outcome });
}

export function recordCacheLookup(layer: 'l1_memory' | 'l2_redis' | 'overall', outcome: 'hit' | 'miss' | 'error', host: string, durationMs?: number) {
  if (!enabled) return;
  const m = inst();
  m.cacheLookups.add(1, { layer, outcome, host });
  if (durationMs !== undefined) m.cacheDuration.record(durationMs, { layer, outcome });
}

export function recordSearchMetrics(info: { engine: string; bang?: string; hasBang: boolean; source: 'web' | 'omnibox' }) {
  if (!enabled) return;
  const bang = info.bang && /^[a-z0-9_-]{1,24}$/i.test(info.bang) ? info.bang.toLowerCase() : 'none';
  inst().searches.add(1, { engine: info.engine, bang, has_bang: String(info.hasBang), source: info.source });
  const span = trace.getSpan(context.active());
  span?.setAttributes({
    'search.engine': info.engine,
    'search.bang': bang,
    'search.has_bang': info.hasBang,
    'search.source': info.source,
  });
}

export function recordSuggestMetrics(info: {
  client: string;
  format: string;
  hasBang: boolean;
  timedOut: boolean;
  resultCount: number;
  queryLength: number;
}) {
  if (!enabled) return;
  const m = inst();
  const bucket = info.resultCount === 0 ? '0' : info.resultCount <= 3 ? '1-3' : info.resultCount <= 8 ? '4-8' : '9+';
  m.suggestRequests.add(1, {
    client: info.client,
    format: info.format,
    has_bang: String(info.hasBang),
    timed_out: String(info.timedOut),
    result_bucket: bucket,
  });
  m.suggestResults.record(info.resultCount, { client: info.client });
  m.suggestQueryLen.record(info.queryLength, { client: info.client });
  const span = trace.getSpan(context.active());
  span?.setAttributes({
    'suggest.client': info.client,
    'suggest.format': info.format,
    'suggest.has_bang': info.hasBang,
    'suggest.timed_out': info.timedOut,
    'suggest.result_count': info.resultCount,
    'suggest.query_length': info.queryLength,
  });
}

/** Emit a structured per-query log (query text in the body) so Loki can rank top queries/bangs. */
export function recordQueryLog(info: { query: string; route: string; bang?: string; source?: string }): void {
  if (!enabled) return;
  const query = String(info.query || '').slice(0, 512);
  if (!query) return;
  logs.getLogger(SERVICE_NAME, SERVICE_VERSION).emit({
    severityNumber: SeverityNumber.INFO,
    severityText: 'INFO',
    body: JSON.stringify({ query, route: info.route, bang: info.bang || '', source: info.source || '' }),
  });
}

/** Emit a structured operational log so permanent upstream failures surface in Loki. */
export function recordLog(message: string, attrs: Record<string, string | undefined> = {}): void {
  if (!enabled) return;
  const attributes = Object.fromEntries(Object.entries(attrs).filter((pair): pair is [string, string] => pair[1] !== undefined));
  logs.getLogger(SERVICE_NAME, SERVICE_VERSION).emit({
    severityNumber: SeverityNumber.WARN,
    severityText: 'WARN',
    body: message,
    attributes,
  });
}

export function recordRichHit(provider: string) {
  if (!enabled) return;
  inst().richHits.add(1, { provider });
}

export function recordBrowserSession(info: {
  engaged: boolean;
  durationSec: number;
  browser: string;
  os: string;
  country: string;
  events?: Record<string, number>;
}) {
  if (!enabled) return;
  const m = inst();
  const engaged = String(info.engaged);
  m.browserSessions.add(1, { engaged, browser: info.browser, os: info.os, country: info.country });
  if (Number.isFinite(info.durationSec) && info.durationSec >= 0 && info.durationSec <= 86400) {
    m.browserSessionDuration.record(info.durationSec, { engaged, browser: info.browser });
  }
  for (const [action, count] of Object.entries(info.events || {})) {
    if (typeof count === 'number' && count > 0 && count < 10000 && /^[a-z0-9_]{1,32}$/.test(action)) {
      m.browserEvents.add(count, { action });
    }
  }
}

export async function withSpan<T>(name: string, attributes: Record<string, string | number | boolean>, fn: (span: Span) => Promise<T>): Promise<T> {
  if (!enabled) return fn({ setAttribute() {}, setAttributes() {}, recordException() {}, setStatus() {}, end() {} } as unknown as Span);
  return getTracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err: any) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message || 'error' });
      throw err;
    } finally {
      span.end();
    }
  });
}

export async function flushTelemetry(timeoutMs = 2000): Promise<void> {
  if (!enabled) return;
  const flush = Promise.allSettled([
    tracerProvider?.forceFlush(),
    meterProvider?.forceFlush(),
  ]).then(() => {});
  await Promise.race([flush, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}
