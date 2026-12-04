import t from 'tap';
import Fastify from 'fastify';
import { editLimit, levenshteinWithin, searchBangs, catalogEntries, type BangEntry } from '../src/bangSearch';
import bangs from '../src/routes/bangs';
import search from '../src/routes/search';

t.test('edit limits: 0 for 1–2 letters, 1 for 3–5, 2 beyond', async t => {
  t.same([editLimit('a'), editLimit('am'), editLimit('ama'), editLimit('quantum')], [0, 0, 1, 2]);
  t.equal(levenshteinWithin('qunatum', 'quantum', 2), true, 'two edits allowed for long words');
  t.equal(levenshteinWithin('qunatum', 'quantum', 1), false);
  t.equal(levenshteinWithin('am', 'at', 0), false, '1–2 letter words demand exact matches');
  t.equal(levenshteinWithin('amz', 'amzn', 1), true, 'one insert for a 3-letter word');
  t.equal(levenshteinWithin('ama', 'amzn', 1), false, 'two edits exceed the 3-letter budget');
});

const ENTRIES: BangEntry[] = [
  { trigger: 'solve', names: ['solve'], title: '!solve', name: 'Solve algebraic expression for a given variable', description: 'Solve algebraic expression for a given variable', usage: '!solve [expression] [variable]', topic: 'Math & Stats', icon: '/icon/bang/math.svg' },
  { trigger: 'yt', names: ['yt', 'youtube'], title: '!yt', name: 'YouTube', description: 'YouTube — www.youtube.com', destination: 'https://www.youtube.com/?q=%s', topic: 'duckduckgo', icon: 'https://icons.duckduckgo.com/ip3/www.youtube.com.ico' },
  { trigger: 'track', names: ['track'], title: '!track', name: 'Track a shipment with 17TRACK', description: 'Track a shipment with 17TRACK', usage: '!track [number]', topic: 'Lookups & Sites', icon: '/icon/bang/lookup.svg' },
];

t.test('fuzzy search matches names, descriptions, and ranks name hits first', async t => {
  const solve = searchBangs('solv', ENTRIES);
  t.equal(solve[0]?.trigger, 'solve', 'prefix match');
  t.equal(searchBangs('shipment', ENTRIES)[0]?.trigger, 'track', 'description words match');
  t.equal(searchBangs('youtube', ENTRIES)[0]?.trigger, 'yt');
  const both = searchBangs('quantum solv', [{ ...ENTRIES[0], description: 'quantum algebra' } as BangEntry]);
  t.equal(both[0]?.trigger, 'solve', 'multi-word AND across name and description');
  t.same(searchBangs('zzz', ENTRIES), []);
  t.equal(searchBangs('qunatum', [{ trigger: 'quantum', names: ['quantum'], title: '!quantum', name: 'q', description: 'q', topic: 't', icon: '' }])[0]?.trigger, 'quantum', '2-edit fuzzy for long words');
});

t.test('catalog entries carry ddg destinations with %s', async t => {
  const entries = catalogEntries([{ slugs: ['solve'], usage: '!solve [expression] [variable]', description: 'Solve it', topic: 'Math & Stats' }], [['yt', 'YouTube', 'www.youtube.com']]);
  const yt = entries.find(entry => entry.trigger === 'yt')!;
  t.equal(yt.destination, 'https://www.youtube.com/?q=%s');
  t.equal(yt.topic, 'duckduckgo');
  t.match(yt.icon, /icons\.duckduckgo\.com/);
  t.equal(entries.find(entry => entry.trigger === 'solve')?.icon, '/icon/bang/math.svg');
});

t.test('/bangs/data serves the full directory; /bangs/settings keeps cookie config', async t => {
  const app = Fastify();
  await app.register(bangs);
  await app.register(search);
  t.teardown(() => app.close());
  const data = (await app.inject('/bangs/data')).json();
  t.ok(data.docs.length > 90, `emu bang docs: ${data.docs.length}`);
  t.ok(data.ddg.length > 10000, `ddg bangs: ${data.ddg.length}`);
  t.ok(data.topics.includes('Math & Stats') && data.topics.includes('duckduckgo') === false);
  t.ok(data.docs.find((doc: { slugs: string[] }) => doc.slugs[0] === 'list'));
  const redirect = await app.inject({ url: '/search?q=' + encodeURIComponent('!list quantum 2') });
  t.equal(redirect.statusCode, 302);
  t.equal(redirect.headers.location, '/bangs?q=quantum&page=2');
  const bare = await app.inject({ url: '/search?q=' + encodeURIComponent('!list') });
  t.equal(bare.headers.location, '/bangs');
  const paged = await app.inject({ url: '/search?q=' + encodeURIComponent('!list 2') });
  t.equal(paged.headers.location, '/bangs?page=2', 'a bare number is a page, not a query');
  t.ok((await app.inject('/bangs/settings')).json().defaults.length > 0);
});
