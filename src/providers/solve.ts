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

function splitTwoArgs(arg: string): [string, string] | undefined {
  if (arg.includes(',')) {
    const [a, ...rest] = arg.split(',');
    const b = rest.join(',').trim();
    return a.trim() && b ? [a.trim(), b] : undefined;
  }
  const m = arg.match(/^(\d+(?:\.\d+)?\s*[a-zA-Z/%]+)\s+(.+)$/);
  if (m) return [m[1].trim(), m[2].trim()];
  const parts = arg.trim().split(/\s+/);
  return parts.length >= 2 ? [parts[0], parts.slice(1).join(' ')] : undefined;
}

function toCamelCase(text: string): string {
  const words = text.trim().split(/[\s_-]+/).filter(Boolean);
  if (!words.length) return '';
  return words[0].toLowerCase() + words.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join('');
}

/** Rewrite supported `!bang <arg>` shortcuts into SolveEngine syntax (or a direct string answer). */
export function expandSolveBang(raw: string): { expr?: string; direct?: string; label: string } | undefined {
  const m = raw.trim().match(/^!([a-z0-9_-]+)\s+([\s\S]+)$/i);
  if (!m) return undefined;
  const slug = m[1].toLowerCase();
  const arg = m[2];
  const trimmed = arg.trim();
  if (!trimmed) return undefined;

  switch (slug) {
    case 'hosts': return { expr: `hosts in ${trimmed}`, label: `!hosts ${trimmed}` };
    case 'network': return { expr: `network of ${trimmed}`, label: `!network ${trimmed}` };
    case 'upper': return { expr: `${quoteStr(trimmed)} as upper`, label: `!upper ${trimmed}` };
    case 'lower': return { expr: `${quoteStr(trimmed)} as lower`, label: `!lower ${trimmed}` };
    case 'title':
    case 'titlecase': return { expr: `${quoteStr(trimmed)} as title`, label: `!${slug} ${trimmed}` };
    case 'camel':
    case 'camelcase': return { direct: toCamelCase(trimmed), label: `!${slug} ${trimmed}` };
    case 'len':
    case 'length': return { expr: `length of ${quoteStr(trimmed)}`, label: `!${slug} ${trimmed}` };
    case 'wc':
    case 'words': return { expr: `wordcount(${quoteStr(trimmed)})`, label: `!${slug} ${trimmed}` };
    case 'rev':
    case 'reverse': return { expr: `reverse ${quoteStr(trimmed)}`, label: `!${slug} ${trimmed}` };
    case 'trim': return { expr: `trim ${quoteStr(arg)}`, label: `!trim ${trimmed}` };
    case 'replace': {
      const rm = trimmed.match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/);
      if (!rm) return undefined;
      return { expr: `replace(${quoteStr(rm[3])}, ${quoteStr(rm[1])}, ${quoteStr(rm[2])})`, label: `!replace ${rm[1]} -> ${rm[2]}` };
    }
    case 'bmi': {
      const pair = splitTwoArgs(trimmed);
      if (!pair) return undefined;
      return { expr: `bmi(${pair[0]}, ${pair[1]})`, label: `!bmi ${pair[0]}, ${pair[1]}` };
    }
    case 'pace': {
      const pair = splitTwoArgs(trimmed);
      if (!pair) return undefined;
      return { expr: `pace(${pair[0]}, ${pair[1]})`, label: `!pace ${pair[0]}, ${pair[1]}` };
    }
    case 'b64':
    case 'base64': {
      const dec = trimmed.match(/^decode\s+([\s\S]+)$/i);
      if (dec) return { expr: `${quoteStr(dec[1].trim())} from base64`, label: `!base64 decode` };
      const enc = trimmed.match(/^encode\s+([\s\S]+)$/i);
      return { expr: `${quoteStr((enc ? enc[1] : trimmed).trim())} as base64`, label: `!base64` };
    }
    case 'unb64': return { expr: `${quoteStr(trimmed)} from base64`, label: `!unb64` };
    case 'number': {
      const val = /^0[xbo]/i.test(trimmed) ? trimmed : /^[0-9a-f]+$/i.test(trimmed) ? `0x${trimmed}` : trimmed;
      return { expr: `${quoteStr(val)} as number`, label: `!number ${trimmed}` };
    }
    case 'hex': return { expr: `(${trimmed}) as hex`, label: `!hex ${trimmed}` };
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

  const expanded = trimmed.startsWith('!') ? expandSolveBang(rawQuery) : undefined;
  if (expanded?.direct !== undefined) {
    recordRichHit('solve_engine');
    return { answer: expanded.direct, expression: expanded.label, linesUsed: 1, contextSummary: '' };
  }

  const effectiveQuery = expanded?.expr ?? trimmed;
  const lines = splitSolveLines(effectiveQuery);
  if (lines.length === 0 || (!expanded && shouldSkipQuery(trimmed, lines))) return undefined;

  const state = await loadSession(sessionId, now);

  // If the user started typing an unrelated query after a valid draft, promote the draft into committed history.
  const committed = [...state.committed];
  if (state.draft && !isSameDraftEdit(state.draft.raw, trimmed)) {
    committed.push(state.draft);
  }
  const cappedCommitted = committed.slice(-MAX_LINES);
  const allLines = [...cappedCommitted.flatMap((e) => e.lines), ...lines];

  let evaluated: ReturnType<ReturnType<typeof createEngine>['evaluateLines']>;
  try {
    evaluated = getEngine().evaluateLines(allLines);
  } catch {
    return undefined;
  }

  const currentResults = evaluated.slice(evaluated.length - lines.length);
  const last = currentResults[currentResults.length - 1];
  if (!last || last.error || !last.result) return undefined;
  if (last.result.type === ValueType.Error || last.result.type === ValueType.Pending) return undefined;

  const validCurrent = currentResults.filter(
    (r) => r && !r.error && r.result && r.result.type !== ValueType.Error && r.result.type !== ValueType.Pending
  );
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

  // Avoid echoing back a trivial single-word literal unless it's `prev` or references context.
  const isPrev = /^prev$/i.test(trimmed);
  if (lines.length === 1 && !isPrev && answer.toLowerCase() === trimmed.toLowerCase()) return undefined;

  const entry: Entry = { lines, raw: trimmed, ts: now };
  if (options.commit) {
    // Don't double-add if the exact same expression was just committed.
    const prevCommitted = cappedCommitted[cappedCommitted.length - 1];
    const nextCommitted = prevCommitted?.raw === trimmed ? cappedCommitted : [...cappedCommitted, entry].slice(-MAX_LINES);
    await saveSession(sessionId, { committed: nextCommitted });
  } else {
    await saveSession(sessionId, { committed: cappedCommitted, draft: entry });
  }

  recordRichHit('solve_engine');
  return {
    answer,
    expression: lines.join(' ; '),
    linesUsed: allLines.length,
    contextSummary: summarizeSolveContext(allLines),
    ...(colors.length ? { colors } : {}),
    ...(chart ? { chart } : {}),
  };
}

export function clearLocalSolveSessions() {
  localSessions.flushAll();
}
