import axios from "axios";
import { FastifyPluginAsync } from "fastify";

import http from "http";
import https from "https";
import redirectBody from "../redirectBody";
import { getBangs, bangDestination } from "../suggestions";
import { getRichSuggestions } from "../rich";
import { evaluateSolve, solveSessionId } from "../providers/solve";
import { recordQueryLog, recordSearchMetrics } from "../telemetry";
const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });
const ax = axios.create({
  httpAgent, // httpAgent: httpAgent -> for non es6 syntax
  httpsAgent,
});

const search: FastifyPluginAsync = async (fastify, opts): Promise<void> => {
  fastify.get("/search", async (request: any, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", "Cookie");
    if (!request.query?.q) return reply.redirect("/");
    const list = request.query.q.match(/^!list(?:\s+([\s\S]*))?$/i);
    if (list) {
      const rest = list[1]?.match(/^([\s\S]*?)(?:\s+(\d{1,4}))?$/) ?? [];
      let query = (rest[1] ?? '').trim();
      let page = Number(rest[2] ?? 0);
      if (/^\d{1,4}$/.test((rest[1] ?? '').trim())) { query = ''; page = Number(rest[1]); }
      const target = `/bangs${query ? `?q=${encodeURIComponent(query)}${page ? `&page=${page}` : ''}` : page ? `?page=${page}` : ''}`;
      return reply.header('Cache-Control', 'private, no-store').redirect(target);
    }
    const searchRegex = request.query?.q?.match(/(?<hasBang>\!?)(?<bang>(?<=\!)[\w\d-_]+)?([\s\+]+)?(?<search>.*)?/);
    let search = searchRegex.groups.search;
    const bang = searchRegex.groups.bang?.toLowerCase() || "";
    recordQueryLog({
      query: request.query.q,
      route: '/search',
      bang,
      source: /search\.emu\.sh/i.test(String(request.headers?.referer || '')) ? 'web' : 'omnibox',
    });
    if (typeof search === "undefined") search = "";
    let privatelySearch = false;
    const newBang = (comparisons, url) => {
      const comp = Array.from(new Set(comparisons));
      if (comp.length !== comparisons.length)
        return reply.type("text/html; charset=UTF-8").header("Referrer-Policy", "origin").send(redirectBody(url));
    };
    if (!request.query?.q) {
      return reply.code(302).header("Location", "/");
    } else {
      const source: 'web' | 'omnibox' = /search\.emu\.sh/i.test(String(request.headers?.referer || '')) ? 'web' : 'omnibox';
      const custom = searchRegex.groups.hasBang === "!" && getBangs(request.headers.cookie).find(s => s.aliases.includes(bang));
      const destination = custom && bangDestination(custom, search);
      if (destination) {
        recordSearchMetrics({ engine: custom.name === 'orders' ? 'orders' : custom.name === 'redirect' ? 'redirect' : 'custom_bang', bang: custom.name, hasBang: true, source });
        return reply.header('Cache-Control', 'private, no-store').redirect(destination);
      }
      if (searchRegex.groups.hasBang !== "!") {
        await evaluateSolve(request.query.q, solveSessionId(request), { commit: true }).catch(() => undefined);
      }
      const richResult = (await getRichSuggestions(request.query.q)).find((item) => item.suggestion.startsWith("!redirect "));
      if (richResult) {
        recordSearchMetrics({ engine: 'rich_redirect', bang: 'none', hasBang: false, source });
        return reply.type("text/html; charset=UTF-8").header("Referrer-Policy", "origin").send(redirectBody(richResult.suggestion.slice(10)));
      }
      let hasBang = searchRegex.groups.hasBang === "!" ? true : false;
      if (hasBang) {
        recordSearchMetrics({ engine: 'duckduckgo', bang: bang || 'unknown', hasBang: true, source });
        const a = newBang([true, hasBang], `https://duckduckgo.com/?q=${encodeURIComponent(request.query.q)}`);
        if (typeof a === typeof reply) {
          return a;
        }
      }
      // console.log(`searchRegex groups: ${JSON.stringify(searchRegex.groups)}`);

      if (!hasBang) {
        if (!privatelySearch) {
          recordSearchMetrics({ engine: 'google', bang: 'none', hasBang: false, source });
          const a = newBang([false, hasBang], `https://google.com/search?q=${encodeURIComponent(request.query.q)}`);
          if (typeof a === typeof reply) {
            return a;
          }
        }
        // DuckDuckGo
        recordSearchMetrics({ engine: 'duckduckgo', bang: 'none', hasBang: false, source });
        const b = newBang([true, hasBang || privatelySearch], `https://duckduckgo.com/?q=${encodeURIComponent(request.query.q)}`);
        if (typeof b === typeof reply) {
          return b;
        }
      }
    }
    const c = newBang([true, true], `https://google.com/search?q=${encodeURIComponent(request.query.q)}`);
    if (typeof c === typeof reply) {
      return c;
    }
  });
};

export default search;
