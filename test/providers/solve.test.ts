import { test } from 'tap';
import { clearLocalSolveSessions, evaluateSolve, SOLVE_TTL_MS, splitSolveLines } from '../../src/providers/solve';

test('splitSolveLines splits on ; outside brackets and quotes', async t => {
  t.same(
    splitSolveLines(':price = £320,000; :deposit = £32,000;:loan = price - deposit'),
    [':price = £320,000', ':deposit = £32,000', ':loan = price - deposit']
  );
  t.same(
    splitSolveLines('[1, 2; 3, 4] * [5, 6; 7, 8]'),
    ['[1, 2; 3, 4] * [5, 6; 7, 8]']
  );
});

test('multi-step freelance week tags and rates work across queries in one session', async t => {
  clearLocalSolveSessions();
  const sid = 'sess-freelance';
  const t0 = 1_700_000_000_000;

  // Simulate typing forward in omnibox (prefix edits replace draft without double-counting)
  await evaluateSolve('6h', sid, { now: t0 });
  const r1 = await evaluateSolve('6h00m #client-a', sid, { now: t0 + 500 });
  t.equal(r1?.answer, '360 minutes');

  const r2 = await evaluateSolve('3h30m #client-a', sid, { now: t0 + 2000 });
  t.equal(r2?.answer, '210 minutes');

  const r3 = await evaluateSolve('total of #client-a in hours at $65/hour', sid, { now: t0 + 4000 });
  t.equal(r3?.answer, '$617.50');
  t.equal(r3?.contextSummary, '1 category in context: #client-a');

  const prev = await evaluateSolve('prev', sid, { now: t0 + 5000 });
  t.equal(prev?.answer, '$617.50');
});

test('variables, semicolon newlines, prev, clear, and 3-minute expiry', async t => {
  clearLocalSolveSessions();
  const sid = 'sess-house';
  const t0 = 1_700_000_000_000;

  // Single semicolon-delimited query returns all expression results separated by `; `
  const multi = await evaluateSolve('2 + 2 * 10; 10 plus 5 times 2; 17 mod 2;', 'sess-multi', { now: t0 });
  t.equal(multi?.answer, '22; 20; 1');

  const oneShot = await evaluateSolve(':price = £320,000; :deposit = £32,000;:loan = price - deposit', 'sess-oneshot', { now: t0 });
  t.equal(oneShot?.answer, '£320,000.00; £32,000.00; £288,000.00');
  t.equal(oneShot?.contextSummary, '3 variables in context: price, deposit, loan');

  const mixed = await evaluateSolve('rate = $65; 2h00m #client-a; 3h00m #client-b; total of #client-a in hours at $65/hour', 'sess-mixed', { now: t0 });
  t.equal(mixed?.answer, '$65.00; 120 minutes; 180 minutes; $130.00');
  t.equal(mixed?.contextSummary, '1 variable, 2 categories in context: rate, #client-a, #client-b');

  // Separate queries in one session
  await evaluateSolve(':price = £320,000', sid, { now: t0 });
  await evaluateSolve(':deposit = £32,000', sid, { now: t0 + 1000 });
  const loan = await evaluateSolve(':loan = price - deposit', sid, { now: t0 + 2000 });
  t.equal(loan?.answer, '£288,000.00');

  const minus500 = await evaluateSolve('prev - 500', sid, { now: t0 + 2200 });
  t.equal(minus500?.answer, '£287,500.00');

  // Another session is isolated
  const isolated = await evaluateSolve('prev', 'sess-other', { now: t0 + 2500 });
  t.equal(isolated, undefined);

  // `clear` wipes context
  const cleared = await evaluateSolve('clear', sid, { now: t0 + 3000 });
  t.equal(cleared?.cleared, true);
  const afterClear = await evaluateSolve('prev', sid, { now: t0 + 4000 });
  t.equal(afterClear, undefined);

  // 3-minute expiry
  await evaluateSolve(':x = 42', sid, { now: t0 + 10_000 });
  const expired = await evaluateSolve('x + 1', sid, { now: t0 + 10_000 + SOLVE_TTL_MS + 1 });
  t.equal(expired, undefined);
});

test('skips plain searches, bangs, IPs, bare numbers, and hex colors', async t => {
  clearLocalSolveSessions();
  const sid = 'sess-skip';
  for (const q of ['hello world', 'brad pitt', '!orders cable', '8.8.8.8', '1730000000', '#de5833', '42']) {
    t.equal(await evaluateSolve(q, sid), undefined, `should skip ${q}`);
  }
});

