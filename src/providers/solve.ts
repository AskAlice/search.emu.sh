import axios from 'axios';
import { createHash } from 'crypto';
import NodeCache from 'node-cache';
import { createEngine, formatValue, ValueType } from 'solve-engine';
import { hexToRgbHsl } from '../rich';
import { extractClientIp, parseUserAgent, recordRichHit } from '../telemetry';

export const SOLVE_TTL_MS = 3 * 60 * 1000;
const SOLVE_TTL_SEC = 180;
const MAX_LINES = 40;
const REDIS_TIMEOUT_MS = 150;

type Entry = { lines: string[]; raw: string; ts: number };
type SessionState = { committed: Entry[]; draft?: Entry };

export type SolveColor = { hex: string; rgb: string; hsl: string; expression: string };
export type SolveChart = { label: string; pointsJson: string; count: number };

export type SolveOutcome = {
  answer: string;
  expression: string;
  cleared?: boolean;
  linesUsed: number;
  contextSummary: string;
  colors?: SolveColor[];
  chart?: SolveChart;
};

const localSessions = new NodeCache({ stdTTL: SOLVE_TTL_SEC, checkperiod: 30, useClones: true, maxKeys: 2000 });
let sharedEngine: ReturnType<typeof createEngine> | undefined;

function getEngine() {
  return (sharedEngine ??= createEngine());
}

function redisCommand(command: (string | number)[], timeout = REDIS_TIMEOUT_MS) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return undefined;
  return axios
    .post(url, command, { timeout, headers: { Authorization: `Bearer ${token}` } })
    .then(({ data }) => data?.result)
    .catch(() => undefined);
}

/** Split query on `;` outside `[...]` brackets (preserving matrix syntax) and quotes. */
export function splitSolveLines(input: string): string[] {
  const out: string[] = [];
  let buf = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      buf += ch;
      if (ch === quote && input[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === '[' || ch === '(') {
      depth++;
      buf += ch;
    } else if (ch === ']' || ch === ')') {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if ((ch === ';' || ch === '\n') && depth === 0) {
      const trimmed = buf.trim();
      if (trimmed) out.push(trimmed);
      buf = '';
    } else {
      buf += ch;
    }
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

const TRIVIAL_LITERAL = /^\s*(?:[-+]?\d[\d,_.]*|\d{1,3}(?:\.\d{1,3}){3}|#[0-9a-f]{3,8})\s*$/i;

const quoteStr = (s: string) => JSON.stringify(s);

/** Split multi-arg bang inputs: supports `a,b`, `a, b`, and space-separated `a b` (keeping `70 kg` unit pairs together). */
export function splitBangArgs(arg: string): string[] {
  const trimmed = arg.trim();
  if (!trimmed) return [];
  if (trimmed.includes(',')) return trimmed.split(/\s*,\s*/).filter(Boolean);
  const tokens = trimmed.split(/\s+/);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const next = tokens[i + 1];
    // Combine `<number> <unit>` pairs like `70 kg` or `50 min` into one argument.
    if (next && /^[-+]?\d+(?:\.\d+)?$/.test(cur) && /^[a-zA-Z°%µ/]+$/.test(next)) {
      out.push(`${cur} ${next}`);
      i++;
    } else {
      out.push(cur);
    }
  }
  return out;
}

function toCamelCase(text: string): string {
  const words = text.trim().split(/[\s_-]+/).filter(Boolean);
  if (!words.length) return '';
  return words[0].toLowerCase() + words.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join('');
}

const withPct = (s: string) => (/%$/.test(s) ? s : `${s}%`);

const MATH_BUILTINS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh',
  'sqrt', 'cbrt', 'abs', 'log', 'ln', 'exp', 'floor', 'ceil', 'round',
  'pi', 'e', 'tau', 'inf', 'mod', 'and', 'or', 'not', 'in', 'to', 'as', 'of',
]);

/** Auto-rewrite single-variable equations like `2x + 5 = 15` or `x^2 - 4 = 0` into `solve(..., x)`. */
export function autoSolveEquation(line: string, knownVars: Set<string>): string | undefined {
  // Must have exactly one standalone `=` (not ==, !=, <=, >=, =>, +=, -=, *=, /=).
  const eqMatches = [...line.matchAll(/(?<![=!<>+\-*/])=(?![=>])/g)];
  if (eqMatches.length !== 1) return undefined;
  const idx = eqMatches[0].index!;
  const lhs = line.slice(0, idx).trim();
  const rhs = line.slice(idx + 1).trim();
  if (!lhs || !rhs) return undefined;
  // Keep variable assignments (`price = 500`, `hourly rate = $65`) and function defs (`f(x) = 2x+1`) intact.
  if (/^:?[a-zA-Z_][a-zA-Z0-9_ ]*$/.test(lhs) || /^[a-zA-Z_]\w*\s*\([^)]*\)$/.test(lhs)) return undefined;
  const unknowns = new Set<string>();
  for (const m of `${lhs} ${rhs}`.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b|(?<=\d)([a-zA-Z])\b/g)) {
    const id = m[1] || m[2];
    if (!id) continue;
    if (MATH_BUILTINS.has(id.toLowerCase()) || knownVars.has(id)) continue;
    unknowns.add(id);
  }
  if (unknowns.size !== 1) return undefined;
  const [variable] = [...unknowns];
  return `solve(${line}, ${variable})`;
}

