// Option 3: the dashboard takes pack pieces off the real products' stock in Shopify and puts them back.
// Runs against a fake Shopify that checks the exact request and remembers idempotency keys.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-admin-packstock-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
process.env.PACK_HELPER_FROM = 'off'; // these tests cover the dashboard's own pack stock option, without the Cloudflare helper

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { setSecret, setSetting } = await import('../server/settings.js');
const { syncShopify } = await import('../server/integrations/shopify.js');
const { planPackStock } = await import('../server/packstock.js');

// ---- fake Shopify ----
const realFetch = globalThis.fetch;
const calls = [];            // every mutation body received
const appliedKeys = new Map(); // idempotency key -> input JSON (what Shopify "applied")
let failNext = null;         // 'network' | 'user' | null
let failRefunds = false;
const empty = (k) => ({ data: { [k]: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes('.myshopify.com')) return realFetch(url, opts);
  const body = JSON.parse(opts.body);
  const reply = (j) => new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (body.query.includes('inventoryAdjustQuantities')) {
    calls.push(body);
    if (!/@idempotent\(key: \$key\)/.test(body.query)) return reply({ errors: [{ message: 'idempotency key required' }] });
    for (const ch of body.variables.input.changes) if (!('changeFromQuantity' in ch)) return reply({ errors: [{ message: 'changeFromQuantity must be passed' }] });
    const key = body.variables.key;
    if (failNext === 'user') { failNext = null; return reply({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: ['input'], message: 'The item is not stocked at the location' }] } } }); }
    const seen = appliedKeys.get(key);
    if (seen && seen !== JSON.stringify(body.variables.input)) return reply({ errors: [{ message: 'key reused with a different body' }] });
    appliedKeys.set(key, JSON.stringify(body.variables.input));
    if (failNext === 'network') { failNext = null; throw new TypeError('fetch failed'); } // Shopify applied it, but the answer never arrived
    return reply({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: `gid://shopify/InventoryAdjustmentGroup/${appliedKeys.size}`, reason: 'correction', changes: [] }, userErrors: [] } } });
  }
  if (failRefunds && body.query.includes('refunds(')) return reply({ errors: [{ message: "Field 'refunds' doesn't accept argument 'first'" }] });
  if (body.query.includes('products(')) return reply(empty('products'));
  if (body.query.includes('productVariants(')) return reply(empty('productVariants'));
  if (body.query.includes('abandonedCheckouts(')) return reply(empty('abandonedCheckouts'));
  if (body.query.includes('orders(')) return reply(empty('orders'));
  return reply({ data: {} });
};
/** What Shopify's stock moved by, per inventory item, counting each idempotency key once. */
const shopifyNet = () => {
  const net = {};
  for (const input of appliedKeys.values()) for (const ch of JSON.parse(input).changes) net[ch.inventoryItemId] = (net[ch.inventoryItemId] || 0) + ch.delta;
  return net;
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
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b) };
}
const owner = client();
const LOC = 'gid://shopify/Location/1';
const item = (variant) => `gid://shopify/InventoryItem/${variant}`;
let seq = 0;
async function order({ lines, created = "now() + interval '2 seconds'", cancelled = false }) {
  const id = `gid://shopify/Order/${++seq}`;
  await db.query(`insert into orders(id, name, created_at, local_date, subtotal, total, source, cancelled_at) values ($1, $2, ${created}, current_date, 1, 1, 'shopify', $3)`, [id, `#90${seq}`, cancelled ? new Date().toISOString() : null]);
  for (const [i, l] of lines.entries()) {
    await db.query(`insert into order_items(id, order_id, product_id, variant_id, title, variant_title, quantity, price, refunded_quantity, restocked_quantity, properties) values ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10)`,
      [`${id}/L${i}`, id, l.product, l.variant, l.title || 'x', l.variant_title || null, l.qty || 1, l.refunded || 0, 'restocked' in l ? l.restocked : 0, l.props ? JSON.stringify(l.props) : null]);
  }
  return id;
}
const byo = (...pieces) => ({ product: 'sample:pack-3', variant: 'sample:pack-3:default', title: 'Build Your Own Pack (3 Pack)', props: Object.fromEntries(pieces.map((p, i) => [`Item ${i + 1}`, p])) });

