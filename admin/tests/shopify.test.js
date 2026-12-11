// API tests for the deeper Shopify connection: packs, connection check, abandoned checkouts, delivery times,
// channels, costs from Shopify, and changes written back to Shopify (against a fake Shopify).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-admin-shopify-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
process.env.PACK_HELPER_FROM = 'off'; // these tests cover the dashboard's own pack stock option, without the Cloudflare helper

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { setSecret, setSetting } = await import('../server/settings.js');
const { cairoDate } = await import('../server/money.js');
const { mapOrder } = await import('../server/integrations/shopify.js');

// Calls to *.myshopify.com go to this fake; everything else (the test client) goes to the real fetch.
const realFetch = globalThis.fetch;
const shopCalls = [];
let shopReply = () => ({ data: {} });
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('.myshopify.com')) {
    const body = JSON.parse(opts.body);
    shopCalls.push(body);
    return new Response(JSON.stringify(shopReply(body)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(url, opts);
};

let server, base;
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await realFetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
}
const owner = client();
const staff = client();
const today = cairoDate();
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

test('setup: sign in, sample data that mirrors the store', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const u = await owner.post('/users', { email: 'staff@test.local', name: 'Staff', role: 'staff' });
  assert.equal((await staff.post('/auth/login', { email: 'staff@test.local', password: u.body.temporary_password })).status, 200);
  assert.equal((await owner.post('/sample', { action: 'load' })).status, 200);
});

test('packs: detected by type, fixed pack contents, suggested costs, pieces sold and the Shopify stock gap', async () => {
  const d = (await owner.get('/packs')).body;
  const byo = d.packs.filter((p) => p.kind === 'byo').map((p) => p.title).sort();
  const fixed = d.packs.filter((p) => p.kind === 'fixed').map((p) => p.title).sort();
  assert.deepEqual(byo, ['Build Your Own Pack (3 Pack)', 'Build Your Own Pack (4 Pack)']);
  assert.deepEqual(fixed, ['Cotton Candy - Pack of 2', 'Essential Basics - Pack of 2']);
  const ess = d.packs.find((p) => p.title === 'Essential Basics - Pack of 2');
  assert.deepEqual(ess.components.map((c) => c.title).sort(), ['Black Essential Basics', 'White Essential Basics']);
  assert.equal(ess.suggested_cost, 14000 + 14000, 'sum of the two parts');
  const b3 = d.packs.find((p) => p.title.includes('3 Pack'));
  assert.ok(b3.pieces_sold > 0 && b3.pieces_sold % 3 === 0 && b3.pieces_sold <= b3.packs_sold * 3, 'three pieces per kept pack (a refunded pack returns all three)');
  assert.ok(d.mix.pieces > 0 && d.mix.combos.length > 0 && d.mix.unmatched.length === 0);
  const gapTotal = d.stock_gap.reduce((s, x) => s + x.units, 0);
  assert.equal(gapTotal, d.mix.pieces, 'every piece sold in a pack is stock Shopify never deducted');
  assert.ok(d.products.every((p) => !/pack/i.test(p.title)), 'pack products are not offered as parts');
});

test('packs: setting fixed pack contents is validated and changes the pieces', async () => {
  const id = 'sample:pack-2-candy';
  assert.equal((await staff.put(`/packs/${encodeURIComponent(id)}/components`, { components: [] })).status, 200, 'staff may manage products');
  const alerts = (await owner.get('/dashboard')).body.alerts;
  assert.ok(alerts.some((x) => x.type === 'packs' && x.items.includes('Cotton Candy - Pack of 2')), 'a fixed pack without contents raises an alert');
  assert.ok(alerts.some((x) => x.type === 'abandoned'), 'recent abandoned checkouts raise an alert');
  assert.equal((await owner.put(`/packs/${encodeURIComponent(id)}/components`, { components: [{ component_product_id: id, quantity: 1 }] })).status, 400, 'not itself');
  assert.equal((await owner.put(`/packs/${encodeURIComponent(id)}/components`, { components: [{ component_product_id: 'sample:candy-pink', quantity: 2 }] })).status, 200);
  const pk = (await owner.get('/packs')).body.packs.find((p) => p.id === id);
  assert.equal(pk.components[0].quantity, 2);
  assert.equal(pk.pieces_sold, pk.packs_sold * 2);
  await owner.put(`/packs/${encodeURIComponent(id)}/components`, { components: [{ component_product_id: 'sample:candy-pink', quantity: 1 }, { component_product_id: 'sample:candy-blue', quantity: 1 }] });
});

