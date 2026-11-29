import t from 'tap';
import axios from 'axios';
import { cachedGet, httpCache } from '../../src/providers/http';

t.test('cachedGet shares long-lived lookups through Redis and skips it for per-keystroke ones', async t => {
  const adapter = axios.defaults.adapter;
  const store = new Map<string, string>();
  const calls: string[] = [];
  axios.defaults.adapter = async config => {
    let data: any;
    if (config.url === 'https://redis.test') {
      const [op, key, value] = JSON.parse(config.data);
      calls.push(op);
      if (op === 'SET') store.set(key, value);
      data = { result: op === 'GET' ? store.get(key) ?? null : 'OK' };
    } else { calls.push('upstream'); data = { n: 1 }; }
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
  process.env.KV_REST_API_URL = 'https://redis.test'; process.env.KV_REST_API_TOKEN = 'x';
  t.teardown(() => { axios.defaults.adapter = adapter; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; httpCache.flushAll(); });

  httpCache.flushAll();
  t.same(await cachedGet('https://api.test/a', 3600), { n: 1 });
  await new Promise(resolve => setImmediate(resolve));
  t.same(calls, ['GET', 'upstream', 'SET'], 'miss fills Redis');

  httpCache.flushAll(); calls.length = 0; // another instance: empty memory
  t.same(await cachedGet('https://api.test/a', 3600), { n: 1 });
  t.same(calls, ['GET'], 'served from Redis, no upstream call');

  calls.length = 0;
  await cachedGet('https://api.test/b', 300);
  t.same(calls, ['upstream'], 'short ttl stays in memory only');
});