test('planner (pure): target minus what was already sent; cancellations and restocked refunds come back', () => {
  const pieces = [
    { item_id: 'l1', order_id: 'o1', variant_id: 'v1', sold: 1, source: 'byo', title: 'A', size: 'M' },
    { item_id: 'l1', order_id: 'o1', variant_id: 'v1', sold: 1, source: 'byo', title: 'A', size: 'M' },
    { item_id: 'l2', order_id: 'o1', variant_id: 'v2', sold: 1, source: 'fixed', title: 'B', size: 'M' },
    { item_id: 'l3', order_id: 'o1', variant_id: 'v3', sold: 1, source: 'item' },
  ];
  const base = { pieces, orders: new Map([['o1', { id: 'o1', name: '#1', created_at: '2026-11-09T00:00:00Z' }]]), items: new Map([['l1', { quantity: 1 }], ['l2', { quantity: 1 }]]),
    variants: new Map([['v1', { inventory_item_id: 'I1', tracked: true }], ['v2', { inventory_item_id: 'I2', tracked: true }]]), from: '2026-11-08T00:00:00Z', includeFixed: false };
  let p = planPackStock({ ...base, applied: new Map() });
  assert.deepEqual(p.changes.map((c) => [c.variant_id, c.delta]), [['v1', -2]], 'two of the same piece add up; fixed off; singles never');
  p = planPackStock({ ...base, applied: new Map([['l1|v1', -2]]) });
  assert.equal(p.changes.length, 0, 'nothing new to send');
  p = planPackStock({ ...base, applied: new Map([['l1|v1', -2]]), orders: new Map([['o1', { id: 'o1', name: '#1', created_at: '2026-11-09T00:00:00Z', cancelled_at: 'x' }]]) });
  assert.deepEqual(p.changes.map((c) => c.delta), [2], 'cancelled → put back');
  p = planPackStock({ ...base, from: '2026-11-10T00:00:00Z', applied: new Map() });
  assert.equal(p.changes.length, 0, 'orders before the start are ignored');
});

