import { test } from 'tap';
import { ordersUrl } from '../../src/suggestions';

test('!orders picks the shop from the first word, defaulting to Amazon', async t => {
  t.equal(ordersUrl('usb-c cable'), 'https://www.amazon.com/your-orders/search?search=usb-c%20cable');
  t.equal(ordersUrl('az usb-c cable'), 'https://www.amazon.com/your-orders/search?search=usb-c%20cable');
  t.equal(ordersUrl('amazon.com shoes'), 'https://www.amazon.com/your-orders/search?search=shoes');
  t.match(ordersUrl('eb shoes'), /^https:\/\/www\.ebay\.com\/mye\/myebay\/v2\/purchase\?.*&q=shoes$/);
  t.match(ordersUrl('EBAY.com red shoes'), /&q=red%20shoes$/);
  t.equal(ordersUrl('e'), 'https://www.ebay.com/mye/myebay/purchase');
  t.equal(ordersUrl('ali cable'), 'https://www.aliexpress.com/p/order/index.html');
  t.equal(ordersUrl('temu'), 'https://www.temu.com/bgt_orders.html');
  t.equal(ordersUrl('wm'), 'https://www.walmart.com/orders');
  t.equal(ordersUrl('target'), 'https://www.target.com/orders');
  t.equal(ordersUrl('etsy'), 'https://www.etsy.com/your/purchases');
  t.equal(ordersUrl(''), 'https://www.amazon.com/your-orders/orders');
  t.equal(ordersUrl('eastern shoes'), 'https://www.amazon.com/your-orders/search?search=eastern%20shoes', 'only an exact site word switches shop');
});

test('built-in !orders routes by site; a custom !orders URL is kept', async t => {
  const { bangDestination, default: defaults } = await import('../../src/suggestions');
  const builtIn = { ...defaults.find(b => b.name === 'orders') };
  t.match(bangDestination(builtIn, 'ebay shoes'), /ebay\.com.*&q=shoes$/);
  t.match(bangDestination({ ...builtIn, url: 'https://smile.amazon.com/gp/your-account/order-history?search=~QUERYHERE~' }, 'e x'), /ebay\.com/);
  t.equal(bangDestination({ ...builtIn, url: 'https://example.com/?q=~QUERYHERE~' }, 'ebay shoes'), 'https://example.com/?q=ebay%20shoes');
});