/** Estimated US Federal + Colorado (4.4% flat) + FICA take-home pay (single filer, 2025/2026 brackets). */
function usColoradoTakeHome(raw: string): string | undefined {
  const cleaned = raw.replace(/[$,_\s]/g, '').replace(/k$/i, '000');
  const gross = Number(cleaned);
  if (!Number.isFinite(gross) || gross <= 0) return undefined;
  const stdDeduction = 15_000;
  const taxable = Math.max(0, gross - stdDeduction);
  const brackets: [number, number][] = [
    [11_925, 0.10],
    [48_475, 0.12],
    [103_350, 0.22],
    [197_300, 0.24],
    [250_525, 0.32],
    [626_350, 0.35],
    [Infinity, 0.37],
  ];
  let fed = 0;
  let prev = 0;
  for (const [cap, rate] of brackets) {
    if (taxable <= prev) break;
    fed += (Math.min(taxable, cap) - prev) * rate;
    prev = cap;
  }
  const coState = taxable * 0.044;
  const fica = Math.min(gross, 176_100) * 0.062 + gross * 0.0145 + Math.max(0, gross - 200_000) * 0.009;
  const net = Math.max(0, gross - fed - coState - fica);
  const effPct = (((gross - net) / gross) * 100).toFixed(1);
  const fmt = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  return `${fmt(net)}/yr (${fmt(net / 12)}/mo · ${effPct}% US+CO eff.)`;
}

function geometryExpr(kind: 'area' | 'volume', args: string[]): string | undefined {
  if (args.length < 2) return undefined;
  const shape = args[0].toLowerCase();
  if (kind === 'area') {
    if (shape === 'circle') return `area of circle radius ${args[1]}`;
    if (shape === 'square') return `area of square side ${args[1]}`;
    if (shape === 'rectangle' || shape === 'rect') return args[2] ? `area of rectangle width ${args[1]}, height ${args[2]}` : undefined;
    if (shape === 'triangle' || shape === 'tri') return args[2] ? `area of triangle base ${args[1]}, height ${args[2]}` : undefined;
  } else {
    if (shape === 'sphere') return `volume of sphere radius ${args[1]}`;
    if (shape === 'cube') return `volume of cube side ${args[1]}`;
    if (shape === 'cylinder') return args[2] ? `volume of cylinder radius ${args[1]}, height ${args[2]}` : undefined;
    if (shape === 'cone') return args[2] ? `volume of cone radius ${args[1]}, height ${args[2]}` : undefined;
  }
  return undefined;
}

