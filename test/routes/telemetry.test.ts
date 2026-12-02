import { test } from 'tap';
import { build } from '../helper';
import { extractClientIp, extractGeo, parseUserAgent } from '../../src/telemetry';

test('parseUserAgent classifies browsers, OS, and devices', async t => {
  t.same(
    parseUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'),
    { browser: 'Chrome', os: 'Linux', device: 'desktop' }
  );
  t.same(
    parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'),
    { browser: 'Safari', os: 'iOS', device: 'mobile' }
  );
  t.same(
    parseUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:128.0) Gecko/20100101 Firefox/128.0'),
    { browser: 'Firefox', os: 'macOS', device: 'desktop' }
  );
  t.same(parseUserAgent('curl/8.7.1'), { browser: 'curl', os: 'Other', device: 'cli' });
  t.same(parseUserAgent('Googlebot/2.1 (+http://www.google.com/bot.html)'), { browser: 'Bot', os: 'Other', device: 'bot' });
});

test('extractGeo and extractClientIp parse Vercel headers cleanly', async t => {
  const headers = {
    'x-vercel-ip-country': 'US',
    'x-vercel-ip-country-region': 'CA',
    'x-vercel-ip-city': 'San%20Francisco',
    'x-vercel-ip-latitude': '37.7749',
    'x-vercel-ip-longitude': '-122.4194',
    'x-vercel-forwarded-for': '203.0.113.42, 10.0.0.1',
  };
  t.same(extractGeo(headers), {
    country: 'US',
    region: 'CA',
    city: 'San Francisco',
    lat: '37.8',
    lon: '-122.4',
  });
  t.equal(extractClientIp({ headers, ip: '127.0.0.1' }), '203.0.113.42');
});

test('POST /telemetry accepts JSON and text/plain sendBeacon payloads', async t => {
  const app = await build(t);
  const res1 = await app.inject({
    method: 'POST',
    url: '/telemetry',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ durationMs: 14200, engaged: true, events: { query_typed: 3, search_submitted: 1 } }),
  });
  t.equal(res1.statusCode, 204);
  t.equal(res1.headers['cache-control'], 'no-store');

  const res2 = await app.inject({
    method: 'POST',
    url: '/telemetry',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    payload: JSON.stringify({ durationMs: 5000, engaged: false, events: {} }),
  });
  t.equal(res2.statusCode, 204);
});
