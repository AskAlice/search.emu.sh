import { braveSuggestions } from '../providers/brave';
import { parseDnsQuery } from '../providers/dns';
import { usdPrice, warmCryptoPrices } from '../providers/crypto';
import axios from "axios";
import { FastifyPluginAsync } from "fastify";
// import zlib from "zlib";
import doh from "dohjs";
import http from "http";
import https from "https";
import maxmind, { CityResponse } from "maxmind";
import { existsSync } from "fs";
import { join } from "path";
import { omniboxImage } from '../omnibox-image';
import { ActionInfo, ActionInfo_ActionType, CategoryInfo, CategoryInfo_Category, EntityInfo } from '../proto/entity_info_pb';
import { getBangs, bangDestination, BANG_COOKIE } from "../suggestions";
import cryptoAssets from "../suggestions/cryptoAssets.json";
import ddgBangs from "../suggestions/ddg-bangs.json";
import { getGoogleRichSuggestions, getRichSuggestions, featureIcon, commandIcon, plainText } from "../rich";
import { BANG_DOCS } from "../bangHelp";
import { UPSTREAM_TIMEOUT_MS } from "../providers/http";
import { evaluateSolve, solveSessionId } from "../providers/solve";
import { bangHelpSuggestions } from "../bangHelp";
import { catalogEntries, searchBangs } from "../bangSearch";
import { recordRichHit, recordSuggestMetrics } from "../telemetry";
const resolver = new doh.DohResolver("https://1.1.1.1/dns-query");
const bundledGeoDb = join(__dirname, "../GeoLite2-City.mmdb");
const geoDbPath = existsSync(bundledGeoDb) ? bundledGeoDb : "./src/GeoLite2-City.mmdb";
// Opening the 70 MB GeoLite DB costs far more than a lookup; open it once per process.
let geoReader: ReturnType<typeof maxmind.open<CityResponse>> | undefined;
// Crisp SVG flag for an ISO 3166-1 alpha-2 country code.
const flagUrl = (code?: string) => `https://flagcdn.com/${/^[a-z]{2}$/i.test(code || '') ? code!.toLowerCase() : 'un'}.svg`;
const openGeoDb = () => (geoReader ??= maxmind.open<CityResponse>(geoDbPath).catch(error => { geoReader = undefined; throw error; }));
const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });

// Bundled DuckDuckGo bangs, [trigger, name, domain], most used first.
const ddgIcon = (domain: string) => `https://external-content.duckduckgo.com/i/${domain}.ico?imgFallback=/watrcoolr/img/search-suggestions_default.png`;
const ddgBangMatches = (slug: string, limit = 8) => {
  const exact = ddgBangs.find(b => b[0] === slug);
  const matches = exact ? [exact] : [];
  for (const b of ddgBangs) {
    if (matches.length >= limit) break;
    if (b !== exact && b[0].startsWith(slug)) matches.push(b);
  }
  return matches;
};

// Browsers must not reuse a suggestion list; Vercel's CDN consumes s-maxage from
// Cache-Control and strips it before the client (https://vercel.com/docs/caching/cache-control-headers).
const PUBLIC_SUGGEST_CACHE = "public, max-age=0, s-maxage=60, stale-while-revalidate=300";
const PRIVATE_SUGGEST_CACHE = "private, no-store";
// Low-cardinality stand-in for the bangs cookie. Vercel does not cache Vary: Cookie
// (vary_key_denied) and the cache key excludes Cookie, so a cookieless HIT would
// otherwise be served to someone with custom bangs. vercel.json sets this request
// header only when emu_bangs is present, and header rules run before the cache lookup.
const BANGS_VARY = "x-emu-bangs";
const hasBangsCookie = (cookie: unknown) =>
  typeof cookie === "string" && cookie.split(";").some(part => part.trim().startsWith(`${BANG_COOKIE}=`));
const suggestCacheControl = (request, results: unknown[], isPrivate = false) =>
  isPrivate || hasBangsCookie(request.headers?.cookie) || request.headers?.[BANGS_VARY] || results.length === 0
    ? PRIVATE_SUGGEST_CACHE
    : PUBLIC_SUGGEST_CACHE;

// Google's own entity info keeps its fields; only the image moves to a URL the omnibox will draw.
const withOmniboxImage = (encoded: string, host: string) => {
  const info = EntityInfo.fromBinary(new Uint8Array(Buffer.from(encoded, 'base64')));
  info.imageUrl = omniboxImage(info.imageUrl, host);
  return info.toBinary();
};

