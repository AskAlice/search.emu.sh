import { getBangs } from './suggestions';
import { expandSolveBang } from './providers/solve';
import ddgBangs from './suggestions/ddg-bangs.json';
import type { RichSuggestion } from './rich';

export interface BangDoc {
  /** Primary slug first; the rest are aliases handled by expandSolveBang. */
  slugs: string[];
  usage: string;
  description: string;
}

/** Every SolveEngine !bang, with the syntax shown when a query is partial or invalid. */
export const BANG_DOCS: BangDoc[] = [
  { slugs: ['hosts'], usage: '!hosts [cidr]', description: 'List hosts in an IP range' },
  { slugs: ['network'], usage: '!network [ip/prefix]', description: 'Network address of an IP range' },
  { slugs: ['broadcast'], usage: '!broadcast [ip/prefix]', description: 'Broadcast address of an IP range' },
  { slugs: ['netmask'], usage: '!netmask [ip/prefix]', description: 'Netmask of an IP range' },
  { slugs: ['upper'], usage: '!upper [text]', description: 'Uppercase text' },
  { slugs: ['lower'], usage: '!lower [text]', description: 'Lowercase text' },
  { slugs: ['title', 'titlecase'], usage: '!title [text]', description: 'Title Case text' },
  { slugs: ['camel', 'camelcase'], usage: '!camel [text]', description: 'Convert text to camelCase' },
  { slugs: ['slug'], usage: '!slug [text]', description: 'URL-slugify text' },
  { slugs: ['len', 'length'], usage: '!len [text]', description: 'Character count of text' },
  { slugs: ['wc', 'words'], usage: '!wc [text]', description: 'Word count of text' },
  { slugs: ['rev', 'reverse'], usage: '!rev [text]', description: 'Reverse text' },
  { slugs: ['trim'], usage: '!trim [text]', description: 'Trim surrounding whitespace' },
  { slugs: ['replace'], usage: '!replace [find] [replacement] [text]', description: 'Replace text' },
  { slugs: ['b64', 'base64'], usage: '!base64 [encode|decode] [text]', description: 'Base64 encode or decode' },
  { slugs: ['unb64'], usage: '!unb64 [text]', description: 'Decode base64' },
  { slugs: ['url'], usage: '!url [text]', description: 'URL-encode text' },
  { slugs: ['unurl'], usage: '!unurl [text]', description: 'URL-decode text' },
  { slugs: ['hexbytes'], usage: '!hexbytes [text]', description: 'Hex bytes of text' },
  { slugs: ['unhexbytes'], usage: '!unhexbytes [hex]', description: 'Text from hex bytes' },
  { slugs: ['jwt'], usage: '!jwt [token]', description: 'Decode a JWT payload' },
  { slugs: ['sha256'], usage: '!sha256 [text]', description: 'SHA-256 hash of text' },
  { slugs: ['sha512'], usage: '!sha512 [text]', description: 'SHA-512 hash of text' },
  { slugs: ['sha1'], usage: '!sha1 [text]', description: 'SHA-1 hash of text' },
  { slugs: ['md5'], usage: '!md5 [text]', description: 'MD5 hash of text' },
  { slugs: ['crc32'], usage: '!crc32 [text]', description: 'CRC32 checksum of text' },
  { slugs: ['number'], usage: '!number [0x..|0b..|value]', description: 'Convert hex, binary, or octal to a number' },
  { slugs: ['hex'], usage: '!hex [number]', description: 'Number as hexadecimal' },
  { slugs: ['bin'], usage: '!bin [number]', description: 'Number as binary' },
  { slugs: ['oct'], usage: '!oct [number]', description: 'Number as octal' },
  { slugs: ['randhex'], usage: '!randhex [length]', description: 'Random hex string' },
  { slugs: ['contrast'], usage: '!contrast [color] [color]', description: 'Contrast ratio between two colors' },
  { slugs: ['wcag'], usage: '!wcag [color] [color]', description: 'WCAG level for a color pair' },
  { slugs: ['readable'], usage: '!readable [color]', description: 'Readable text color on a background' },
  { slugs: ['mix'], usage: '!mix [color] [color]', description: 'Mix two colors' },
  { slugs: ['lighten'], usage: '!lighten [color] [pct]', description: 'Lighten a color' },
  { slugs: ['darken'], usage: '!darken [color] [pct]', description: 'Darken a color' },
  { slugs: ['invert'], usage: '!invert [color]', description: 'Invert a color' },
  { slugs: ['amounts'], usage: '!amounts [text]', description: 'Total of currency amounts in pasted text' },
  { slugs: ['nums'], usage: '!nums [text]', description: 'Total of numbers in pasted text' },
  { slugs: ['qs'], usage: '!qs [url]', description: 'Parse query-string parameters from a URL' },
  { slugs: ['dl'], usage: '!dl [size] [speed]', description: 'Download time estimate' },
  { slugs: ['resize'], usage: '!resize [width] [target]', description: 'Scale a dimension proportionally' },
  { slugs: ['vs'], usage: '!vs [a] [b]', description: 'Compare two values' },
  { slugs: ['mortgage'], usage: '!mortgage [principal] [years] [rate]', description: 'Monthly mortgage repayment' },
  { slugs: ['compound'], usage: '!compound [principal] [years] [rate]', description: 'Compound interest growth' },
  { slugs: ['inflation'], usage: '!inflation [amount] [fromYear] [toYear]', description: 'Inflation-adjusted value' },
  { slugs: ['save'], usage: '!save [goal] [monthly|duration]', description: 'Savings plan: time to a goal or the monthly amount' },
  { slugs: ['split'], usage: '!split [total] [people]', description: 'Split a bill evenly' },
  { slugs: ['tip'], usage: '!tip [total] [pct]', description: 'Add a tip' },
  { slugs: ['tax'], usage: '!tax [amount] [pct]', description: 'Add sales tax' },
  { slugs: ['pretax'], usage: '!pretax [total] [pct]', description: 'Remove sales tax' },
  { slugs: ['takehome'], usage: '!takehome [salary]', description: 'US/Colorado take-home pay' },
  { slugs: ['sum'], usage: '!sum [n] [n] …', description: 'Sum numbers' },
  { slugs: ['min'], usage: '!min [n] [n] …', description: 'Smallest of the numbers' },
  { slugs: ['max'], usage: '!max [n] [n] …', description: 'Largest of the numbers' },
  { slugs: ['stdev'], usage: '!stdev [n] [n] …', description: 'Standard deviation' },
  { slugs: ['solve'], usage: '!solve [expression] [variable]', description: 'Solve algebraic expression for a given variable' },
  { slugs: ['expand'], usage: '!expand [expression]', description: 'Expand an expression' },
  { slugs: ['integral'], usage: '!integral [fn] [from] [to] [variable]', description: 'Definite integral' },
  { slugs: ['frac'], usage: '!frac [value]', description: 'Value as a fraction' },
  { slugs: ['shuffle'], usage: '!shuffle [item] [item] …', description: 'Shuffle a list' },
  { slugs: ['bmi'], usage: '!bmi [weight] [height]', description: 'Body mass index' },
  { slugs: ['pace'], usage: '!pace [distance] [time]', description: 'Running pace' },
  { slugs: ['avg', 'average'], usage: '!avg [n] [n] …', description: 'Average of numbers' },
  { slugs: ['median'], usage: '!median [n] [n] …', description: 'Median of numbers' },
  { slugs: ['unix', 'time', 'ts'], usage: '!time [epoch|date]', description: 'Unix timestamp ⇄ date' },
  { slugs: ['tz'], usage: '!tz [hh:mm am|pm] [fromZone] [toZone]', description: 'Time-zone conversion' },
  { slugs: ['overlap'], usage: '!overlap [zone] [range] [zone] [range]', description: 'Overlap of meeting times across zones' },
  { slugs: ['weekday'], usage: '!weekday [date]', description: 'Day of week for a date' },
  { slugs: ['weeknum'], usage: '!weeknum [date]', description: 'ISO week number of a date' },
  { slugs: ['daysuntil'], usage: '!daysuntil [date]', description: 'Days until a date' },
  { slugs: ['daysbetween'], usage: '!daysbetween [date] [date]', description: 'Days between two dates' },
  { slugs: ['drive'], usage: '!drive [distance] [speed] [cost]', description: 'Driving cost estimate' },
  { slugs: ['area'], usage: '!area [shape] [dims…]', description: 'Area of a shape' },
  { slugs: ['vol', 'volume'], usage: '!vol [shape] [dims…]', description: 'Volume of a shape' },
  { slugs: ['age'], usage: '!age [date]', description: 'Age from a birth date' },
  { slugs: ['workdays'], usage: '!workdays [date] [date]', description: 'Working days between two dates' },
  { slugs: ['roman'], usage: '!roman [number]', description: 'Number as Roman numerals' },
  { slugs: ['ordinal'], usage: '!ordinal [number]', description: 'Number as an ordinal' },
  { slugs: ['words-num', 'spell'], usage: '!spell [number]', description: 'Number as words' },
  { slugs: ['prime'], usage: '!prime [n]', description: 'Primality check' },
  { slugs: ['factor'], usage: '!factor [n]', description: 'Prime factorization' },
  { slugs: ['ratio'], usage: '!ratio [a] [b]', description: 'Ratio of two numbers' },
  { slugs: ['pick'], usage: '!pick [item] [item] …', description: 'Pick a random item from a list' },
  { slugs: ['roll'], usage: '!roll [min] [max]', description: 'Random number in a range' },
  { slugs: ['uuid'], usage: '!uuid', description: 'Random UUID' },
  { slugs: ['coin'], usage: '!coin', description: 'Flip a coin' },
];

