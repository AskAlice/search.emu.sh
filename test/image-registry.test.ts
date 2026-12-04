import t from 'tap';
import http from 'http';
import Fastify from 'fastify';
import { omniboxImage, registerImage } from '../src/omnibox-image';
import img from '../src/routes/img';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

t.test('omniboxImage maps bang topic svgs to their prerendered pngs', async t => {
  t.equal(omniboxImage('/icon/bang/math.svg', 'search.emu.sh'), 'https://search.emu.sh/icons/bang/math.png');
  t.equal(omniboxImage('/icon/bang/finance.svg', 'search.emu.sh'), 'https://search.emu.sh/icons/bang/finance.png');
  t.equal(omniboxImage('https://other.example/icon/bang/math.svg', 'search.emu.sh')?.includes('/img?u='), true, 'foreign copies stay proxied');
});

// A stand-in for the shared Upstash registry so the gate is exercised offline:
// GET answers "not linked" (result: null), SETEX answers OK.
t.test('/img serves only images linked from a suggestion', async t => {
  const registry = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const command = JSON.parse(body || '[]')[0];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ result: command === 'SETEX' ? 'OK' : null }));
    });
  });
  await new Promise<void>(resolve => registry.listen(0, '127.0.0.1', resolve));
  const port = (registry.address() as { port: number }).port;
  process.env.KV_REST_API_URL = `http://127.0.0.1:${port}`;
  process.env.KV_REST_API_TOKEN = 'test';
  t.teardown(() => { registry.close(); delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; });

  const upstream = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'image/png' });
    response.end(PNG);
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.teardown(() => { upstream.close(); });
  const upstreamPort = (upstream.address() as { port: number }).port;
  const target = `http://127.0.0.1:${upstreamPort}/pic.jpg`;

  const app = Fastify();
  await app.register(img);
  t.teardown(() => app.close());

  t.equal((await app.inject(`/img?u=${encodeURIComponent(target)}`)).statusCode, 403, 'unsigned and unlinked is rejected');
  registerImage(target);
  const served = await app.inject(`/img?u=${encodeURIComponent(target)}`);
  t.equal(served.statusCode, 200, 'registered images need no signature');
  t.equal(served.headers['content-type'], 'image/png');

  const foreign = 'https://example.org/never-linked.png';
  t.equal((await app.inject(`/img?u=${encodeURIComponent(foreign)}&s=${require('../src/omnibox-image').signImage(foreign)}`)).statusCode, 403,
    'a valid signature cannot resurrect an image the registry never saw');
  t.equal((await app.inject(`/img?u=${encodeURIComponent('https://example.org/x.png')}&s=nope`)).statusCode, 403);
});