/** Rewrite supported `!bang [args]` shortcuts into SolveEngine syntax (or a direct string answer). */
export function expandSolveBang(raw: string): { expr?: string; direct?: string; label: string } | undefined {
  const m = raw.trim().match(/^!([a-z0-9_-]+)(?:\s+([\s\S]+))?$/i);
  if (!m) return undefined;
  const slug = m[1].toLowerCase();
  const arg = m[2] ?? '';
  const trimmed = arg.trim();

  // Zero-argument bangs
  if (slug === 'uuid' && !trimmed) return { expr: 'uuid', label: '!uuid' };
  if (slug === 'coin' && !trimmed) return { expr: 'coin', label: '!coin' };
  if (slug === 'roll' && !trimmed) return { expr: 'roll(1, 6)', label: '!roll' };
  if (!trimmed) return undefined;

  const args = splitBangArgs(trimmed);
  switch (slug) {
    // Networking
    case 'hosts': return { expr: `hosts in ${trimmed}`, label: `!hosts ${trimmed}` };
    case 'network': return { expr: `network of ${trimmed}`, label: `!network ${trimmed}` };
    case 'broadcast': return { expr: `broadcast of ${trimmed}`, label: `!broadcast ${trimmed}` };
    case 'netmask': return { expr: `netmask of ${trimmed}`, label: `!netmask ${trimmed}` };

    // Text & String operations
    case 'upper': return { expr: `${quoteStr(trimmed)} as upper`, label: `!upper ${trimmed}` };
    case 'lower': return { expr: `${quoteStr(trimmed)} as lower`, label: `!lower ${trimmed}` };
    case 'title':
    case 'titlecase': return { expr: `${quoteStr(trimmed)} as title`, label: `!${slug} ${trimmed}` };
    case 'camel':
    case 'camelcase': return { direct: toCamelCase(trimmed), label: `!${slug} ${trimmed}` };
    case 'slug': return { expr: `${quoteStr(trimmed)} as slug`, label: `!slug ${trimmed}` };
    case 'len':
    case 'length': return { expr: `length of ${quoteStr(trimmed)}`, label: `!${slug} ${trimmed}` };
    case 'wc':
    case 'words': return { expr: `wordcount(${quoteStr(trimmed)})`, label: `!${slug} ${trimmed}` };
    case 'rev':
    case 'reverse': return { expr: `reverse ${quoteStr(trimmed)}`, label: `!${slug} ${trimmed}` };
    case 'trim': return { expr: `trim ${quoteStr(arg)}`, label: `!trim ${trimmed}` };
    case 'replace': {
      const parts = trimmed.includes(',') ? trimmed.split(/\s*,\s*/) : trimmed.match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/)?.slice(1);
      if (!parts || parts.length < 3) return undefined;
      return { expr: `replace(${quoteStr(parts[2])}, ${quoteStr(parts[0])}, ${quoteStr(parts[1])})`, label: `!replace ${parts[0]} -> ${parts[1]}` };
    }

    // Encoding, Hashing & Bases
    case 'b64':
    case 'base64': {
      const dec = trimmed.match(/^decode\s+([\s\S]+)$/i);
      if (dec) return { expr: `${quoteStr(dec[1].trim())} from base64`, label: `!base64 decode` };
      const enc = trimmed.match(/^encode\s+([\s\S]+)$/i);
      return { expr: `${quoteStr((enc ? enc[1] : trimmed).trim())} as base64`, label: `!base64` };
    }
    case 'unb64': return { expr: `${quoteStr(trimmed)} from base64`, label: `!unb64` };
    case 'url': return { expr: `${quoteStr(trimmed)} as url`, label: `!url` };
    case 'unurl': return { expr: `${quoteStr(trimmed)} from url`, label: `!unurl` };
    case 'hexbytes': return { expr: `${quoteStr(trimmed)} as hex bytes`, label: `!hexbytes` };
    case 'unhexbytes': return { expr: `${quoteStr(trimmed)} from hex bytes`, label: `!unhexbytes` };
    case 'jwt': return { expr: `jwt(${quoteStr(trimmed)})`, label: `!jwt` };
    case 'sha256':
    case 'sha512':
    case 'sha1':
    case 'md5':
    case 'crc32': return { expr: `${slug}(${quoteStr(trimmed)})`, label: `!${slug}` };
    case 'number': {
      const val = /^0[xbo]/i.test(trimmed) ? trimmed : /^[0-9a-f]+$/i.test(trimmed) ? `0x${trimmed}` : trimmed;
      return { expr: `${quoteStr(val)} as number`, label: `!number ${trimmed}` };
    }
    case 'hex': return { expr: `(${trimmed}) as hex`, label: `!hex ${trimmed}` };
    case 'bin': return { expr: `(${trimmed}) as binary`, label: `!bin ${trimmed}` };
    case 'oct': return { expr: `(${trimmed}) as octal`, label: `!oct ${trimmed}` };
    case 'randhex': return { expr: `random hex ${trimmed}`, label: `!randhex ${trimmed}` };

    // Colors & Accessibility
    case 'contrast': return args.length >= 2 ? { expr: `contrast(${args[0]}, ${args[1]})`, label: `!contrast ${args[0]} ${args[1]}` } : undefined;
    case 'wcag': return args.length >= 2 ? { expr: `wcagLevel(${args[0]}, ${args[1]})`, label: `!wcag ${args[0]} ${args[1]}` } : undefined;
    case 'readable': return { expr: `readable(${args[0]})`, label: `!readable ${args[0]}` };
    case 'mix': return args.length >= 2 ? { expr: `mix(${args[0]}, ${args[1]})`, label: `!mix ${args[0]} ${args[1]}` } : undefined;
    case 'lighten': return args.length >= 2 ? { expr: `lighten(${args[0]}, ${withPct(args[1])})`, label: `!lighten ${args[0]} ${withPct(args[1])}` } : undefined;
    case 'darken': return args.length >= 2 ? { expr: `darken(${args[0]}, ${withPct(args[1])})`, label: `!darken ${args[0]} ${withPct(args[1])}` } : undefined;
    case 'invert': return { expr: `invert(${args[0]})`, label: `!invert ${args[0]}` };

    // Pasted Text & Dev Utilities
    case 'amounts': return { expr: `total of amounts in ${quoteStr(trimmed)}`, label: `!amounts` };
    case 'nums': return { expr: `total of numbers in ${quoteStr(trimmed)}`, label: `!nums` };
    case 'qs': return { expr: `query(${quoteStr(trimmed)})`, label: `!qs` };
    case 'dl': return args.length >= 2 ? { expr: `${args[0]} at ${args[1]}`, label: `!dl ${args[0]} @ ${args[1]}` } : undefined;
    case 'resize': return args.length >= 2 ? { expr: `resize ${args[0]} to ${args[1]} wide`, label: `!resize ${args[0]} -> ${args[1]}` } : undefined;

    // Finance & Shopping (US / Colorado)
    case 'vs': return args.length >= 2 ? { expr: `${args[0]} vs ${args[1]}`, label: `!vs ${args[0]} vs ${args[1]}` } : undefined;
    case 'mortgage': return args.length >= 3 ? { expr: `monthly repayment on ${args[0]} over ${/\by/i.test(args[1]) ? args[1] : `${args[1]} years`} at ${withPct(args[2])}`, label: `!mortgage` } : undefined;
    case 'compound': return args.length >= 3 ? { expr: `${args[0]} after ${/\by/i.test(args[1]) ? args[1] : `${args[1]} years`} at ${withPct(args[2])}`, label: `!compound` } : undefined;
    case 'inflation': return args.length >= 3 ? { expr: `what is ${args[0]} in ${args[1]} worth in ${args[2]}`, label: `!inflation ${args[1]}->${args[2]}` } : undefined;
    case 'save': {
      if (args.length < 2) return undefined;
      const ratePart = args[2] ? ` at ${withPct(args[2])}` : '';
      const isDuration = /(?:y|yr|year|m|mo|month)/i.test(args[1]) && !/^[$£€]/.test(args[1]);
      if (isDuration) {
        const dur = args[1].replace(/(\d)y\b/i, '$1 years').replace(/(\d)m\b/i, '$1 months');
        return { expr: `how much per month to save ${args[0]} in ${dur}${ratePart}`, label: `!save ${args[0]} in ${dur}` };
      }
      return { expr: `how long to save ${args[0]} at ${args[1]} monthly${ratePart}`, label: `!save ${args[0]} @ ${args[1]}/mo` };
    }
    case 'split': return args.length >= 2 ? { expr: `split ${args[0]} between ${args[1]}`, label: `!split ${args[0]} / ${args[1]}` } : undefined;
    case 'tip': return args.length >= 2 ? { expr: `${args[0]} + ${withPct(args[1])}`, label: `!tip ${args[0]} + ${withPct(args[1])}` } : undefined;
    case 'tax': {
      const pct = args[1] ? withPct(args[1]) : '2.9%';
      return { expr: `${args[0]} + ${pct}`, label: `!tax ${args[0]} (${pct})` };
    }
    case 'pretax': {
      const pct = args[1] ? withPct(args[1]) : '2.9%';
      return { expr: `tax off ${args[0]} at ${pct}`, label: `!pretax ${args[0]} (${pct})` };
    }
    case 'takehome': {
      const est = usColoradoTakeHome(args[0]);
      return est ? { direct: est, label: `!takehome ${args[0]} (US+CO)` } : undefined;
    }

    // Math, Stats & Algebra
    case 'sum': return args.length >= 1 ? { expr: `sum(${args.join(', ')})`, label: `!sum` } : undefined;
    case 'min': return args.length >= 1 ? { expr: `min(${args.join(', ')})`, label: `!min` } : undefined;
    case 'max': return args.length >= 1 ? { expr: `max(${args.join(', ')})`, label: `!max` } : undefined;
    case 'stdev': return args.length >= 1 ? { expr: `stdev(${args.join(', ')})`, label: `!stdev` } : undefined;
    case 'solve': {
      const varMatch = trimmed.match(/^(.*?)(?:,|\s+)([a-zA-Z])$/);
      if (varMatch && varMatch[1].includes('=')) return { expr: `solve(${varMatch[1].trim()}, ${varMatch[2]})`, label: `!solve` };
      const auto = autoSolveEquation(trimmed, new Set());
      return auto ? { expr: auto, label: `!solve` } : undefined;
    }
    case 'expand': return { expr: `expand(${trimmed})`, label: `!expand` };
    case 'integral': return args.length >= 4 ? { expr: `integral(${args[0]}, ${args[1]}, ${args[2]}, ${args[3]})`, label: `!integral` } : undefined;
    case 'frac': return { expr: `(${trimmed}) as fraction`, label: `!frac ${trimmed}` };
    case 'shuffle': return args.length >= 2 ? { expr: `shuffle [${args.map((a) => (/^[-+]?\d+(?:\.\d+)?$/.test(a) ? a : quoteStr(a))).join(', ')}]`, label: `!shuffle` } : undefined;

    // Health, Stats, Dates, Travel & Geometry
    case 'bmi': return args.length >= 2 ? { expr: `bmi(${args[0]}, ${args[1]})`, label: `!bmi ${args[0]}, ${args[1]}` } : undefined;
    case 'pace': return args.length >= 2 ? { expr: `pace(${args[0]}, ${args[1]})`, label: `!pace ${args[0]}, ${args[1]}` } : undefined;
    case 'avg':
    case 'average': return args.length >= 1 ? { expr: `average of ${args.join(', ')}`, label: `!${slug} ${args.join(', ')}` } : undefined;
    case 'median': return args.length >= 1 ? { expr: `median of ${args.join(', ')}`, label: `!median ${args.join(', ')}` } : undefined;
    case 'unix':
    case 'time':
    case 'ts': return /^\d{9,13}$/.test(trimmed)
      ? { expr: `${trimmed} as date`, label: `!${slug} ${trimmed}` }
      : { expr: `${trimmed} as timestamp`, label: `!${slug} ${trimmed}` };
    case 'tz': return args.length >= 3 ? { expr: `${args[0]} ${args[1]} in ${args.slice(2).join(' ')}`, label: `!tz` } : undefined;
    case 'overlap': return args.length >= 2 ? { expr: `overlap of 9am to 5pm in ${args[0]} and ${args.slice(1).join(' ')}`, label: `!overlap` } : undefined;
    case 'weekday': return { expr: `what day is it on ${trimmed}`, label: `!weekday ${trimmed}` };
    case 'weeknum': return { expr: `week number of ${trimmed}`, label: `!weeknum ${trimmed}` };
    case 'daysuntil': return { expr: `days until ${trimmed}`, label: `!daysuntil ${trimmed}` };
    case 'daysbetween': return args.length >= 2 ? { expr: `days between ${args[0]} and ${args[1]}`, label: `!daysbetween` } : undefined;
    case 'drive': return args.length >= 3 ? { expr: `cost to drive ${args[0]} at ${args[1]} at ${args[2]}`, label: `!drive` } : undefined;
    case 'area': {
      const expr = geometryExpr('area', args);
      return expr ? { expr, label: `!area ${args[0]}` } : undefined;
    }
    case 'vol':
    case 'volume': {
      const expr = geometryExpr('volume', args);
      return expr ? { expr, label: `!vol ${args[0]}` } : undefined;
    }
    case 'age': return { expr: `age of ${trimmed}`, label: `!age ${trimmed}` };
    case 'workdays': return args.length >= 2 ? { expr: `working days between ${args[0]} and ${args[1]}`, label: `!workdays ${args[0]}..${args[1]}` } : undefined;
    case 'roman': return { expr: `(${trimmed}) as roman`, label: `!roman ${trimmed}` };
    case 'ordinal': return { expr: `(${trimmed}) as ordinal`, label: `!ordinal ${trimmed}` };
    case 'words-num':
    case 'spell': return { expr: `(${trimmed}) as words`, label: `!${slug} ${trimmed}` };
    case 'prime': return { expr: `isprime(${trimmed})`, label: `!prime ${trimmed}` };
    case 'factor': return { expr: `factor(${trimmed})`, label: `!factor ${trimmed}` };
    case 'ratio': return args.length >= 2 ? { expr: `ratio(${args[0]}, ${args[1]})`, label: `!ratio ${args[0]}:${args[1]}` } : undefined;
    case 'pick': return args.length >= 2 ? { expr: `pick(${args.map(quoteStr).join(', ')})`, label: `!pick` } : undefined;
    case 'roll': return args.length >= 2 ? { expr: `roll(${args[0]}, ${args[1]})`, label: `!roll ${args[0]}..${args[1]}` } : { expr: `roll(1, ${args[0]})`, label: `!roll 1..${args[0]}` };
    default: return undefined;
  }
}