const usageOf = (doc: BangDoc): string => `${doc.description}. Usage: ${doc.usage}`;

/**
 * Help rows for `!bang` queries: partial prefixes discover every matching bang
 * (SolveEngine, custom cookie, and DuckDuckGo), and a known bang whose arguments
 * fail to expand gets one diagnostic row explaining the expected syntax.
 * Returns null when nothing applies so the normal suggestion flow continues.
 */
export function bangHelpSuggestions(q: string, cookie = ''): RichSuggestion[] | null {
  const m = q.trim().match(/^!([a-z0-9_-]*)(?:\s+([\s\S]+))?$/i);
  if (!m || !m[1]) return null;
  const slug = m[1].toLowerCase();
  const arg = (m[2] ?? '').trim();

  if (!arg) {
    const rows: RichSuggestion[] = [];
    const docs = BANG_DOCS.filter((doc) => doc.slugs.some((s) => s.startsWith(slug)));
    docs.sort((a, b) => Number(b.slugs[0] === slug) - Number(a.slugs[0] === slug) || a.slugs[0].localeCompare(b.slugs[0]));
    for (const doc of docs.slice(0, 8)) {
      rows.push({
        suggestion: doc.usage, title: `!${doc.slugs[0]}`, annotation: usageOf(doc),
        relevance: doc.slugs[0] === slug ? 7600 : 7500 - rows.length,
      });
    }
    for (const bang of getBangs(cookie)) {
      const alias = bang.aliases.find((a) => a.startsWith(slug));
      if (!alias) continue;
      rows.push({
        suggestion: `!${alias} [query]`, title: `!${alias}`,
        annotation: `${bang.description}. Usage: !${alias} [query]`, relevance: 7480 - rows.length,
      });
    }
    if (slug.length >= 1) {
      (ddgBangs as string[][]).filter(([trigger]) => trigger.startsWith(slug)).slice(0, 5)
        .forEach(([trigger, name, domain], i) => rows.push({
          suggestion: `!${trigger} [query]`, title: `!${trigger}`, annotation: `${name} — ${domain}`, relevance: 7460 - i,
        }));
    }
    return rows.length ? rows : null;
  }

  if (/[\n;]/.test(arg)) return null;
  const doc = BANG_DOCS.find((d) => d.slugs.includes(slug));
  if (!doc) return null;
  if (expandSolveBang(q.trim())) return null;
  return [{
    suggestion: doc.usage,
    title: `!${doc.slugs[0]}`,
    annotation: `${usageOf(doc)} · “${arg.slice(0, 40)}” is not valid syntax — check the expression and required parameters`,
    relevance: 9200,
  }];
}