test('extracts Colour swatches and Chart xy JSON arrays', async t => {
  clearLocalSolveSessions();
  const col = await evaluateSolve('lighten(#3366cc, 20%)', 'sess-color');
  t.equal(col?.colors?.[0]?.hex, '#85A3E0');
  t.equal(col?.colors?.[0]?.rgb, 'rgb(133, 163, 224)');
  t.match(col?.colors?.[0]?.hsl, /^hsl\(/);

  const multiCol = await evaluateSolve('lighten(#3366cc, 20%); mix(#ff0000, #0000ff); contrast(#ffffff, #000000)', 'sess-multicolor');
  t.same(multiCol?.colors?.map((c) => c.hex), ['#85A3E0', '#800080']);

  const chart = await evaluateSolve('plot x^2 from -3 to 3', 'sess-plot');
  t.ok(chart?.chart, 'returns chart metadata');
  const parsed = JSON.parse(chart!.answer);
  t.ok(Array.isArray(parsed) && parsed.length > 10, 'answer is JSON array of [x, y] points');
  t.same(parsed[0], [-3, 9]);
  t.same(parsed[parsed.length - 1], [3, 9]);
});

test('solve bangs translate to SolveEngine syntax cleanly', async t => {
  clearLocalSolveSessions();
  const cases: [string, string][] = [
    ['!hosts 192.168.1.0/24', '254'],
    ['!network 2001:db8:85a3::8a2e:370:7334/64', '2001:db8:85a3::'],
    ['!upper hello world', 'HELLO WORLD'],
    ['!lower HELLO WORLD', 'hello world'],
    ['!length hello world', '11'],
    ['!words the quick brown fox', '4'],
    ['!reverse hello', 'olleh'],
    ['!trim   spaced out  ', 'spaced out'],
    ['!replace a @ banana', 'b@n@n@'],
    ['!title the lord of the rings', 'The Lord Of The Rings'],
    ['!camel hello_world foo-bar', 'helloWorldFooBar'],
    ['!bmi 70 kg 175 cm', '22.86'],
    ['!pace 10 km 50 min', '5:00 /km'],
    ['!base64 hello', 'aGVsbG8='],
    ['!base64 decode aGVsbG8=', 'hello'],
    ['!number 0xFF', '255'],
    ['!number deadbeef', '3,735,928,559'],
    ['!hex 255', '0xFF'],
    ['!bin 255', '0b11111111'],
    ['!oct 255', '0o377'],
    ['!broadcast 192.168.1.0/24', '192.168.1.255'],
    ['!netmask 192.168.1.0/24', '255.255.255.0'],
    ['!slug Hello, World!', 'hello-world'],
    ['!sha256 hello', '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'],
    ['!md5 hello', '5d41402abc4b2a76b9719d911017c592'],
    ['!contrast #ffffff,#767676', '4.54'],
    ['!contrast #ffffff, #767676', '4.54'],
    ['!contrast #ffffff #767676', '4.54'],
    ['!readable #3366cc', '#ffffff'],
    ['!mix #ff0000,#0000ff', '#800080'],
    ['!lighten #3366cc 20', '#85a3e0'],
    ['!invert #ff0000', '#00ffff'],
    ['!ratio 1920,1080', '16:9'],
    ['!ratio 1920 1080', '16:9'],
    ['!prime 97', 'true'],
    ['!factor 360', '2^3 * 3^2 * 5'],
    ['!roman 2024', 'MMXXIV'],
    ['!ordinal 22', '22nd'],
    ['!spell 105', 'one hundred and five'],
    ['!average 50 50 20 50 2', '34.40'],
    ['!average 50,50,30,20,10', '32'],
  ];
  for (const [q, expected] of cases) {
    const res = await evaluateSolve(q, 'sess-bangs');
    t.equal(res?.answer, expected, q);
  }
  for (const alias of ['!unix', '!ts', '!time']) {
    const toTs = await evaluateSolve(`${alias} 2024-03-09`, 'sess-ts');
    t.match(toTs?.answer, /^1,709,\d{3},\d{3}$/, `${alias} date -> unix`);
    const toDate = await evaluateSolve(`${alias} 1710000000`, 'sess-ts');
    t.match(toDate?.answer, /2024/, `${alias} unix -> date`);
  }

  // Partial validity: if one expression in a `;` query is invalid, valid ones still render
  clearLocalSolveSessions();
  const partial = await evaluateSolve('average(50,50,30,20,10); not valid syntax ???', 'sess-partial');
  t.equal(partial?.answer, '32');

  // Bangs also work on later lines inside `;`-separated queries
  clearLocalSolveSessions();
  const multiBang = await evaluateSolve('average(50,50,30,20,10); !average 50 50 20 50 2', 'sess-multibang');
  t.equal(multiBang?.answer, '32; 34.40');
});