function shouldSkipQuery(raw: string, lines: string[]): boolean {
  const q = raw.trim();
  if (!q || q.startsWith('!')) return true;
  if (lines.length === 1 && TRIVIAL_LITERAL.test(lines[0])) return true;
  return false;
}

function isSameDraftEdit(prevRaw: string, nextRaw: string): boolean {
  const a = prevRaw.trim().toLowerCase();
  const b = nextRaw.trim().toLowerCase();
  if (!a || !b) return false;
  return b.startsWith(a) || a.startsWith(b);
}

function pruneState(state: SessionState, now: number): SessionState {
  const committed = (state.committed || []).filter((e) => now - e.ts <= SOLVE_TTL_MS).slice(-MAX_LINES);
  const draft = state.draft && now - state.draft.ts <= SOLVE_TTL_MS ? state.draft : undefined;
  return { committed, draft };
}

async function loadSession(sessionId: string, now: number): Promise<SessionState> {
  const stored = await redisCommand(['GET', `solve:${sessionId}`]);
  if (typeof stored === 'string') {
    try {
      const parsed = pruneState(JSON.parse(stored) as SessionState, now);
      localSessions.set(sessionId, parsed, SOLVE_TTL_SEC);
      return parsed;
    } catch { /* ignore corrupt state */ }
  }
  const cached = localSessions.get<SessionState>(sessionId);
  if (cached) return pruneState(cached, now);
  return { committed: [] };
}