// Plain "!gh <query>" suggestions become entities carrying the bang's icon, so the icon stays while typing.
const withBangIcon = (request, results: any[], icon?: string) => {
  const slug = request.query?.q?.match(/^!([\w-]+)\s/)?.[1]?.toLowerCase();
  if (!icon || !slug) return results;
  const json = request?.query?.type === "json";
  const typeKey = json ? "suggestType" : "google:suggesttype", detailKey = json ? "suggestDetail" : "google:suggestdetail";
  return results.map(item => item[typeKey] === "QUERY" && item.suggestion.toLowerCase().startsWith(`!${slug} `)
    ? { ...item, [typeKey]: "ENTITY", [detailKey]: { ...item[detailKey], i: icon, dc: item[detailKey]?.dc || "#DE5833" } }
    : item);
};

const sendReply = (request, results, reply) => {


  const suggestType = request?.query?.type === "json" ? "suggestType" : "google:suggesttype";
  const suggestSubtypes = request?.query?.type === "json" ? "suggestSubtypes" : "google:suggestsubtypes";
  const suggestDetail = request?.query?.type === "json" ? "suggestDetail" : "google:suggestdetail";
  const suggestRelevance = request?.query?.type === "json" ? "suggestRelevance" : "google:suggestrelevance";
  const verbatimrelevance = request?.query?.type === "json" ? "verbatimrelevance" : "google:verbatimrelevance";
  const headerTexts = request?.query?.type === "json" ? "headerTexts" : "google:headertexts";
  const clientData = request?.query?.type === "json" ? "clientData" : "google:clientdata";
  const googleRes = {
    [`${suggestType}`]: [],
    [`${headerTexts}`]: [],
    [`${clientData}`]: [],
    [`${suggestSubtypes}`]: [],
    [`${suggestDetail}`]: [],
    [`${suggestRelevance}`]: [],
  };
  results.sort((a, b) => (b[suggestRelevance] || 0) - (a[suggestRelevance] || 0));
  // One row per suggestion, ignoring case. A rich row (entity/template/ENTITY type) replaces a plain one
  // in the plain row's higher-ranked slot, so "brad pitt" becomes "Brad Pitt — American actor" with its picture.
  const richness = item => (item[suggestDetail]?.entityInfo || item[suggestDetail]?.template ? 2 : 0)
    + ([].concat(item[suggestType]).some(type => type === 'ENTITY' || type === 'PERSON') ? 1 : 0);
  const slots = new Map<string, number>();
  const deduped: any[] = [];
  for (const item of results) {
    // Rich rows (entity cards) and plain rows may share a string: the entity card renders by
    // title, so the plain completion row for the same typed query must survive beside it.
    const key = item.suggestion.toLowerCase()
      + (item[suggestType] === 'CALCULATOR' ? '\0calc' : '')
      + (richness(item) >= 2 ? '\0rich' : '\0plain');
    const slot = slots.get(key);
    if (slot === undefined) { slots.set(key, deduped.length); deduped.push(item); }
    else if (richness(item) > richness(deduped[slot])) deduped[slot] = { ...item, [suggestRelevance]: deduped[slot][suggestRelevance] };
  }
  results = deduped;
  if (request?.query?.type === "json" || request?.query?.format === "json") return results;
  const searchFormat: Array<any> = ["", [], [], []];
  searchFormat[0] = request.query.q;
  try {
    if(request.query.client !== 'firefox') {
  const decoder = new TextDecoder('utf8');
  results = results.reduce((acc,val) => ([
    ...acc, {...val, 
      [`${suggestDetail}`]: {
        ...(val[`${suggestDetail}`].template ? { "google:suggesttemplate": val[`${suggestDetail}`].template } : {}),
        "google:entityinfo": Buffer.from((val[`${suggestDetail}`].entityInfo ? withOmniboxImage(val[`${suggestDetail}`].entityInfo, request.hostname) : new EntityInfo({
          name: val[`${suggestDetail}`].t,
          imageUrl: ["ENTITY", "PERSON"].includes(val[`${suggestType}`]) ? omniboxImage(val[`${suggestDetail}`].i, request.hostname) : undefined,
          dominantColor: val[`${suggestDetail}`].dc,
          annotation: val[`${suggestDetail}`].a,
        }).toBinary())).toString('base64')
      },}
    ])
      , []);
  }
  results.forEach((res) => {
    // const converted = request?.query?.format === 'json' ? res : convert(res);
    Object.entries(res).forEach(([k, v], i) => {
      try {
        k === "suggestion" ? searchFormat[1].push(v) && searchFormat[2].push("") : googleRes[k].push(v);
      } catch (e) {
        console.log("ERROR AT", k);
      }
    });
  });

  googleRes[verbatimrelevance] = typeof results[0] !== "undefined" ? results[0][`${suggestRelevance}`] : 555;
  // console.log(googleResType);
  request.query.client !== 'firefox' ? searchFormat.push(googleRes) : searchFormat[3] = googleRes;

}
catch(e){
  console.log(e);
}
const header = (request.query?.client || 'chrome-omni')?.toLowerCase() === 'firefox' ? '' : `)]}'\n`;
  return reply
    .code(200)
    .header("Content-disposition", "attachment; filename=xd.txt")
    .type("text/javascript; charset=UTF-8")
    .send(`${header}${JSON.stringify(searchFormat)}`);
};
const fetchResult = async (signal: AbortSignal, request, results: any[], answerReady: () => void, meta: { bangIcon?: string; usedSolve?: boolean } = {}) => {
  warmCryptoPrices();
  const ax = axios.create({
    httpAgent, // httpAgent: httpAgent -> for non es6 syntax
    httpsAgent,
    signal,
    timeout: UPSTREAM_TIMEOUT_MS,
  });
  const suggestType = request?.query?.type === "json" ? "suggestType" : "google:suggesttype";
  const suggestSubtypes = request?.query?.type === "json" ? "suggestSubtypes" : "google:suggestsubtypes";
  const suggestDetail = request?.query?.type === "json" ? "suggestDetail" : "google:suggestdetail";
  const suggestRelevance = request?.query?.type === "json" ? "suggestRelevance" : "google:suggestrelevance";
  const verbatimrelevance = request?.query?.type === "json" ? "verbatimrelevance" : "google:verbatimrelevance";
  const headerTexts = request?.query?.type === "json" ? "headerTexts" : "google:headertexts";
  const clientData = request?.query?.type === "json" ? "clientData" : "google:clientdata";
  const searchRegex = request.query?.q?.match(/(?<hasBang>\!?)(?<bang>(?<=\!)[\w\d-_]+)?([\s\+]+)?(?<search>.*)?/);
  const { search, bang: bangSlug } = searchRegex?.groups ?? {};
  const q = request.query?.q;
  const bangQuery = /^![\w-]+\s/.test(q);
  const searchingBang = typeof bangSlug === "string" && typeof search !== "undefined";
  const addToResults = (suggestion, type, subtypes, detail, relevance) => {
    if (signal.aborted) return;
    const cleanDetail = Object.fromEntries(Object.entries(detail || {}).map(([key, value]) => [key, typeof value === 'string' ? plainText(value) : value]));
    results.push({ suggestion: plainText(String(suggestion)), [suggestType]: type, [suggestSubtypes]: subtypes, [suggestDetail]: cleanDetail, [suggestRelevance]: relevance });
  };

  const googleQuery = bangQuery ? search || "" : searchingBang ? search : q;
  const googleTask = getGoogleRichSuggestions(googleQuery, bangQuery ? bangSlug : undefined, signal, request.query, bangQuery ? q.length - googleQuery.length : 0).then(googleResults => {
    if (googleResults.length) recordRichHit('google');
    googleResults.forEach((item) => addToResults(item.suggestion, item.type || "QUERY", item.subtypes || [], {
      a: item.annotation,
      dc: item.dominantColor || "",
      i: featureIcon(item)?.startsWith('/') ? `https://${request.hostname}${featureIcon(item)}` : featureIcon(item) || "",
      template: item.suggestTemplate,
      entityInfo: item.entityInfo,
      category: item.categories,
      website: item.website,
      q: item.searchParameters || "",
      t: item.title,
    }, item.relevance));
  }).catch(() => {});

  const braveTask = braveSuggestions(googleQuery, bangQuery ? bangSlug : undefined, signal, request.query).then(items => {
    if (items.length) recordRichHit('brave');
    for (const item of items) {
      addToResults(item.suggestion, item.type || 'QUERY', [], {
        a: item.annotation, t: item.title, dc: '', q: '',
        i: item.image || '',
        entityInfo: item.entityInfo,
      }, item.relevance);
    }
  }).catch(() => {});

  // "!gh test": the bang's icon, for the plain query suggestions that follow it (see withBangIcon).
  const bangIconTask = (async () => {
    if (!bangQuery) return;
    const slug = (bangSlug || "").toLowerCase();
    const custom = getBangs(request.headers.cookie).find(s => s.aliases.includes(slug));
    const builtIn = custom?.favicon ? `/icons/${custom.favicon}` : commandIcon(slug);
    if (builtIn) { meta.bangIcon = builtIn.startsWith('/') ? `https://${request.hostname}${builtIn}` : builtIn; return; }
    const ddg = ddgBangs.find(b => b[0] === slug);
    if (ddg) meta.bangIcon = ddgIcon(ddg[2]);
  })().catch(() => {});

  const solveTask = evaluateSolve(q || '', solveSessionId(request)).then(outcome => {
    if (!outcome) return;
    meta.usedSolve = true;
    const isJson = request?.query?.type === "json" || request?.query?.format === "json";
    const subtypes = isJson ? ["solve"] : [512, 433];
    const singleColor = outcome.colors?.length === 1 && outcome.linesUsed === 1 ? outcome.colors[0] : undefined;
    const singleChart = outcome.chart && !outcome.expression.includes(' ; ') ? outcome.chart : undefined;
    const lastColor = outcome.colors?.[outcome.colors.length - 1];
    const display = outcome.cleared ? outcome.answer
      : singleChart ? singleChart.pointsJson
      : singleColor ? `${singleColor.hex} · ${singleColor.rgb}`
      : outcome.answer;
    const annotation = outcome.cleared ? 'SolveEngine session cleared'
      : singleChart ? `${singleChart.label} (${singleChart.count} points)${outcome.contextSummary ? ` · ${outcome.contextSummary}` : ''}`
      : singleColor ? `${singleColor.hsl} · ${outcome.expression}`
      : `${outcome.expression}${outcome.contextSummary ? ` · ${outcome.contextSummary}` : ''}`;
    addToResults(outcome.cleared ? 'clear' : singleChart ? singleChart.pointsJson : singleColor ? `!redirect https://coolors.co/${singleColor.hex.slice(1)}` : display, "ENTITY", subtypes, {
      a: annotation,
      dc: lastColor ? lastColor.hex : "#424242",
      i: lastColor ? `https://${request.hostname}/color/${lastColor.hex.slice(1)}.svg` : `https://${request.hostname}/icon/chromium/equal.svg`,
      q: "",
      t: display,
    }, 9500);
    // For multi-expression queries with colors, emit a dedicated color swatch row for each color.
    if (outcome.colors && !singleColor) {
      const seen = new Set<string>();
      outcome.colors.forEach((c, idx) => {
        if (seen.has(c.hex)) return;
        seen.add(c.hex);
        addToResults(`!redirect https://coolors.co/${c.hex.slice(1)}`, "ENTITY", subtypes, {
          a: `${c.hsl} · ${c.expression}`,
          dc: c.hex,
          i: `https://${request.hostname}/color/${c.hex.slice(1)}.svg`,
          q: "",
          t: `${c.hex} · ${c.rgb}`,
        }, 9400 - idx);
      });
    }
    if (outcome.cleared) answerReady();
  }).catch(() => {});

  let listCatalogCache: ReturnType<typeof catalogEntries> | undefined;
  const listCatalog = () => listCatalogCache ??= catalogEntries(BANG_DOCS, ddgBangs as string[][]);
  const listMatch = q.match(/^!list(?:\s+([\s\S]*))?$/i);
  // "!wiki turing machine": Google answers exact-entity queries with entity cards only, and the
  // entity row renders by title — so the typed query itself needs its own completion row, styled
  // with the bang's favicon.
  // "!wiki turing machine": Google answers exact-entity queries with entity cards only, and the
  // entity row renders by title — so the typed query itself needs its own completion row, styled
  // with the bang's favicon.
  const verbatimTask = Promise.resolve(bangQuery ? q : null).then(verbatim => {
    if (!verbatim) return;
    const slug = (bangSlug || '').toLowerCase();
    const custom = getBangs(request.headers.cookie).find(bang => bang.aliases.includes(slug));
    const ddg = ddgBangs.find(bang => bang[0] === slug);
    const bangName = custom?.name || ddg?.[1] || 'emu search';
    const builtIn = custom?.favicon ? `https://${request.hostname}/icons/${custom.favicon}` : commandIcon(slug) ? `https://${request.hostname}${commandIcon(slug)}` : '';
    const icon = builtIn || (ddg ? ddgIcon(ddg[2]) : '');
    const annotation = search ? `Search ${bangName} for “${search}”` : `Search ${bangName}`;
    addToResults(verbatim, 'QUERY', [], {
      a: annotation, dc: '#DE5833', i: icon, q: '', t: verbatim,
    }, 7900);
  }).catch(() => {});

  const listTask = listMatch ? Promise.resolve(listMatch[1] ?? '').then(arg => {
    const pageMatch = arg.match(/^([\s\S]*?)(?:\s+(\d{1,4}))?$/);
    let query = (pageMatch?.[1] ?? arg).trim();
    let page = Math.max(1, Number(pageMatch?.[2] ?? 1));
    // A bare number is a page into the unfiltered list, not a search for that number.
    const catalog = listCatalog();
    const pages = Math.max(1, Math.ceil(catalog.length / 10));
    if (/^\d{1,4}$/.test(arg) && Number(arg) >= 1 && Number(arg) <= pages) { query = ''; page = Number(arg); }
    const matches = query ? searchBangs(query, catalog, 500) : catalog;
    const total = matches.length;
    const browse = (total: number, pages: number) => ({
      suggestion: query ? `!list ${query}${page > 1 ? ` ${page}` : ''}` : page > 1 ? `!list ${page}` : '!list ',
      title: '!list',
      annotation: query
        ? `${total} bang${total === 1 ? '' : 's'} match “${query}”${pages > 1 ? ` · page ${Math.min(page, pages)} of ${pages}` : ''} · Enter opens search.emu.sh/bangs`
        : `${total.toLocaleString()} bangs · page ${Math.min(page, pages)} of ${pages} · Enter opens search.emu.sh/bangs`,
      image: '/icon/bang/search.svg',
      relevance: 9350,
    });
    const rows: Array<{ suggestion: string; title: string; annotation: string; image: string; relevance: number }> = [browse(total, pages)];
    matches.slice((page - 1) * 10, page * 10).forEach((entry, i) => rows.push({
      suggestion: entry.usage ?? `!${entry.trigger} [query]`,
      title: entry.title,
      annotation: entry.destination ? `${entry.name} · ${entry.destination}` : `${entry.name} · Usage: ${entry.usage}`,
      image: entry.icon.startsWith('/') ? `https://${request.hostname}${entry.icon}` : entry.icon,
      relevance: 9300 - i,
    }));
    return rows;
  }).then(rows => {
    rows.forEach(item => addToResults(item.suggestion, "ENTITY", ["emu"], {
      a: item.annotation,
      dc: "#DE5833",
      i: item.image.startsWith('/') ? `https://${request.hostname}${item.image}` : item.image,
      q: "",
      t: item.title,
    }, item.relevance));
  }).catch(() => {}) : Promise.resolve();

  const richTask = getRichSuggestions(q, signal).then(richResults => {
    richResults.forEach((item, index) => {
    const icon = featureIcon({ ...item, type: item.type || (/^(Unit conversion|Frankfurter exchange rate)/i.test(item.annotation) ? "CALCULATOR" : "ENTITY") });
    addToResults(item.suggestion, item.type || (/^(Unit conversion|Frankfurter exchange rate)/i.test(item.annotation) ? "CALCULATOR" : "ENTITY"), ["emu"], {
      a: item.annotation,
      dc: "#DE5833",
      i: icon?.startsWith('/') ? `https://${request.hostname}${icon}` : icon || "",
      q: "",
      t: item.title,
    }, item.relevance ?? 7000 - index);
    });
    if (richResults.length) recordRichHit('rich');
    if (richResults.length && !bangQuery) answerReady();
  }).catch(() => {});

  const bangHelpTask = Promise.resolve(bangHelpSuggestions(q, request.headers.cookie)).then(rows => {
    rows?.forEach(item => addToResults(item.suggestion, "ENTITY", ["emu"], {
      a: item.annotation,
      dc: "#DE5833",
      i: item.image?.startsWith('/') ? `https://${request.hostname}${item.image}` : item.image || "",
      q: "",
      t: item.title,
    }, item.relevance ?? 4500));
  }).catch(() => {});
  getBangs(request.headers.cookie).forEach(s => {
    if (q?.startsWith("!") && (bangQuery ? s.aliases.includes((bangSlug || "").toLowerCase()) : s.aliases.some(a => a.startsWith((bangSlug || "").toLowerCase())))) {
      addToResults(`!${bangQuery ? bangSlug : s.name}${search ? ` ${search}` : ""}`, "ENTITY", ["Custom Bang", "BANG", bangDestination(s, search || "") || s.url], {
        a: bangDestination(s, search || "") || s.url,
        dc: "#DE5833",
        i: `https://search.emu.sh/icons/${s.favicon}`,
        q: " ",
        t: `!${s?.name} - ${s?.description}: ${search}`,
      }, bangQuery ? 100 : s.aliases.includes((bangSlug || "").toLowerCase()) ? 8000 : 6000);
      if (!bangQuery && s.aliases.includes((bangSlug || "").toLowerCase())) answerReady();
    }
  });
  const cryptoSearch = request.query?.q.trim()?.match(/(?<coef>\d+(?:\.\d+)?)?\s?(?<symbol>.*)?/);
  const assets = cryptoSearch?.groups?.symbol?.length > 2
    ? cryptoAssets.filter(a => 
        a.assetSymbol.toLowerCase() === cryptoSearch?.groups?.symbol?.toLowerCase() ||
        a.assetSymbol.toLowerCase().startsWith(cryptoSearch?.groups?.symbol?.toLowerCase()) ||
        a.assetName.toLowerCase() === cryptoSearch?.groups?.symbol?.toLowerCase()
      ).sort((a, b) => Number(b.assetSymbol.toLowerCase() === cryptoSearch?.groups?.symbol?.toLowerCase())
        - Number(a.assetSymbol.toLowerCase() === cryptoSearch?.groups?.symbol?.toLowerCase()))
    : [];

  const cryptoTask = (async () => {
  if (assets.length > 0) {
    const symbol = assets[0].assetSymbol;
    const usd = await usdPrice(symbol);
    if (!usd) return;
    const coef = Number(cryptoSearch?.groups?.coef ?? 1);
    const total = coef * usd;
    const price = total.toLocaleString("en-US", total >= 0.99
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : { maximumSignificantDigits: 4 });
    addToResults(
      `!cmc ${assets[0].assetName.toLowerCase().replace(" ", "-")}`,
      "ENTITY",
      ["crypto"],
      {
        a: `${assets[0].assetName} - ${assets[0].description}`,
        dc: "#DE5833",
        i: assets[0].image,
        q: "",
        t: `${coef} ${symbol} = $${price} USD`,
      },
      1999
    );    
  }

  })().catch(() => {});
  const legacyTask = (async () => {
    await Promise.allSettled([
      // Dig and ip2location
      (async () => {
        const dns = parseDnsQuery(q);
        if (dns) {
          const response = await resolver.query(dns.domain, dns.type, "POST", null, UPSTREAM_TIMEOUT_MS);

          await Promise.all(
            response.answers.map(async (ans, i) => {
              let answer = ans?.data?.exchange || ans?.data;
              let ip = "";
              // IP
              if (
                typeof answer === "string" &&
                answer?.match(/^(([0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])\.){3}([0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])$/)
              ) {
                ip = answer;
              }
              let geolocation: any = {};
              if (await maxmind.validate(ip)) {
                const lookup = await openGeoDb();
                geolocation = await lookup.get(ip);
              }
              addToResults(`!redirect https://toolbox.googleapps.com/apps/dig/?cache=${i}#${dns.type}/${dns.domain}`, "ENTITY", [512, 433], {
                  a: `${ans.name} ${ans.ttl} ${ans.class} ${ans.type} ${ans.data?.exchange || ans.data}`,
                  dc: "#DE5833",
                  i:
                    typeof geolocation?.country?.iso_code !== "undefined"
                      ? `${flagUrl(geolocation?.country?.iso_code)}?cache=${i}`
                      : `https://${request.hostname}/icon/DNS.svg`,
                  q: "",
                  t: `${ans.name} ${ans.ttl} ${ans.class} ${ans.type} ${ans.data?.exchange || ans.data}`,
                }, 6500 - i);
              if (results.length) return results;
            })
          );
        } else {
          if (typeof search === "string" && maxmind.validate(search?.trim())) {
            const lookup = await openGeoDb();
            const geolocation = await lookup.get(search.trim());
            addToResults(search, "ENTITY", ["Country"], {
              a: `${geolocation?.city?.names?.en ? `${geolocation?.city?.names?.en}, ` : ""}${
                geolocation?.subdivisions?.length ? `${geolocation?.subdivisions[0]?.iso_code}, ` : ""
              } ${geolocation?.country?.names?.en} ${(geolocation as any)?.location?.latitude} ${(geolocation as any)?.location?.longitude}`,
              dc: "#DE5833",
              i: geolocation?.country?.iso_code ? flagUrl(geolocation.country.iso_code) : `https://${request.hostname}/icon/DNS.svg`,
              q: "test",
              t: `${search}`,
            }, 9999);
          }
        }
        if (results.length > 0) return results;
        else return [];
      })(),
      //DuckDuckGo bangs, answered from the bundled snapshot (scripts/update-bangs.mjs)
      (async () => {
        if (bangQuery || typeof bangSlug !== "string" || request.query.q.trim() === "") return [];
        ddgBangMatches(bangSlug.toLowerCase()).forEach(([trigger, name, domain], i) => {
          const phrase = `!${trigger}`;
          const t = `${phrase}${search ? ` ${search}` : ""} -  ${name}`;
          if (!searchingBang) {
            // Unique per row so Chrome keeps each icon, but stable so the browser can cache it.
            addToResults(`${phrase} ${search ? `${search}` : ""}`, "ENTITY", ["DuckDuckGo"], {
              a: name, dc: "#DE5833", i: `${ddgIcon(domain)}&cache=${i}`, q: "bang", zae: "/g/test", t,
            }, 6000 - results.length);
          } else {
            addToResults(`${phrase}${search ? ` ${search}` : ""}`, "ENTITY", ["DuckDuckGo"], {
              a: name, dc: "#DE5833", i: ddgIcon(domain), q: "alice=true", zae: "/g/test", t,
            }, 800 - results.length);
          }
        });
        return results;
      })(),
    ]);
  })();
  await Promise.allSettled([solveTask, richTask, bangHelpTask, listTask, verbatimTask, googleTask, braveTask, cryptoTask, legacyTask, bangIconTask]);
};
const suggest: FastifyPluginAsync = async (fastify, opts): Promise<void> => {
  fastify.get("/suggest", async function (request: any, reply) {
    if (typeof request.query.q !== 'string') return reply.header("Cache-Control", PRIVATE_SUGGEST_CACHE).code(400).send({ error: 'q must be a string' });
    const controller = new AbortController();
    const results: any[] = [];
    const meta: { bangIcon?: string; usedSolve?: boolean } = {};
    let deadline: ReturnType<typeof setTimeout>;
    const disconnected = () => controller.abort();
    reply.raw.once('close', disconnected);
    let answerReady: () => void;
    const decisiveAnswer = new Promise<void>(resolve => { answerReady = resolve; });
    let timedOut = false;
    try {
      await Promise.race([
        fetchResult(controller.signal, request, results, answerReady, meta).catch(() => {}),
        decisiveAnswer,
        new Promise<void>(resolve => { deadline = setTimeout(() => { timedOut = true; resolve(); }, 700); }),
      ]);
      controller.abort();
      const client = request.query?.type === 'json' || request.query?.format === 'json' ? 'web'
        : String(request.query?.client || 'chrome-omni').toLowerCase().slice(0, 24);
      recordSuggestMetrics({
        client,
        format: request.query?.type === 'json' || request.query?.format === 'json' ? 'json' : 'omni',
        hasBang: String(request.query.q || '').trimStart().startsWith('!'),
        timedOut,
        resultCount: results.length,
        queryLength: String(request.query.q || '').length,
      });
      const cacheControl = suggestCacheControl(request, results, Boolean(meta.usedSolve));
      reply.header("Cache-Control", cacheControl);
      if (cacheControl === PUBLIC_SUGGEST_CACHE) reply.header("Vary", BANGS_VARY);
      return sendReply(request, withBangIcon(request, results, meta.bangIcon), reply);
    } finally {
      clearTimeout(deadline);
      reply.raw.removeListener('close', disconnected);
    }
  });
};

export default suggest;
