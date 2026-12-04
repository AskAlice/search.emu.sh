import { getBangs } from './suggestions';
import { expandSolveBang } from './providers/solve';
import ddgBangs from './suggestions/ddg-bangs.json';
import type { RichSuggestion } from './rich';
import { topicIcon } from './bangSearch';

export interface BangDoc {
  /** Primary slug first; the rest are aliases handled by expandSolveBang. */
  slugs: string[];
  usage: string;
  description: string;
  topic: string;
  /** Args validity for non-SolveEngine bangs; SolveEngine bangs use expandSolveBang. */
  validate?: (arg: string) => boolean;
}

const domain = (arg: string) => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(arg.trim());

/** Every emu-native bang, grouped into topics for the /bangs directory. */
export const BANG_DOCS: BangDoc[] = [
  { slugs: ['list'], usage: '!list [query] [page]', description: 'Browse and fuzzy-search every DuckDuckGo and custom bang', topic: 'Search' },
  { slugs: ['redirect'], usage: '!redirect [url]', description: 'Redirect straight to a URL', topic: 'Search' },
  { slugs: ['gh'], usage: '!gh [owner/repo]', description: 'Open and inspect a GitHub repository', topic: 'Lookups & Sites', validate: (a) => /^[^/\s]+\/[^/\s]+$/.test(a.trim()) },
  { slugs: ['mdn'], usage: '!mdn [query]', description: 'Search MDN Web Docs', topic: 'Lookups & Sites', validate: (a) => Boolean(a.trim()) },
  { slugs: ['track'], usage: '!track [number]', description: 'Track a shipment with 17TRACK', topic: 'Lookups & Sites', validate: (a) => Boolean(a.trim()) },
  { slugs: ['flight'], usage: '!flight [flight code]', description: 'Look up a flight on FlightAware', topic: 'Lookups & Sites', validate: (a) => Boolean(a.trim()) },
  { slugs: ['rdap'], usage: '!rdap [domain]', description: 'Look up domain registration with RDAP', topic: 'Lookups & Sites', validate: domain },
  { slugs: ['ssl'], usage: '!ssl [domain]', description: 'Inspect a domain TLS certificate', topic: 'Lookups & Sites', validate: domain },
  { slugs: ['mailcheck'], usage: '!mailcheck [domain] [selector]', description: 'Check MX, SPF, DMARC, and optional DKIM records', topic: 'Lookups & Sites', validate: (a) => domain(a.split(/\s+/)[0] ?? '') },
  { slugs: ['ebo', 'ebayorders'], usage: '!ebo [query]', description: 'Search your eBay purchase history', topic: 'Orders', validate: (a) => Boolean(a.trim()) },
  { slugs: ['orders', 'o'], usage: '!orders [site] [query]', description: 'Search order history across shops (Amazon, eBay, Temu…)', topic: 'Orders', validate: (a) => Boolean(a.trim()) },

  { slugs: ['hosts'], usage: '!hosts [cidr]', description: 'List hosts in an IP range', topic: 'Networking' },
  { slugs: ['network'], usage: '!network [ip/prefix]', description: 'Network address of an IP range', topic: 'Networking' },
  { slugs: ['broadcast'], usage: '!broadcast [ip/prefix]', description: 'Broadcast address of an IP range', topic: 'Networking' },
  { slugs: ['netmask'], usage: '!netmask [ip/prefix]', description: 'Netmask of an IP range', topic: 'Networking' },
  { slugs: ['upper'], usage: '!upper [text]', description: 'Uppercase text', topic: 'Text' },
  { slugs: ['lower'], usage: '!lower [text]', description: 'Lowercase text', topic: 'Text' },
  { slugs: ['title', 'titlecase'], usage: '!title [text]', description: 'Title Case text', topic: 'Text' },
  { slugs: ['camel', 'camelcase'], usage: '!camel [text]', description: 'Convert text to camelCase', topic: 'Text' },
  { slugs: ['slug'], usage: '!slug [text]', description: 'URL-slugify text', topic: 'Text' },
  { slugs: ['len', 'length'], usage: '!len [text]', description: 'Character count of text', topic: 'Text' },
  { slugs: ['wc', 'words'], usage: '!wc [text]', description: 'Word count of text', topic: 'Text' },
  { slugs: ['rev', 'reverse'], usage: '!rev [text]', description: 'Reverse text', topic: 'Text' },
  { slugs: ['trim'], usage: '!trim [text]', description: 'Trim surrounding whitespace', topic: 'Text' },
  { slugs: ['replace'], usage: '!replace [find] [replacement] [text]', description: 'Replace text', topic: 'Text' },
  { slugs: ['b64', 'base64'], usage: '!base64 [encode|decode] [text]', description: 'Base64 encode or decode', topic: 'Encoding & Hashing' },
  { slugs: ['unb64'], usage: '!unb64 [text]', description: 'Decode base64', topic: 'Encoding & Hashing' },
  { slugs: ['url'], usage: '!url [text]', description: 'URL-encode text', topic: 'Encoding & Hashing' },
  { slugs: ['unurl'], usage: '!unurl [text]', description: 'URL-decode text', topic: 'Encoding & Hashing' },
  { slugs: ['hexbytes'], usage: '!hexbytes [text]', description: 'Hex bytes of text', topic: 'Encoding & Hashing' },
  { slugs: ['unhexbytes'], usage: '!unhexbytes [hex]', description: 'Text from hex bytes', topic: 'Encoding & Hashing' },
  { slugs: ['jwt'], usage: '!jwt [token]', description: 'Decode a JWT payload', topic: 'Encoding & Hashing' },
  { slugs: ['sha256'], usage: '!sha256 [text]', description: 'SHA-256 hash of text', topic: 'Encoding & Hashing' },
  { slugs: ['sha512'], usage: '!sha512 [text]', description: 'SHA-512 hash of text', topic: 'Encoding & Hashing' },
  { slugs: ['sha1'], usage: '!sha1 [text]', description: 'SHA-1 hash of text', topic: 'Encoding & Hashing' },
  { slugs: ['md5'], usage: '!md5 [text]', description: 'MD5 hash of text', topic: 'Encoding & Hashing' },
  { slugs: ['crc32'], usage: '!crc32 [text]', description: 'CRC32 checksum of text', topic: 'Encoding & Hashing' },
  { slugs: ['number'], usage: '!number [0x..|0b..|value]', description: 'Convert hex, binary, or octal to a number', topic: 'Encoding & Hashing' },
  { slugs: ['hex'], usage: '!hex [number]', description: 'Number as hexadecimal', topic: 'Encoding & Hashing' },
  { slugs: ['bin'], usage: '!bin [number]', description: 'Number as binary', topic: 'Encoding & Hashing' },
  { slugs: ['oct'], usage: '!oct [number]', description: 'Number as octal', topic: 'Encoding & Hashing' },
  { slugs: ['randhex'], usage: '!randhex [length]', description: 'Random hex string', topic: 'Encoding & Hashing' },
  { slugs: ['contrast'], usage: '!contrast [color] [color]', description: 'Contrast ratio between two colors', topic: 'Colors' },
  { slugs: ['wcag'], usage: '!wcag [color] [color]', description: 'WCAG level for a color pair', topic: 'Colors' },
  { slugs: ['readable'], usage: '!readable [color]', description: 'Readable text color on a background', topic: 'Colors' },
  { slugs: ['mix'], usage: '!mix [color] [color]', description: 'Mix two colors', topic: 'Colors' },
  { slugs: ['lighten'], usage: '!lighten [color] [pct]', description: 'Lighten a color', topic: 'Colors' },
  { slugs: ['darken'], usage: '!darken [color] [pct]', description: 'Darken a color', topic: 'Colors' },
  { slugs: ['invert'], usage: '!invert [color]', description: 'Invert a color', topic: 'Colors' },
  { slugs: ['amounts'], usage: '!amounts [text]', description: 'Total of currency amounts in pasted text', topic: 'Dev & Paste' },
  { slugs: ['nums'], usage: '!nums [text]', description: 'Total of numbers in pasted text', topic: 'Dev & Paste' },
  { slugs: ['qs'], usage: '!qs [url]', description: 'Parse query-string parameters from a URL', topic: 'Dev & Paste' },
  { slugs: ['dl'], usage: '!dl [size] [speed]', description: 'Download time estimate', topic: 'Dev & Paste' },
  { slugs: ['resize'], usage: '!resize [width] [target]', description: 'Scale a dimension proportionally', topic: 'Dev & Paste' },
  { slugs: ['vs'], usage: '!vs [a] [b]', description: 'Compare two values', topic: 'Dev & Paste' },
  { slugs: ['mortgage'], usage: '!mortgage [principal] [years] [rate]', description: 'Monthly mortgage repayment', topic: 'Finance & Shopping' },
  { slugs: ['compound'], usage: '!compound [principal] [years] [rate]', description: 'Compound interest growth', topic: 'Finance & Shopping' },
  { slugs: ['inflation'], usage: '!inflation [amount] [fromYear] [toYear]', description: 'Inflation-adjusted value', topic: 'Finance & Shopping' },
  { slugs: ['save'], usage: '!save [goal] [monthly|duration]', description: 'Savings plan: time to a goal or the monthly amount', topic: 'Finance & Shopping' },
  { slugs: ['split'], usage: '!split [total] [people]', description: 'Split a bill evenly', topic: 'Finance & Shopping' },
  { slugs: ['tip'], usage: '!tip [total] [pct]', description: 'Add a tip', topic: 'Finance & Shopping' },
  { slugs: ['tax'], usage: '!tax [amount] [pct]', description: 'Add sales tax', topic: 'Finance & Shopping' },
  { slugs: ['pretax'], usage: '!pretax [total] [pct]', description: 'Remove sales tax', topic: 'Finance & Shopping' },
  { slugs: ['takehome'], usage: '!takehome [salary]', description: 'US/Colorado take-home pay', topic: 'Finance & Shopping' },
  { slugs: ['sum'], usage: '!sum [n] [n] …', description: 'Sum numbers', topic: 'Math & Stats' },
  { slugs: ['min'], usage: '!min [n] [n] …', description: 'Smallest of the numbers', topic: 'Math & Stats' },
  { slugs: ['max'], usage: '!max [n] [n] …', description: 'Largest of the numbers', topic: 'Math & Stats' },
  { slugs: ['stdev'], usage: '!stdev [n] [n] …', description: 'Standard deviation', topic: 'Math & Stats' },
  { slugs: ['solve'], usage: '!solve [expression] [variable]', description: 'Solve algebraic expression for a given variable', topic: 'Math & Stats' },
  { slugs: ['expand'], usage: '!expand [expression]', description: 'Expand an expression', topic: 'Math & Stats' },
  { slugs: ['integral'], usage: '!integral [fn] [from] [to] [variable]', description: 'Definite integral', topic: 'Math & Stats' },
  { slugs: ['frac'], usage: '!frac [value]', description: 'Value as a fraction', topic: 'Math & Stats' },
  { slugs: ['shuffle'], usage: '!shuffle [item] [item] …', description: 'Shuffle a list', topic: 'Math & Stats' },
  { slugs: ['median'], usage: '!median [n] [n] …', description: 'Median of numbers', topic: 'Math & Stats' },
  { slugs: ['avg', 'average'], usage: '!avg [n] [n] …', description: 'Average of numbers', topic: 'Math & Stats' },
  { slugs: ['area'], usage: '!area [shape] [dims…]', description: 'Area of a shape', topic: 'Math & Stats' },
  { slugs: ['vol', 'volume'], usage: '!vol [shape] [dims…]', description: 'Volume of a shape', topic: 'Math & Stats' },
  { slugs: ['roman'], usage: '!roman [number]', description: 'Number as Roman numerals', topic: 'Math & Stats' },
  { slugs: ['ordinal'], usage: '!ordinal [number]', description: 'Number as an ordinal', topic: 'Math & Stats' },
  { slugs: ['words-num', 'spell'], usage: '!spell [number]', description: 'Number as words', topic: 'Math & Stats' },
  { slugs: ['prime'], usage: '!prime [n]', description: 'Primality check', topic: 'Math & Stats' },
  { slugs: ['factor'], usage: '!factor [n]', description: 'Prime factorization', topic: 'Math & Stats' },
  { slugs: ['ratio'], usage: '!ratio [a] [b]', description: 'Ratio of two numbers', topic: 'Math & Stats' },
  { slugs: ['bmi'], usage: '!bmi [weight] [height]', description: 'Body mass index', topic: 'Health' },
  { slugs: ['pace'], usage: '!pace [distance] [time]', description: 'Running pace', topic: 'Health' },
  { slugs: ['unix', 'time', 'ts'], usage: '!time [epoch|date]', description: 'Unix timestamp ⇄ date', topic: 'Dates & Time' },
  { slugs: ['tz'], usage: '!tz [hh:mm am|pm] [fromZone] [toZone]', description: 'Time-zone conversion', topic: 'Dates & Time' },
  { slugs: ['overlap'], usage: '!overlap [zone] [range] [zone] [range]', description: 'Overlap of meeting times across zones', topic: 'Dates & Time' },
  { slugs: ['weekday'], usage: '!weekday [date]', description: 'Day of week for a date', topic: 'Dates & Time' },
  { slugs: ['weeknum'], usage: '!weeknum [date]', description: 'ISO week number of a date', topic: 'Dates & Time' },
  { slugs: ['daysuntil'], usage: '!daysuntil [date]', description: 'Days until a date', topic: 'Dates & Time' },
  { slugs: ['daysbetween'], usage: '!daysbetween [date] [date]', description: 'Days between two dates', topic: 'Dates & Time' },
  { slugs: ['workdays'], usage: '!workdays [date] [date]', description: 'Working days between two dates', topic: 'Dates & Time' },
  { slugs: ['age'], usage: '!age [date]', description: 'Age from a birth date', topic: 'Dates & Time' },
  { slugs: ['drive'], usage: '!drive [distance] [speed] [cost]', description: 'Driving cost estimate', topic: 'Travel' },
  { slugs: ['pick'], usage: '!pick [item] [item] …', description: 'Pick a random item from a list', topic: 'Random' },
  { slugs: ['roll'], usage: '!roll [min] [max]', description: 'Random number in a range', topic: 'Random' },
  { slugs: ['uuid'], usage: '!uuid', description: 'Random UUID', topic: 'Random' },
  { slugs: ['coin'], usage: '!coin', description: 'Flip a coin', topic: 'Random' },
];