test('packs: an unmatched piece shows up and an alias fixes it everywhere', async () => {
  // an order whose pack piece names a product that does not exist under that name
  await db.query(`insert into orders(id, name, created_at, local_date, subtotal, total, source) values ('t:o1', '#T1', now(), $1, 80000, 80000, 'sample')`, [today]);
  await db.query(`insert into order_items(id, order_id, product_id, variant_id, title, quantity, price, properties) values ('t:l1', 't:o1', 'sample:pack-3', 'sample:pack-3:default', 'Build Your Own Pack (3 Pack)', 1, 80000, $1)`,
    [JSON.stringify({ 'Item 1': 'Black Basics Old Name (Black / M)', 'Item 2': 'Pink Cotton Candy (Pink / S)', 'Item 3': 'Pink Cotton Candy (Pink / S)' })]);
  let d = (await owner.get('/packs')).body;
  assert.equal(d.mix.unmatched.length, 1);
  assert.equal(d.mix.unmatched[0].key, '?Black Basics Old Name (Black / M)');
  assert.equal((await owner.post('/packs/aliases', { text: 'Black Basics Old Name (Black / M)', variant_id: 'sample:black-essential:M' })).status, 200);
  d = (await owner.get('/packs')).body;
  assert.equal(d.mix.unmatched.length, 0);
  assert.equal(d.aliases[0].product_title, 'Black Essential Basics');
});

test('restock counts pieces sold inside packs toward the real sizes', async () => {
  const r = (await owner.get('/restock')).body;
  const sizes = r.products.flatMap((p) => p.sizes);
  assert.ok(sizes.some((s) => s.in_packs > 0), 'some sales came from packs');
  for (const s of sizes) assert.ok(s.units >= s.in_packs);
  assert.ok(!r.products.some((p) => /Build Your Own/.test(p.title)), 'packs themselves have no stock to plan');
});

test('abandoned checkouts: recovered ones are recognised; open ones get a WhatsApp message with the link', async () => {
  const d = (await owner.get('/abandoned')).body;
  assert.equal(d.checkouts.length, 12);
  const completed = d.checkouts.filter((x) => x.completed_at);
  assert.ok(completed.length > 0 && completed.every((x) => x.recovered && !x.whatsapp));
  const open = d.checkouts.find((x) => !x.recovered);
  assert.match(open.whatsapp, /^https:\/\/wa\.me\/2010\d{8}\?text=/);
  const text = decodeURIComponent(open.whatsapp.split('text=')[1]);
  assert.ok(text.includes(open.url) && text.includes(open.items[0].title), text);
  assert.equal(d.summary.open + d.summary.recovered, d.summary.total);
  // a later order from the same phone counts as recovered
  const cust = await db.one('select id from customers where phone is not null limit 1');
  const ac = open;
  await db.query('update abandoned_checkouts set phone = (select phone from customers where id = $1) where id = $2', [cust.id, ac.id]);
  await db.query(`insert into orders(id, name, created_at, local_date, subtotal, total, customer_id, source) values ('t:o2', '#T2', now() + interval '1 minute', $1, 100, 100, $2, 'sample')`, [today, cust.id]);
  const again = (await owner.get('/abandoned')).body.checkouts.find((x) => x.id === ac.id);
  assert.equal(again.recovered, true); assert.equal(again.recovered_order, '#T2');
  assert.equal((await owner.patch(`/abandoned/${encodeURIComponent(d.checkouts[1].id)}`, { contacted: true, note: 'Sent on WhatsApp' })).status, 200);
  assert.equal((await owner.get('/abandoned')).body.summary.contacted, 1);
  assert.equal((await owner.put('/abandoned/template', { template: 'No link here' })).status, 400);
  assert.equal((await owner.put('/abandoned/template', { template: 'Ahlan {name}! {link}' })).status, 200);
  const custom = (await owner.get('/abandoned')).body.checkouts.find((x) => x.whatsapp);
  assert.match(decodeURIComponent(custom.whatsapp.split('text=')[1]), /^Ahlan /);
});

