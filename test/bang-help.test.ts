import { test } from 'tap'
import { bangHelpSuggestions } from '../src/bangHelp'

test('partial bang prefix discovers matching bangs with usage', (t) => {
  const rows = bangHelpSuggestions('!solv')!
  t.ok(rows.length > 0)
  const solve = rows.find((r) => r.title === '!solve')
  t.equal(solve?.suggestion, '!solve [expression] [variable]')
  t.match(solve?.annotation ?? '', /Solve algebraic expression for a given variable\. Usage: !solve \[expression\] \[variable\]/)
  t.end()
})

test('bare bang shows description and syntax, exact match first', (t) => {
  const rows = bangHelpSuggestions('!solve')!
  t.equal(rows[0].title, '!solve')
  t.equal(rows[0].relevance, 4700)
  t.match(rows[0].annotation!, /Usage: !solve \[expression\] \[variable\]/)
  t.end()
})

test('invalid args get one diagnostic row explaining the syntax', (t) => {
  const rows = bangHelpSuggestions('!solve abcd')!
  t.equal(rows.length, 1)
  t.equal(rows[0].suggestion, '!solve [expression] [variable]')
  t.match(rows[0].annotation!, /is not valid syntax — check the expression and required parameters/)
  t.equal(rows[0].relevance, 9200)
  t.end()
})

test('valid usage stays out of the way', (t) => {
  t.equal(bangHelpSuggestions('!solve 5x+a=0 a'), null)
  t.equal(bangHelpSuggestions('!tax 100'), null)
  t.ok(bangHelpSuggestions('!uuid'))
  t.end()
})

test('multi-line solve sessions fall through', (t) => {
  t.equal(bangHelpSuggestions('!solve a=1 ; b=2'), null)
  t.end()
})

test('bare ! keeps the existing COMMANDS discovery', (t) => {
  t.equal(bangHelpSuggestions('!'), null)
  t.end()
})

test('custom cookie bangs appear in discovery', (t) => {
  const cookie = 'emu_bangs=' + encodeURIComponent(JSON.stringify([
    { name: 'hoo', aliases: [], url: 'https://example.com/?q=~QUERYHERE~', description: 'My hoo bang' },
  ]))
  const rows = bangHelpSuggestions('!hoo', cookie)!
  t.ok(rows.some((r) => r.title === '!hoo' && (r.annotation ?? '').includes('My hoo bang')))
  t.end()
})

test('ddg bangs appear for prefix matches', (t) => {
  const rows = bangHelpSuggestions('!y')!
  t.ok(rows.some((r) => r.title === '!yt'))
  t.end()
})

test('unknown bang with args falls through', (t) => {
  t.equal(bangHelpSuggestions('!definitelynotabang xyz'), null)
  t.end()
})
