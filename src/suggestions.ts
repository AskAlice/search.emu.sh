function Suggestion(name: string, aliases: string[], url: string, favicon: string, description: string) {
  this.name = name;
  this.aliases = aliases;
  this.aliases.unshift(name);
  this.url = url;
  this.favicon = favicon;
  this.description = description;
}

const suggestions = [];
const search = `~QUERYHERE~`;
suggestions.push(new Suggestion("redirect", [], `${search}`, "redirect.png", "redirect to url"));
suggestions.push(
  new Suggestion(
    "ebo",
    ["ebayorders"],
    `https://www.ebay.com/mye/myebay/v2/purchase?page=1&q=${search}&mp=purchase-search-module-v2&type=v2&pg=purchase`,
    "ebay.png",
    "ebay orders"
  )
);
suggestions.push(
  new Suggestion(
    "orders",
    ["o"],
    `https://www.amazon.com/your-orders/search?search=${search}`,
    "amazon-32.jpg",
    "Order history: !orders [site] <query>"
  )
);

export default suggestions;

export type CustomBang = { name: string; aliases: string[]; url: string; favicon: string; description: string };
export const BANG_COOKIE = 'emu_bangs';

export function validateBangs(value: unknown): CustomBang[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error('Use at most 20 custom bangs.');
  const used = new Set<string>();
  return value.map(item => {
    if (!item || typeof item.name !== 'string' || !Array.isArray(item.aliases) ||
        typeof item.url !== 'string' || typeof item.description !== 'string') throw new Error('Invalid bang fields.');
    const name = item.name.trim().toLowerCase();
    const aliases = Array.from(new Set([name, ...item.aliases.map(a => typeof a === 'string' ? a.trim().toLowerCase() : '')]));
    for (const alias of aliases) {
      if (!/^[a-z0-9_-]{1,32}$/.test(alias) || used.has(alias)) throw new Error('Bang names and aliases must be unique, using letters, numbers, _ or -.');
      used.add(alias);
    }
    if (item.url.length > 1000 || item.description.length > 120) throw new Error('URL or description is too long.');
    // The built-in redirect deliberately accepts the query itself as its destination.
    if (item.url !== '~QUERYHERE~') {
      let url: URL;
      try { url = new URL(item.url); } catch { throw new Error('Enter an absolute HTTP or HTTPS URL.'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS URL without credentials.');
    }
    return { name, aliases, url: item.url, description: item.description, favicon: suggestions.find(s => s.name === name)?.favicon || '' };
  });
}

export function getBangs(cookie = ''): CustomBang[] {
  try {
    const value = cookie.split(';').map(part => part.trim()).find(part => part.startsWith(BANG_COOKIE + '='));
    if (value) return validateBangs(JSON.parse(decodeURIComponent(value.slice(BANG_COOKIE.length + 1))));
  } catch { /* Ignore invalid or obsolete session cookies. */ }
  return suggestions;
}

// "!orders <site> <query>": the first word picks the shop; anything else searches Amazon orders.
// Empty search template means the shop's order search is client-side only (no URL query param) so it opens the orders list.
const ORDER_SITES: [string[], string, string][] = [
  [['amazon', 'amazon.com', 'amz', 'az', 'a'], 'https://www.amazon.com/your-orders/search?search=', 'https://www.amazon.com/your-orders/orders'],
  [['ebay', 'ebay.com', 'eb', 'e'], 'https://www.ebay.com/mye/myebay/v2/purchase?page=1&mp=purchase-search-module-v2&type=v2&pg=purchase&q=', 'https://www.ebay.com/mye/myebay/purchase'],
  [['aliexpress', 'aliexpress.com', 'ali', 'ae'], '', 'https://www.aliexpress.com/p/order/index.html'],
  [['temu', 'temu.com'], '', 'https://www.temu.com/bgt_orders.html'],
  [['walmart', 'walmart.com', 'wm'], '', 'https://www.walmart.com/orders'],
  [['target', 'target.com'], '', 'https://www.target.com/orders'],
  [['bestbuy', 'bestbuy.com', 'bb'], '', 'https://www.bestbuy.com/profile/ss/orders'],
  [['costco', 'costco.com'], '', 'https://www.costco.com/OrderStatusCmd'],
  [['newegg', 'newegg.com', 'ne'], '', 'https://secure.newegg.com/orders/list'],
  [['homedepot', 'homedepot.com', 'hd'], '', 'https://www.homedepot.com/myaccount/purchase-history'],
  [['etsy', 'etsy.com'], '', 'https://www.etsy.com/your/purchases'],
];
export function ordersUrl(query: string): string {
  const [first, ...rest] = query.trim().split(/\s+/);
  const site = ORDER_SITES.find(([names]) => names.includes(first?.toLowerCase()));
  const [, search, list] = site || ORDER_SITES[0];
  const text = (site ? rest.join(' ') : query).trim();
  return text && search ? search + encodeURIComponent(text) : list;
}

export function bangDestination(bang: CustomBang, query: string): string | undefined {
  // Built-in !orders only (old cookies still hold the smile.amazon.com URL); a user's own !orders URL wins.
  if (bang.name === 'orders' && /^https:\/\/(www|smile)\.amazon\.com\//.test(bang.url)) return ordersUrl(query);
  try {
    const value = bang.url === '~QUERYHERE~' ? query : bang.url.split('~QUERYHERE~').join(encodeURIComponent(query));
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol)) return url.href;
  } catch { /* Invalid redirect input falls back to normal search. */ }
}