test('delivery times: median hours to ship and days to deliver, by governorate and courier', async () => {
  const d = (await owner.get(`/reports/fulfillment?from=${addDays(today, -60)}&to=${today}`)).body;
  assert.equal(d.has_data, true);
  assert.ok(d.summary.ship_hours > 0 && d.summary.ship_hours < 48);
  assert.ok(d.summary.delivery_days >= 1 && d.summary.delivery_days <= 5);
  const cairo = d.by_governorate.find((g) => g.key === 'Cairo'), alex = d.by_governorate.find((g) => g.key === 'Alexandria');
  assert.ok(cairo.delivery_days < alex.delivery_days, 'Cairo is faster than Alexandria in the sample');
  assert.equal(d.by_courier[0].key, 'Accurate');
});

test('channels: Shopify visit data grouped by channel and campaign', async () => {
  const d = (await owner.get(`/reports/channels?from=${addDays(today, -60)}&to=${today}`)).body;
  const expected = (await db.one(`select count(*)::int n from orders where local_date between $1 and $2 and not test and not excluded and cancelled_at is null and journey is not null`, [addDays(today, -60), today])).n;
  assert.equal(d.with_data, expected);
  assert.ok(d.with_data < d.orders, 'orders without Shopify visit data are counted but not attributed');
  const names = d.channels.map((c) => c.key);
  for (const n of ['Instagram', 'Facebook', 'TikTok', 'Direct', 'Google']) assert.ok(names.includes(n), n);
  assert.equal(d.channels.reduce((s, c) => s + c.orders, 0), d.with_data);
  assert.ok(d.campaigns.some((c) => c.key === 'drop01'));
});

test('costs from Shopify: listed, and importing writes cost history rows (refused into a closed month)', async () => {
  const d = (await owner.get('/products/shopify-costs')).body;
  assert.ok(d.products.length >= 9);
  assert.equal((await staff.get('/products/shopify-costs')).status, 403, 'staff do not see costs');
  await owner.post('/locks', { month: addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7) });
  const refused = await owner.post('/products/import-shopify-costs', { effective_from: '2026-01-01' });
  assert.equal(refused.status, 409);
  const ok = await owner.post('/products/import-shopify-costs', { effective_from: today, product_ids: ['sample:black-essential'] });
  assert.equal(ok.body.imported, 1);
  const row = await db.one("select unit_cost, note from product_costs where product_id = 'sample:black-essential' and effective_from = $1", [today]);
  assert.deepEqual([row.unit_cost, row.note], [14000, 'From Shopify cost per item']);
});