export const BANG_TOPICS: string[] = [...new Set(BANG_DOCS.map((doc) => doc.topic))];

const usageOf = (doc: BangDoc): string => `${doc.description}. Usage: ${doc.usage}`;
const iconFor = (doc: BangDoc): string => `/icon/bang/${topicIcon(doc.topic)}.svg`;

/**
 * Help rows for `!bang` queries: partial prefixes discover every matching bang
 * (emu-native, custom cookie, and DuckDuckGo), and a known bang whose arguments
 * fail validation gets one diagnostic row explaining the expected syntax.
 * Returns null when nothing applies so the normal suggestion flow continues.
 */
export function bangHelpSuggestions(q: string, cookie = ''): RichSuggestion[] | null {
  const m = q.trim().match(/^!([a-z0-9_-]*)(?:\s+([\s\S]+))?$/i);
  if (!m || !m[1]) return null;
  const slug = m[1].toLowerCase();
  const arg = (m[2] ?? '').trim();
  if (slug === 'list') return null; // '!list' has its own suggestion handler

  if (!arg) {
    const rows: RichSuggestion[] = [];
    const docs = BANG_DOCS.filter((doc) => doc.slugs.some((s) => s.startsWith(slug)));
    docs.sort((a, b) => Number(b.slugs[0] === slug) - Number(a.slugs[0] === slug) || a.slugs[0].localeCompare(b.slugs[0]));
    for (const doc of docs.slice(0, 8)) {
      rows.push({
        suggestion: doc.usage, title: `!${doc.slugs[0]}`, annotation: usageOf(doc),
        image: iconFor(doc),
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
          suggestion: `!${trigger} [query]`, title: `!${trigger}`,
          annotation: `${name} — ${domain}`, relevance: 7460 - i,
          image: `https://icons.duckduckgo.com/ip3/${domain}.ico`,
        }));
    }
    return rows.length ? rows : null;
  }

  if (/[\n;]/.test(arg)) return null;
  const doc = BANG_DOCS.find((d) => d.slugs.includes(slug));
  if (!doc) return null;
  const valid = doc.validate ? doc.validate(arg) : Boolean(expandSolveBang(q.trim()));
  if (valid) return null;
  return [{
    suggestion: doc.usage,
    title: `!${doc.slugs[0]}`,
    annotation: `${usageOf(doc)} · “${arg.slice(0, 40)}” is not valid syntax — check the expression and required parameters`,
    relevance: 9200,
    image: iconFor(doc),
  }];
}