test('setup: sample catalog, Shopify connected with a location', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  await owner.post('/sample', { action: 'load' });
  await db.query("update variants set inventory_item_id = 'gid://shopify/InventoryItem/' || id, tracked = true where product_id like 'sample:%'");
  await db.query("update variants set tracked = false where id = 'sample:orange-tropical:S'");
  await db.query("update variants set inventory_item_id = null where id = 'sample:orange-tropical:M'");
  await setSecret('shopify', { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' });
  await setSetting('shopify_probe', { scopes: ['read_orders', 'read_products', 'read_inventory'], shop: {}, locations: [{ id: LOC, name: 'Cairo', isActive: true, fulfillsOnlineOrders: true }] });
});

test('off by default: a sync sends nothing; apply is refused until it is switched on, with a location and permission', async () => {
  await order({ lines: [byo('Black Essential Basics (Black / M)', 'Black Essential Basics (Black / M)', 'White Essential Basics (White / L)')], created: "now() - interval '1 day'" });
  await syncShopify({ creds: { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' } });
  assert.equal(calls.length, 0);
  assert.equal((await owner.post('/pack-stock/apply', {})).status, 400);
  const st = (await owner.get('/pack-stock')).body;
  assert.equal(st.settings.mode, 'off'); assert.equal(st.suggested_location, LOC); assert.equal(st.scopes_ok, false);
  assert.equal((await owner.put('/pack-stock/settings', { mode: 'auto' })).status, 400, 'automatic needs one manual run first');
  assert.equal((await owner.put('/pack-stock/settings', { location_id: 'gid://shopify/Location/999' })).status, 400);
  assert.equal((await owner.put('/pack-stock/settings', { mode: 'manual', location_id: LOC })).status, 200);
  assert.ok((await owner.get('/pack-stock')).body.settings.from, 'the start is set the moment it is switched on');
  const r = await owner.post('/pack-stock/apply', {});
  assert.equal(r.status, 400); assert.match(r.body.error, /write_inventory/);
  await setSetting('shopify_probe', { scopes: ['read_orders', 'read_products', 'write_inventory'], shop: {}, locations: [{ id: LOC, name: 'Cairo', isActive: true, fulfillsOnlineOrders: true }] });
});

let A;
test('deduct: exact request (idempotent key, available/correction, explicit changeFromQuantity null); older orders ignored; running again sends nothing', async () => {
  A = await order({ lines: [
    byo('Black Essential Basics (Black / M)', 'Black Essential Basics (Black / M)', 'White Essential Basics (White / L)'),
    { product: 'sample:pack-2-essential', variant: 'sample:pack-2-essential:M', variant_title: 'M', title: 'Essential Basics - Pack of 2' },
    { product: 'sample:black-essential', variant: 'sample:black-essential:S', variant_title: 'Black / S' },
  ] });
  const st = (await owner.get('/pack-stock')).body;
  assert.deepEqual(st.preview.map((c) => [c.variant_id, c.delta]).sort(), [['sample:black-essential:M', -2], ['sample:white-essential:L', -1]], 'fixed packs are off by default, singles are Shopify\'s job, the order from yesterday is before the start');
  const r = (await owner.post('/pack-stock/apply', {})).body;
  assert.equal(r.sent, 1);
  assert.equal(calls.length, 1);
  const v = calls[0].variables;
  assert.match(calls[0].query, /inventoryAdjustQuantities\(input: \$input\) @idempotent\(key: \$key\)/);
  assert.match(v.key, /^[0-9a-f-]{36}$/);
  assert.equal(v.input.name, 'available'); assert.equal(v.input.reason, 'correction');
  assert.deepEqual(v.input.changes.map((c) => ({ ...c })).sort((a, b) => a.delta - b.delta), [
    { delta: -2, inventoryItemId: item('sample:black-essential:M'), locationId: LOC, changeFromQuantity: null },
    { delta: -1, inventoryItemId: item('sample:white-essential:L'), locationId: LOC, changeFromQuantity: null },
  ]);
  assert.equal((await owner.post('/pack-stock/apply', {})).body.sent, 0);
  assert.equal(calls.length, 1, 'never sent twice');
});

test('fixed packs: switched on, their pieces (same size as the pack) come off too', async () => {
  await owner.put('/pack-stock/settings', { include_fixed: true });
  await owner.post('/pack-stock/apply', {});
  const net = shopifyNet();
  assert.equal(net[item('sample:black-essential:M')], -3); assert.equal(net[item('sample:white-essential:M')], -1);
});

test('cancelling the order puts every piece back', async () => {
  await db.query('update orders set cancelled_at = now() where id = $1', [A]);
  await owner.post('/pack-stock/apply', {});
  const net = shopifyNet();
  for (const k of ['sample:black-essential:M', 'sample:white-essential:L', 'sample:white-essential:M']) assert.equal(net[item(k)], 0, k);
});

test('changing a fixed pack\'s contents after a deduction puts the old piece back and takes the new one', async () => {
  const B = await order({ lines: [{ product: 'sample:pack-2-essential', variant: 'sample:pack-2-essential:S', variant_title: 'S', title: 'Essential Basics - Pack of 2' }] });
  await owner.post('/pack-stock/apply', {});
  let net = shopifyNet();
  assert.equal(net[item('sample:white-essential:S')], -1); assert.equal(net[item('sample:black-essential:S')], -1);
  await owner.put(`/packs/${encodeURIComponent('sample:pack-2-essential')}/components`, { components: [{ component_product_id: 'sample:black-essential', quantity: 1 }, { component_product_id: 'sample:candy-pink', quantity: 1 }] });
  const st = (await owner.get('/pack-stock')).body;
  assert.ok(st.preview.some((c) => c.reverse && c.variant_id === 'sample:white-essential:S' && c.delta === 1), 'the reversal is shown in the preview');
  await owner.post('/pack-stock/apply', {});
  net = shopifyNet();
  assert.equal(net[item('sample:white-essential:S')], 0, 'old piece back'); assert.equal(net[item('sample:candy-pink:S')], -1, 'new piece off'); assert.equal(net[item('sample:black-essential:S')], -1, 'unchanged piece untouched');
  // switching fixed packs off puts their pieces back
  await owner.put('/pack-stock/settings', { include_fixed: false });
  await owner.post('/pack-stock/apply', {});
  net = shopifyNet();
  assert.equal(net[item('sample:black-essential:S')], 0); assert.equal(net[item('sample:candy-pink:S')], 0);
  await owner.put(`/packs/${encodeURIComponent('sample:pack-2-essential')}/components`, { components: [{ component_product_id: 'sample:black-essential', quantity: 1 }, { component_product_id: 'sample:white-essential', quantity: 1 }] });
  void B;
});

test('refunds: restocked comes back, not restocked stays out, unknown is listed for a person to check', async () => {
  const before = shopifyNet();
  const restocked = await order({ lines: [{ ...byo('Pink Cotton Candy (Pink / S)', 'Pink Cotton Candy (Pink / S)', 'Blue Cotton Candy (Baby Blue / S)'), refunded: 1, restocked: 1 }] });
  const kept = await order({ lines: [{ ...byo('Pink Cotton Candy (Pink / M)', 'Pink Cotton Candy (Pink / M)', 'Pink Cotton Candy (Pink / M)'), refunded: 1, restocked: 0 }] });
  const unknown = await order({ lines: [{ ...byo('Blue Cotton Candy (Baby Blue / L)', 'Blue Cotton Candy (Baby Blue / L)', 'Blue Cotton Candy (Baby Blue / L)'), refunded: 1, restocked: null }] });
  const st = (await owner.get('/pack-stock')).body;
  const unknownName = (await db.one('select name from orders where id = $1', [unknown])).name;
  assert.ok(st.problems.some((p) => p.type === 'refund_check' && p.order === unknownName));
  await owner.post('/pack-stock/apply', {});
  const net = shopifyNet();
  assert.equal((net[item('sample:candy-pink:S')] || 0) - (before[item('sample:candy-pink:S')] || 0), 0, 'refunded and restocked: nothing left out');
  assert.equal(net[item('sample:candy-pink:M')], -3, 'refunded without restock: the pack is still out');
  assert.equal(net[item('sample:candy-blue:L')] || 0, 0, 'unknown restock: held, nothing sent either way, and flagged');
  void restocked; void kept;
});

test('a restored refund whose restock becomes unknown (refunds not read) is held: nothing is taken off again', async () => {
  const n = calls.length;
  const before = shopifyNet()[item('sample:candy-pink:S')] || 0;
  await db.query("update order_items set restocked_quantity = null where refunded_quantity > 0 and restocked_quantity = 1");
  const st = (await owner.get('/pack-stock')).body;
  assert.equal(st.preview.filter((c) => c.variant_id === 'sample:candy-pink:S').length, 0);
  await owner.post('/pack-stock/apply', {});
  assert.equal(calls.length, n, 'nothing sent');
  assert.equal(shopifyNet()[item('sample:candy-pink:S')] || 0, before);
  await db.query("update order_items set restocked_quantity = 1 where refunded_quantity > 0 and restocked_quantity is null and properties::text like '%Pink / S%'");
});

test('problems are reported, never sent: unmatched pieces, sizes without a Shopify item, untracked sizes', async () => {
  const n = calls.length;
  await order({ lines: [byo('Mystery Boxer (Black / M)', 'Orange Tropical Society (Orange / S)', 'Orange Tropical Society (Orange / M)')] });
  const st = (await owner.get('/pack-stock')).body;
  assert.deepEqual(st.problems.filter((p) => ['unmatched', 'untracked', 'no_item'].includes(p.type)).map((p) => p.type).sort(), ['no_item', 'unmatched', 'untracked']);
  assert.equal(st.preview.length, 0);
  await owner.post('/pack-stock/apply', {});
  assert.equal(calls.length, n, 'nothing sent for them');
});

test('dropped connection after Shopify applied it: kept pending, retried with the same key and body, applied once', async () => {
  await order({ lines: [byo('Black Essential Basics (Black / L)', 'Black Essential Basics (Black / L)', 'Black Essential Basics (Black / L)')] });
  const before = shopifyNet()[item('sample:black-essential:L')] || 0;
  failNext = 'network';
  const r1 = (await owner.post('/pack-stock/apply', {})).body;
  assert.equal(r1.orders[0].status, 'pending');
  assert.equal((await db.one("select count(*)::int n from pack_stock_batches where status = 'pending'")).n, 1);
  const st = (await owner.get('/pack-stock')).body;
  assert.equal(st.preview.filter((c) => c.variant_id === 'sample:black-essential:L').length, 0, 'an order with a change in flight is not planned again');
  const r2 = (await owner.post('/pack-stock/apply', {})).body;
  assert.equal(r2.retried, 1); assert.equal(r2.sent, 1);
  const lastTwo = calls.slice(-2);
  assert.equal(lastTwo[0].variables.key, lastTwo[1].variables.key, 'same key');
  assert.equal(JSON.stringify(lastTwo[0].variables.input), JSON.stringify(lastTwo[1].variables.input), 'same body');
  assert.equal(shopifyNet()[item('sample:black-essential:L')] - before, -3, 'applied exactly once');
});

test('Shopify refuses (user error): marked failed, planned again next time with a new key', async () => {
  await order({ lines: [byo('White Essential Basics (White / S)', 'White Essential Basics (White / S)', 'White Essential Basics (White / S)')] });
  failNext = 'user';
  const r1 = (await owner.post('/pack-stock/apply', {})).body;
  assert.equal(r1.orders[0].status, 'failed'); assert.match(r1.orders[0].reason, /not stocked/);
  const k1 = calls.at(-1).variables.key;
  const r2 = (await owner.post('/pack-stock/apply', {})).body;
  assert.equal(r2.sent, 1);
  assert.notEqual(calls.at(-1).variables.key, k1);
  assert.equal(shopifyNet()[item('sample:white-essential:S')], -3);
});

test('an interrupted change older than a day is not retried: a person checks Shopify and marks it', async () => {
  const o = await order({ lines: [byo('Pink Cotton Candy (Pink / L)', 'Pink Cotton Candy (Pink / L)', 'Pink Cotton Candy (Pink / L)')] });
  failNext = 'network';
  await owner.post('/pack-stock/apply', {});
  await db.query("update pack_stock_batches set created_at = now() - interval '2 days' where status = 'pending'");
  const n = calls.length;
  const r = (await owner.post('/pack-stock/apply', {})).body;
  assert.equal(r.to_check, 1); assert.equal(calls.length, n, 'not resent');
  const st = (await owner.get('/pack-stock')).body;
  const chk = st.to_check.find((b) => b.order_id === o);
  assert.equal(chk.status, 'check');
  assert.equal((await owner.post(`/pack-stock/batches/${chk.key}/resolve`, { applied: true })).status, 200);
  assert.equal((await owner.get('/pack-stock')).body.preview.filter((c) => c.order_id === o).length, 0, 'counted as applied, nothing more to send');
});

test('automatic mode after one manual run: a sync applies new pack orders by itself', async () => {
  assert.equal((await owner.put('/pack-stock/settings', { mode: 'auto' })).status, 200);
  await order({ lines: [byo('Blue Cotton Candy (Baby Blue / M)', 'Blue Cotton Candy (Baby Blue / M)', 'Blue Cotton Candy (Baby Blue / M)')] });
  const stats = await syncShopify({ creds: { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' } });
  assert.equal(stats.pack_stock.sent, 1);
  assert.equal(shopifyNet()[item('sample:candy-blue:M')], -3);
});

test('automatic mode skips a sync when Shopify\'s refund data could not be read', async () => {
  await order({ lines: [byo('Black Essential Basics (Black / S)', 'Black Essential Basics (Black / S)', 'Black Essential Basics (Black / S)')] });
  const n = calls.length;
  failRefunds = true;
  const stats = await syncShopify({ creds: { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' } });
  failRefunds = false;
  assert.ok(stats.extras.refunds.skipped);
  assert.match(stats.pack_stock.skipped, /refunds/);
  assert.equal(calls.length, n, 'nothing sent');
  const ok = await syncShopify({ creds: { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' } });
  assert.equal(ok.pack_stock.sent, 1, 'the next good sync applies it');
});

test('moving the start earlier needs an explicit confirmation; the stock gap only lists orders before the start', async () => {
  const st = (await owner.get('/pack-stock')).body;
  assert.equal((await owner.put('/pack-stock/settings', { from: '2026-01-01T00:00:00Z' })).status, 400);
  const later = new Date(Date.parse(st.settings.from) + 1000).toISOString();
  assert.equal((await owner.put('/pack-stock/settings', { from: later })).status, 200, 'later is fine');
  const gapOn = (await owner.get('/packs')).body;
  assert.ok(gapOn.stock_handled_from);
  await owner.put('/pack-stock/settings', { mode: 'off' });
  const gapOff = (await owner.get('/packs')).body;
  const g = (d) => d.stock_gap.find((x) => x.variant_id === 'sample:candy-blue:M')?.units ?? 0;
  assert.equal(g(gapOff) - g(gapOn), 3, 'the 3 pieces from the order after the start are left out of the gap while it is on');
  await owner.put('/pack-stock/settings', { mode: 'manual' });
  const hist = (await owner.get('/pack-stock')).body.batches;
  assert.ok(hist.length >= 6 && hist.every((b) => Array.isArray(b.moves)));
});

test('an order changed before the start was moved later still gets its pieces back when cancelled', async () => {
  const st = (await owner.get('/pack-stock')).body;
  const done = st.batches.find((b) => b.status === 'done' && (b.moves || []).some((m) => m.delta < 0) && b.order_name);
  const o = await db.one('select id from orders where name = $1', [done.order_name]);
  const vars = (await db.rows('select variant_id, inventory_item_id, sum(delta)::int d from pack_stock_moves m join pack_stock_batches b on b.key = m.batch_key where b.status = $1 and m.order_id = $2 group by 1, 2', ['done', o.id])).filter((x) => x.d !== 0);
  assert.ok(vars.length > 0);
  const later = new Date(Date.now() + 3600_000).toISOString();
  assert.equal((await owner.put('/pack-stock/settings', { from: later })).status, 200);
  await db.query('update orders set cancelled_at = now() where id = $1', [o.id]);
  const before = shopifyNet();
  await owner.post('/pack-stock/apply', {});
  const after = shopifyNet();
  for (const v of vars) assert.equal(after[v.inventory_item_id] - (before[v.inventory_item_id] || 0), -v.d, v.variant_id);
});

test('saving an order again keeps the restock information unless the refund itself changed', async () => {
  const { saveOrder } = await import('../server/integrations/shopify.js');
  const it = await db.one("select i.*, o.name, o.created_at, o.local_date from order_items i join orders o on o.id = i.order_id where i.refunded_quantity > 0 and i.restocked_quantity = 1 limit 1");
  const o = await db.one('select * from orders where id = $1', [it.order_id]);
  const items = (await db.rows('select * from order_items where order_id = $1', [o.id])).map((x) => ({ ...x }));
  await saveOrder({ order: o, items, customer: null }, 'shopify');
  assert.equal((await db.one('select restocked_quantity from order_items where id = $1', [it.id])).restocked_quantity, 1, 'kept');
  await saveOrder({ order: o, items: items.map((x) => (x.id === it.id ? { ...x, refunded_quantity: x.refunded_quantity + 1 } : x)), customer: null }, 'shopify');
  assert.equal((await db.one('select restocked_quantity from order_items where id = $1', [it.id])).restocked_quantity, null, 'refund changed → unknown until read again');
});