async function saveSession(sessionId: string, state: SessionState) {
  localSessions.set(sessionId, state, SOLVE_TTL_SEC);
  await redisCommand(['SET', `solve:${sessionId}`, JSON.stringify(state), 'EX', SOLVE_TTL_SEC], 350);
}

async function deleteSession(sessionId: string) {
  localSessions.del(sessionId);
  await redisCommand(['DEL', `solve:${sessionId}`], 350);
}

export function solveSessionId(request: any): string {
  const ip = extractClientIp(request);
  const { browser } = parseUserAgent(String(request?.headers?.['user-agent'] || ''));
  return createHash('sha1').update(`${ip}|${browser}`).digest('base64url').slice(0, 24);
}

function formatClean(value: any): string {
  return formatValue(value).replace(/^=\s*/, '').trim();
}

function colourToSolveColor(value: any, expression: string): SolveColor | undefined {
  const { r, g, b } = value?.value ?? {};
  if (![r, g, b].every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
  const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  const parsed = hexToRgbHsl(hex);
  if (!parsed) return undefined;
  return {
    hex: parsed.hex,
    rgb: `rgb(${parsed.rgb.join(', ')})`,
    hsl: `hsl(${parsed.hsl[0]}, ${parsed.hsl[1]}%, ${parsed.hsl[2]}%)`,
    expression,
  };
}

function chartToSolveChart(value: any): SolveChart | undefined {
  const raw = value?.value?.points;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const round = (n: number) => Number(n.toFixed(4));
  const points = raw
    .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([x, y]) => [round(x), round(y)]);
  if (points.length === 0) return undefined;
  return {
    label: formatClean(value),
    pointsJson: JSON.stringify(points),
    count: points.length,
  };
}