test('connection check: works without a token from local data; with a token it reads scopes, shop and locations', async () => {
  let d = (await owner.get('/integrations/shopify/inspect')).body;
  assert.equal(d.connected, false);
  assert.ok(d.notes.some((n) => /60 days/.test(n)));
  assert.equal((await staff.get('/integrations/shopify/inspect')).status, 403);
  await setSecret('shopify', { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' });
  shopReply = (b) => (b.query.includes('currentAppInstallation')
    ? { data: { shop: { name: 'IVY', currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', myshopifyDomain: 'ivy-test.myshopify.com', plan: { publicDisplayName: 'Basic', partnerDevelopment: false, shopifyPlus: false } }, currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }, { handle: 'read_products' }] } } }
    : { data: { locations: { nodes: [{ id: 'gid://shopify/Location/1', name: 'Cairo warehouse', isActive: true, fulfillsOnlineOrders: true }] } } });
  d = (await owner.get('/integrations/shopify/inspect?refresh=1')).body;
  assert.equal(d.live.shop.currencyCode, 'EGP');
  assert.deepEqual(d.live.scopes, ['read_orders', 'read_products']);
  assert.equal(d.live.locations[0].name, 'Cairo warehouse');
  assert.equal(d.features.find((f) => f.feature === 'mark_paid').ok, false);
});

test('mark COD orders paid after a courier statement: preview, scope check, done once, never repeated', async () => {
  // Make two sample orders look like real pending COD Shopify orders and put them on a courier statement.
  const pend = await db.rows("select id, name from orders where source = 'sample' and cancelled_at is null and fulfillment_status = 'fulfilled' order by created_at desc limit 2");
  for (const o of pend) await db.query("update orders set source = 'shopify', financial_status = 'pending' where id = $1", [o.id]);
  const courier = (await owner.get('/accounts')).body.accounts.find((a) => a.kind === 'courier');
  const csv = `Order,Status,Collected\n${pend.map((o) => `${o.name.replace('#', '')},Delivered,100`).join('\n')}\n`;
  const imp = await owner.post('/courier/import', { csv, mapping: { order: 'Order', status: 'Status', cod_collected: 'Collected' }, courier: 'Accurate', statement_date: today, courier_account_id: courier.id });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  const dry = (await owner.post('/shopify/actions/mark-paid', { statement_id: imp.body.statement_id })).body;
  assert.equal(dry.dry_run, true); assert.equal(dry.orders.length, 2);
  assert.equal(shopCalls.filter((c) => c.query.includes('orderMarkAsPaid')).length, 0, 'a preview sends nothing');
  const noScope = await owner.post('/shopify/actions/mark-paid', { statement_id: imp.body.statement_id, dry_run: false });
  assert.equal(noScope.status, 400); assert.match(noScope.body.error, /write_orders/);
  await setSetting('shopify_probe', { scopes: ['read_orders', 'write_orders'], shop: {}, checked_at: new Date().toISOString() });
  shopReply = (b) => ({ data: { orderMarkAsPaid: { order: { id: b.variables.input.id, displayFinancialStatus: 'PAID' }, userErrors: [] } } });
  const run = (await owner.post('/shopify/actions/mark-paid', { statement_id: imp.body.statement_id, dry_run: false })).body;
  assert.deepEqual(run.results.map((x) => x.status), ['done', 'done']);
  const sent = shopCalls.filter((c) => c.query.includes('orderMarkAsPaid')).map((c) => c.variables.input.id).sort();
  assert.deepEqual(sent, pend.map((o) => o.id).sort(), 'exactly those orders were sent');
  assert.equal((await db.one('select count(*)::int n from orders where id = any($1) and financial_status = $2', [pend.map((o) => o.id), 'paid'])).n, 2);
  const again = (await owner.post('/shopify/actions/mark-paid', { statement_id: imp.body.statement_id, dry_run: false })).body;
  assert.equal(again.results.length, 0, 'nothing left to do');
  assert.equal(shopCalls.filter((c) => c.query.includes('orderMarkAsPaid')).length, 2, 'never sent twice');
  assert.equal((await owner.get('/shopify/actions')).body.actions.filter((a) => a.action === 'mark_paid' && a.status === 'done').length, 2);
});

test('influencer discount code: preview shape, Shopify error shown, then created once', async () => {
  const inf = (await owner.post('/influencers', { name: 'Omar', handle: '@omar', discount_code: 'omar15' })).body;
  const dry = (await owner.post('/shopify/actions/discount', { influencer_id: inf.id, percent: 15 })).body;
  assert.equal(dry.input.code, 'OMAR15'); assert.equal(dry.input.customerGets.value.percentage, 0.15);
  assert.equal((await owner.post('/shopify/actions/discount', { influencer_id: inf.id, percent: 15, dry_run: false })).status, 400, 'needs write_discounts');
  await setSetting('shopify_probe', { scopes: ['read_orders', 'write_orders', 'write_discounts'], shop: {}, checked_at: new Date().toISOString() });
  shopReply = () => ({ data: { discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ field: ['code'], message: 'Code must be unique' }] } } });
  const failed = (await owner.post('/shopify/actions/discount', { influencer_id: inf.id, percent: 15, dry_run: false })).body;
  assert.equal(failed.status, 'failed'); assert.match(failed.reason, /unique/);
  shopReply = () => ({ data: { discountCodeBasicCreate: { codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/1' }, userErrors: [] } } });
  const ok = (await owner.post('/shopify/actions/discount', { influencer_id: inf.id, percent: 15, dry_run: false })).body;
  assert.equal(ok.status, 'done', 'a failed attempt can be retried');
  const twice = (await owner.post('/shopify/actions/discount', { influencer_id: inf.id, percent: 15, dry_run: false })).body;
  assert.equal(twice.status, 'skipped');
  assert.equal((await db.one('select discount_code from influencers where id = $1', [inf.id])).discount_code, 'OMAR15');
  assert.equal((await staff.post('/shopify/actions/discount', { influencer_id: inf.id, percent: 15 })).status, 403);
});

test('disconnecting or replacing Shopify clears the saved permission check', async () => {
  assert.ok((await db.one("select 1 as x from settings where key = 'shopify_probe'")));
  assert.equal((await owner.put('/integrations/shopify', { disconnect: true })).status, 200);
  assert.equal(await db.one("select 1 as x from settings where key = 'shopify_probe'"), undefined);
  const d = (await owner.get('/integrations/shopify/inspect')).body;
  assert.equal(d.connected, false); assert.equal(d.live, null);
});

test('clearing sample data removes sample abandoned checkouts and pack contents', async () => {
  await db.query("update orders set source = 'sample' where id like 'sample:%'");
  assert.equal((await owner.post('/sample', { action: 'clear' })).status, 200);
  assert.equal((await db.one("select count(*)::int n from abandoned_checkouts where source = 'sample'")).n, 0);
  assert.equal((await db.one("select count(*)::int n from pack_components")).n, 0);
});

test('shipping paid after discounts: null when Shopify sends no amount; 0 only for real free shipping', () => {
  const base = { id: 'gid://shopify/Order/9', name: '#9', createdAt: '2026-12-01T10:00:00Z', totalShippingPriceSet: { shopMoney: { amount: '75.0' } }, totalPriceSet: { shopMoney: { amount: '100.0' } } };
  assert.equal(mapOrder({ ...base }).order.shipping_paid, null, 'field absent');
  assert.equal(mapOrder({ ...base, currentShippingPriceSet: {} }).order.shipping_paid, null, 'no shop money');
  assert.equal(mapOrder({ ...base, currentShippingPriceSet: { shopMoney: {} } }).order.shipping_paid, null, 'no amount');
  assert.equal(mapOrder({ ...base, currentShippingPriceSet: { shopMoney: { amount: '' } } }).order.shipping_paid, null, 'empty amount');
  assert.equal(mapOrder({ ...base, currentShippingPriceSet: { shopMoney: { amount: '0.0' } } }).order.shipping_paid, 0, 'real free shipping');
  assert.equal(mapOrder({ ...base, currentShippingPriceSet: { shopMoney: { amount: '60.0' } } }).order.shipping_paid, 6000);
});
