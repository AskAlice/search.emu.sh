import axios from 'axios';
import { createHash } from 'crypto';
import NodeCache from 'node-cache';
import { createEngine, formatValue, ValueType } from 'solve-engine';
import { extractClientIp, parseUserAgent, recordRichHit } from '../telemetry';

export const SOLVE_TTL_MS = 3 * 60 * 1000;
const SOLVE_TTL_SEC = 180;
const MAX_LINES = 40;
const REDIS_TIMEOUT_MS = 150;

type Entry = { lines: string[]; raw: string; ts: number };
type SessionState = { committed: Entry[]; draft?: Entry };

export type SolveOutcome = {
  answer: string;
  expression: string;
  cleared?: boolean;
  linesUsed: number;
  contextSummary: string;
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

  const lines = splitSolveLines(trimmed);
  if (lines.length === 0 || shouldSkipQuery(trimmed, lines)) return undefined;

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

  const formattedAll = currentResults
    .filter((r) => r && !r.error && r.result && r.result.type !== ValueType.Error && r.result.type !== ValueType.Pending)
    .map((r) => formatClean(r.result))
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
  };
}

export function clearLocalSolveSessions() {
  localSessions.flushAll();
}
