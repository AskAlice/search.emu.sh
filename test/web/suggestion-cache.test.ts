import { test } from 'tap'
import { readAppearances, useStorage, writeAppearances } from '../../src/web/suggestionCache'

function memoryStorage() {
  const map = new Map<string, string>()
  useStorage({ getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value) } })
}

test('remembers the rendered appearance of a query', (t) => {
  memoryStorage()
  t.equal(readAppearances('5 btc'), null)
  writeAppearances('5 btc', [
    { suggestion: '5 btc', tag: 'Answer', tone: 'text-gold', title: '5 BTC', sub: '$98,000', detail: { i: 'https://x/i.png', dc: '#f7931a' } },
  ])
  const rows = readAppearances('5 btc')
  t.equal(rows?.length, 1)
  t.equal(rows?.[0].title, '5 BTC')
  t.equal(rows?.[0].detail?.dc, '#f7931a')
  t.end()
})

test('evicts the oldest queries once the cache overflows', (t) => {
  memoryStorage()
  for (let i = 0; i < 205; i++) {
    writeAppearances(`q${i}`, [{ suggestion: `q${i}`, tag: 'Search', tone: 'text-muted', title: `q${i}`, sub: '' }])
  }
  t.equal(readAppearances('q0'), null)
  t.equal(readAppearances('q204')?.length, 1)
  t.end()
})