export function summarizeSolveContext(lines: string[]): string {
  const vars = new Set<string>();
  const cats = new Set<string>();
  for (const line of lines) {
    const assign = line.match(/^\s*:?([a-zA-Z_][a-zA-Z0-9_ ]*?)\s*=(?!=)/);
    if (assign) vars.add(assign[1].trim());
    for (const m of line.matchAll(/(?:^|\s)(#[a-zA-Z][a-zA-Z0-9_-]*)/g)) {
      cats.add(m[1]);
    }
  }
  const vList = [...vars];
  const cList = [...cats];
  const parts: string[] = [];
  if (vList.length) parts.push(`${vList.length} ${vList.length === 1 ? 'variable' : 'variables'}`);
  if (cList.length) parts.push(`${cList.length} ${cList.length === 1 ? 'category' : 'categories'}`);
  if (parts.length) {
    const names = [...vList, ...cList];
    const shown = names.length > 8 ? `${names.slice(0, 8).join(', ')}, …` : names.join(', ');
    return `${parts.join(', ')} in context: ${shown}`;
  }
  return lines.length > 1 ? `${lines.length} lines in context` : '';
}

export async function evaluateSolve(
  rawQuery: string,
  sessionId: string,
  options: { commit?: boolean; now?: number } = {}
): Promise<SolveOutcome | undefined> {
  const now = options.now ?? Date.now();
  const trimmed = rawQuery.trim();
  if (!trimmed) return undefined;

  if (/^(?:solve\s+)?clear$/i.test(trimmed)) {
    await deleteSession(sessionId);
    return { answer: 'Cleared calculation context', expression: 'clear', cleared: true, linesUsed: 0, contextSummary: '' };
  }

  const rawLines = splitSolveLines(trimmed);
  if (rawLines.length === 0) return undefined;

  const state = await loadSession(sessionId, now);

  // If the user started typing an unrelated query after a valid draft, promote the draft into committed history.
  const committed = [...state.committed];
  if (state.draft && !isSameDraftEdit(state.draft.raw, trimmed)) {
    committed.push(state.draft);
  }
  const cappedCommitted = committed.slice(-MAX_LINES);
  const committedLines = cappedCommitted.flatMap((e) => e.lines);
  const knownVars = new Set<string>();
  for (const l of committedLines) {
    const a = l.match(/^\s*:?([a-zA-Z_][a-zA-Z0-9_ ]*?)\s*=(?!=)/);
    if (a) knownVars.add(a[1].trim());
  }

  // Expand any `!bang` lines and auto-solve single-variable equations (`2x + 5 = 15`, `x^2 - 4 = 0`).
  let anyExpanded = false;
  const lines: string[] = [];
  const labels: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const exp = rawLine.startsWith('!') ? expandSolveBang(rawLine) : undefined;
    if (exp?.direct !== undefined) {
      anyExpanded = true;
      lines.push(quoteStr(exp.direct));
      labels.push(exp.label);
    } else if (exp?.expr) {
      anyExpanded = true;
      lines.push(exp.expr);
      labels.push(exp.label);
    } else {
      const autoEq = autoSolveEquation(rawLine, knownVars);
      if (autoEq) {
        anyExpanded = true;
        lines.push(autoEq);
        labels.push(rawLine);
      } else {
        const assign = rawLine.match(/^\s*:?([a-zA-Z_][a-zA-Z0-9_ ]*?)\s*=(?!=)/);
        if (assign) knownVars.add(assign[1].trim());
        lines.push(rawLine);
        labels.push(rawLine);
      }
    }
  }
  if (!anyExpanded && shouldSkipQuery(trimmed, lines)) return undefined;

  const allLines = [...committedLines, ...lines];

  let evaluated: ReturnType<ReturnType<typeof createEngine>['evaluateLines']>;
  try {
    evaluated = getEngine().evaluateLines(allLines);
  } catch {
    return undefined;
  }

  const currentResults = evaluated.slice(evaluated.length - lines.length);
  const validCurrent = currentResults.filter(
    (r) => r && !r.error && r.result && r.result.type !== ValueType.Error && r.result.type !== ValueType.Pending
  );
  if (validCurrent.length === 0) return undefined;

  const colors: SolveColor[] = [];
  let chart: SolveChart | undefined;
  const formattedAll = validCurrent
    .map((r) => {
      if (r.result!.type === ValueType.Colour) {
        const c = colourToSolveColor(r.result, r.expression || r.text || '');
        if (c) colors.push(c);
      } else if (r.result!.type === ValueType.Chart) {
        const ch = chartToSolveChart(r.result);
        if (ch) {
          chart = ch;
          return ch.pointsJson;
        }
      }
      return formatClean(r.result);
    })
    .filter((s) => s && s !== 'undefined');
  const answer = formattedAll.join('; ');
  if (!answer) return undefined;

  // Avoid echoing back a trivial single-word literal unless it's `prev` or a bang expansion.
  const isPrev = /^prev$/i.test(trimmed);
  if (lines.length === 1 && !anyExpanded && !isPrev && answer.toLowerCase() === trimmed.toLowerCase()) return undefined;

  // Only persist valid lines so a half-typed/invalid trailing expression doesn't poison session history.
  const validLines = lines.filter((_, i) => {
    const r = currentResults[i];
    return Boolean(r && !r.error && r.result && r.result.type !== ValueType.Error && r.result.type !== ValueType.Pending);
  });
  const entry: Entry = { lines: validLines, raw: trimmed, ts: now };
  if (options.commit) {
    const prevCommitted = cappedCommitted[cappedCommitted.length - 1];
    const nextCommitted = prevCommitted?.raw === trimmed ? cappedCommitted : [...cappedCommitted, entry].slice(-MAX_LINES);
    await saveSession(sessionId, { committed: nextCommitted });
  } else {
    await saveSession(sessionId, { committed: cappedCommitted, draft: entry });
  }

  recordRichHit('solve_engine');
  return {
    answer,
    expression: labels.join(' ; '),
    linesUsed: cappedCommitted.reduce((n, e) => n + e.lines.length, 0) + validLines.length,
    contextSummary: summarizeSolveContext([...cappedCommitted.flatMap((e) => e.lines), ...validLines]),
    ...(colors.length ? { colors } : {}),
    ...(chart ? { chart } : {}),
  };
}

export function clearLocalSolveSessions() {
  localSessions.flushAll();
}
