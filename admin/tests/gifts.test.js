// Order purposes: what each order was for (sale, creator gift, UGC, giveaway, other gift, friends & family).
// Classification from Shopify tags and the automatic rule, manual changes, closed months, and the API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-gifts-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { classifyOrder, classifyOrders, sqlSale } = await import('../server/purpose.js');
const { cairoDate, profitAndLoss, countsAsSale, countsInRevenue, isGiftOrder } = await import('../server/money.js');
const { GIFT_PURPOSES } = await import('../server/purpose.js');
const { loadSample } = await import('../server/sample.js');

let server, base;
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  // Raw text (CSV exports): status, content type and the body as text.
  const csv = async (u) => { const res = await fetch(base + u, { headers: { 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) } }); return { status: res.status, type: res.headers.get('content-type'), text: (await res.text()).replace(/^\uFEFF/, '') }; };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), csv, login: (b) => call('POST', '/auth/login', b) };
}
const owner = client();

// An order dated today (Cairo) unless a date is given. Subtotal and discounts in piastres.
async function insertOrder(id, { tags = [], subtotal = 21000, discounts = 0, date = cairoDate(), source = 'shopify' } = {}) {
  await db.query(`insert into orders(id, name, created_at, local_date, subtotal, discounts, total, tags, source)
    values ($1, $1, now(), $2, $3, $4, $5, $6, $7)`, [id, date, subtotal, discounts, subtotal - discounts, tags, source]);
}
const purposeOf = async (id) => db.one('select purpose, purpose_source from orders where id = $1', [id]);

test('classifyOrder: tags first, then the automatic full-discount rule, otherwise a sale', () => {
  assert.deepEqual(classifyOrder({ tags: ['Gift-UGC'], subtotal: 50000, discounts: 0 }), { purpose: 'ugc', source: 'tag' });
  assert.deepEqual(classifyOrder({ tags: ['gift-influencer'], subtotal: 50000, discounts: 50000 }), { purpose: 'influencer', source: 'tag' });
  assert.deepEqual(classifyOrder({ tags: ['gift-giveaway'], subtotal: 1, discounts: 0 }), { purpose: 'giveaway', source: 'tag' });
  assert.deepEqual(classifyOrder({ tags: ['friends-family'], subtotal: 1, discounts: 0 }), { purpose: 'friends_family', source: 'tag' });
  assert.deepEqual(classifyOrder({ tags: ['gift-other'], subtotal: 1, discounts: 0 }), { purpose: 'other_gift', source: 'tag' });
  assert.deepEqual(classifyOrder({ tags: [], subtotal: 50000, discounts: 50000 }), { purpose: 'other_gift', source: 'auto' });
  assert.deepEqual(classifyOrder({ tags: [], subtotal: 50000, discounts: 30000 }), { purpose: 'sale', source: 'default' });
  assert.deepEqual(classifyOrder({ tags: [], subtotal: 0, discounts: 0 }), { purpose: 'sale', source: 'default' });
  assert.deepEqual(classifyOrder({ tags: ['constructor'], subtotal: 50000, discounts: 30000 }), { purpose: 'sale', source: 'default' });
});

test('classifyOrder: gift discount codes set the purpose (after tags, before the automatic rule)', () => {
  const c = (codes, extra = {}) => classifyOrder({ tags: [], discount_codes: codes, subtotal: 50000, discounts: 50000, ...extra });
  assert.deepEqual(c(['GIFT-UGC']), { purpose: 'ugc', source: 'code' });
  assert.deepEqual(c(['gift-ugc-7q2x']), { purpose: 'ugc', source: 'code' });
  assert.deepEqual(c(['GIFT-INF-K9M4']), { purpose: 'influencer', source: 'code' });
  assert.deepEqual(c(['GIFT-GIVE-3TZ8']), { purpose: 'giveaway', source: 'code' });
  assert.deepEqual(c(['GIFT-PRESS']), { purpose: 'other_gift', source: 'code' });
  assert.deepEqual(c(['FF-200'], { discounts: 30000 }), { purpose: 'friends_family', source: 'code' });
  assert.deepEqual(c(['FRIENDS40'], { discounts: 20000 }), { purpose: 'friends_family', source: 'code' });
  // the free-shipping code next to a gift code is ignored, and on its own it never makes a gift
  assert.deepEqual(c(['FREE-SHIPPING', 'GIFT-UGC']), { purpose: 'ugc', source: 'code' });
  assert.deepEqual(c(['GIFT-SHIP-5R1W'], { discounts: 0 }), { purpose: 'sale', source: 'default' });
  assert.deepEqual(c(['FREE-SHIPPING'], { discounts: 0 }), { purpose: 'sale', source: 'default' });
  // normal sale codes stay sales; codes that only look alike do not match
  assert.deepEqual(c(['SARA10'], { discounts: 5000 }), { purpose: 'sale', source: 'default' });
  assert.deepEqual(c(['GIFT10'], { discounts: 5000 }), { purpose: 'sale', source: 'default' });
  assert.deepEqual(c(['FFATIMA10'], { discounts: 5000 }), { purpose: 'sale', source: 'default' });
  // a tag still wins over a code
  assert.deepEqual(c(['GIFT-UGC'], { tags: ['gift-giveaway'] }), { purpose: 'giveaway', source: 'tag' });
  // no codes field at all (older rows) behaves as before
  assert.deepEqual(classifyOrder({ tags: [], subtotal: 50000, discounts: 50000 }), { purpose: 'other_gift', source: 'auto' });
});

test('sqlSale is the shared sales filter', () => {
  assert.equal(sqlSale(), "not o.test and not o.excluded and o.cancelled_at is null and o.purpose = 'sale'");
});

test('setup: sign in', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
});

test('classification sets purposes for open months and is idempotent', async () => {
  await insertOrder('o:auto', { subtotal: 21000, discounts: 21000, source: 'manual' });
  await insertOrder('o:tag', { tags: ['gift-ugc'] });
  await insertOrder('o:sale', {});
  assert.deepEqual(await classifyOrders(), { changed: 2 });
  assert.deepEqual(await purposeOf('o:auto'), { purpose: 'other_gift', purpose_source: 'auto' });
  assert.deepEqual(await purposeOf('o:tag'), { purpose: 'ugc', purpose_source: 'tag' });
  assert.deepEqual(await purposeOf('o:sale'), { purpose: 'sale', purpose_source: 'default' });
  assert.deepEqual(await classifyOrders(), { changed: 0 });
});

test('a later price change keeps an automatic suggestion; a tag added later applies', async () => {
  await db.query('update orders set discounts = 0 where id = $1', ['o:auto']);
  await db.query("update orders set tags = '{gift-ugc}' where id = $1", ['o:sale']);
  assert.deepEqual(await classifyOrders(['o:auto']), { changed: 0 });
  assert.deepEqual(await purposeOf('o:auto'), { purpose: 'other_gift', purpose_source: 'auto' });
  assert.deepEqual(await classifyOrders(['o:sale']), { changed: 1 });
  assert.deepEqual(await purposeOf('o:sale'), { purpose: 'ugc', purpose_source: 'tag' });
  await db.query("update orders set tags = '{}', discounts = 0 where id = $1", ['o:sale']);
  await db.query("update orders set purpose = 'sale', purpose_source = 'default' where id = $1", ['o:sale']);
});

test('a sale classified once stays a sale when a later sync sees it fully discounted', async () => {
  await insertOrder('o:partial', { subtotal: 21000, discounts: 10000 });
  assert.deepEqual(await classifyOrders(['o:partial']), { changed: 0 });
  assert.deepEqual(await purposeOf('o:partial'), { purpose: 'sale', purpose_source: 'default' });
  await db.query('update orders set discounts = 21000 where id = $1', ['o:partial']);
  assert.deepEqual(await classifyOrders(['o:partial']), { changed: 0 });
  assert.deepEqual(await purposeOf('o:partial'), { purpose: 'sale', purpose_source: 'default' });
  const { classified_at } = await db.one('select classified_at from orders where id = $1', ['o:partial']);
  assert.notEqual(classified_at, null);
});

test('a manual row passed explicitly writes nothing and keeps its classified_at', async () => {
  await insertOrder('o:man', { subtotal: 21000, discounts: 21000 });
  await db.query("update orders set purpose = 'ugc', purpose_source = 'manual', classified_at = null where id = 'o:man'");
  assert.deepEqual(await classifyOrders(['o:man']), { changed: 0 });
  assert.deepEqual(await purposeOf('o:man'), { purpose: 'ugc', purpose_source: 'manual' });
  assert.equal((await db.one('select classified_at from orders where id = $1', ['o:man'])).classified_at, null);
  await db.query("update orders set classified_at = '2020-01-01T00:00:00Z' where id = 'o:man'");
  assert.deepEqual(await classifyOrders(['o:man']), { changed: 0 });
  assert.match((await db.one('select classified_at from orders where id = $1', ['o:man'])).classified_at, /^2020-01-01/);
});

test('manual purpose: set by the owner, then kept by later passes; creator link is checked', async () => {
  assert.deepEqual(await classifyOrders(), { changed: 0 });
  const r = await owner.patch('/orders/o:auto', { purpose: 'influencer' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.purpose, 'influencer');
  assert.equal(r.body.purpose_source, 'manual');
  assert.deepEqual(await classifyOrders(), { changed: 0 });
  assert.deepEqual(await purposeOf('o:auto'), { purpose: 'influencer', purpose_source: 'manual' });

  const [creator] = (await db.rows("insert into influencers(name) values ('Nour') returning id"));
  assert.equal((await owner.patch('/orders/o:auto', { influencer_id: 999999 })).status, 400);
  const linked = await owner.patch('/orders/o:auto', { influencer_id: creator.id });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.influencer_id, creator.id);
  assert.equal(linked.body.purpose, 'influencer');
});

// No built-in role has orders:write without marketing:write (owner and partner have both), so the partner role is
// stripped of marketing:write for this test only, and restored afterwards.
test('PATCH with influencer_id also needs marketing:write; a role without it is refused with 403', async () => {
  const { ROLES } = await import('../server/auth.js');
  const original = ROLES.partner;
  try {
    const created = await owner.post('/users', { email: 'linktester@test.local', name: 'Link tester', role: 'partner' });
    assert.ok(created.body.temporary_password, JSON.stringify(created.body));
    const tester = client();
    assert.equal((await tester.post('/auth/login', { email: 'linktester@test.local', password: created.body.temporary_password })).status, 200);
    ROLES.partner = original.filter((p) => p !== 'marketing:write');
    const [creator] = await db.rows("insert into influencers(name) values ('Yara') returning id");
    const linkBefore = (await db.one('select influencer_id from orders where id = $1', ['o:auto'])).influencer_id;
    const denied = await tester.patch('/orders/o:auto', { influencer_id: creator.id });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal((await db.one('select influencer_id from orders where id = $1', ['o:auto'])).influencer_id, linkBefore, 'nothing was written');
    assert.equal((await tester.patch('/orders/o:auto', { purpose: 'influencer' })).status, 200, 'without influencer_id the role can still edit the order');
  } finally {
    ROLES.partner = original;
  }
});

test('closed month: automatic passes skip it and manual changes are refused with 409', async () => {
  await db.query("insert into period_locks(month) values ('2026-09')");
  await insertOrder('o:closed', { tags: ['gift-ugc'], date: '2026-09-15' });
  await classifyOrders();
  assert.deepEqual(await purposeOf('o:closed'), { purpose: 'sale', purpose_source: 'default' });
  const r = await owner.patch('/orders/o:closed', { purpose: 'ugc' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.deepEqual(await purposeOf('o:closed'), { purpose: 'sale', purpose_source: 'default' });
});

test('PATCH validates purpose; partial updates leave purpose alone', async () => {
  assert.equal((await owner.patch('/orders/o:sale', { purpose: 'nope' })).status, 400);
  const r = await owner.patch('/orders/o:tag', { excluded: true, exclude_reason: 'test order' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.excluded, true);
  assert.deepEqual(await purposeOf('o:tag'), { purpose: 'ugc', purpose_source: 'tag' });
  await db.query('update orders set excluded = false where id = $1', ['o:tag']);
});

test('GET /orders filters: gifts, to classify, friends & family', async () => {
  await insertOrder('o:fresh', { subtotal: 9000, discounts: 9000 });
  await insertOrder('o:ff', { tags: ['friends-family'], subtotal: 20000, discounts: 10000 });
  await classifyOrders();
  const ids = async (status) => (await owner.get(`/orders?status=${status}`)).body.orders.map((o) => o.id);
  const toClassify = await ids('to_classify');
  assert.deepEqual(toClassify, ['o:fresh']);
  const gifts = await ids('gifts');
  assert.ok(gifts.includes('o:auto') && gifts.includes('o:tag'), JSON.stringify(gifts));
  assert.ok(!gifts.includes('o:ff') && !gifts.includes('o:sale') && !gifts.includes('o:closed'));
  assert.deepEqual(await ids('friends_family'), ['o:ff']);
  const row = (await owner.get('/orders?status=friends_family')).body.orders[0];
  assert.equal(row.purpose, 'friends_family');
  assert.equal(row.purpose_source, 'tag');
  assert.equal(row.influencer_id, null);
});

test('GET /dashboard counts automatic suggestions to classify (not test, excluded or cancelled)', async () => {
  const count = async () => (await owner.get('/dashboard')).body.to_classify;
  const start = await count();
  await insertOrder('o:tc-new', { subtotal: 9000, discounts: 9000 });
  assert.deepEqual(await classifyOrders(['o:tc-new']), { changed: 1 });
  assert.equal(await count(), start + 1, 'a new automatic suggestion is counted');
  await db.query('update orders set test = true where id = $1', ['o:tc-new']);
  assert.equal(await count(), start, 'a test order is not counted');
  await db.query('update orders set test = false where id = $1', ['o:tc-new']);
  await owner.patch('/orders/o:tc-new', { purpose: 'other_gift' });
  assert.equal(await count(), start, 'an owner choice is no longer to classify');
});

test('to classify ignores closed months in the count and the list', async () => {
  // 2026-09 is closed (period lock set earlier in this file). An automatic suggestion there can never be changed.
  const count = async () => (await owner.get('/dashboard')).body.to_classify;
  const before = await count();
  await insertOrder('o:tc-closed', { subtotal: 9000, discounts: 9000, date: '2026-09-20' });
  await db.query("update orders set purpose = 'other_gift', purpose_source = 'auto' where id = 'o:tc-closed'");
  assert.equal(await count(), before, 'the closed-month order is not counted');
  const listed = (await owner.get('/orders?status=to_classify')).body.orders.map((o) => o.id);
  assert.ok(!listed.includes('o:tc-closed'), JSON.stringify(listed));
  assert.equal(listed.length, before, 'the list and the count agree');
});

// Last on purpose: loads the sample store into this database, so the earlier counts above would not hold after it.
test('loading sample data classifies every sample order', async () => {
  await loadSample();
  const orders = await db.rows("select id, local_date, tags, subtotal, discounts, purpose, purpose_source, classified_at from orders where source = 'sample'");
  assert.ok(orders.length > 0);
  let open = 0;
  for (const o of orders) {
    if (o.local_date.slice(0, 7) === '2026-09') { // closed in this file: left alone
      assert.equal(o.classified_at, null, o.id);
      continue;
    }
    open++;
    assert.notEqual(o.classified_at, null, o.id);
    const c = classifyOrder(o);
    const want = c.source === 'default' ? { purpose: 'sale', source: 'default' } : c;
    assert.deepEqual({ purpose: o.purpose, source: o.purpose_source }, want, o.id);
  }
  assert.ok(open > 0);
});

// ---- Money rules: sales vs revenue vs gifts (pure P&L; no database) ----
const P1_COST = 10500; // piastres per piece of product P1 (from 2026-01-01)
// Category 1 is the courier category; its pnl_type is set per test (cogs, opex or excluded).
const cats = (courierType = 'cogs') => [{ id: 1, name: 'Courier & delivery', pnl_type: courierType }, { id: 2, name: 'Ads & marketing', pnl_type: 'opex' }];
const order = (id, o = {}) => ({ id, local_date: '2026-11-05', subtotal: 0, discounts: 0, refunded: 0, shipping: 0, test: false, excluded: false, cancelled_at: null, ...o });
const lines = (id, quantity = 1, product_id = 'P1', refunded_quantity = 0) => ({ order_id: id, product_id, quantity, refunded_quantity });
// One courier-fee expense per statement, as the statement import books it.
const courierFee = (amount, { statement = 1, date = '2026-11-06' } = {}) => ({ kind: 'expense', subtype: 'courier_fees', reference: `courier:${statement}`, category_id: 1, amount, status: 'approved', date, deleted_at: null });
const shipment = (order_id, fee, { return_fee = 0, statement = 1, date = '2026-11-06' } = {}) => ({ order_id, fee, return_fee, statement_id: statement, statement_date: date });
function runPnl({ orders, items = [], shipments = [], transactions = [], courierType = 'cogs' }) {
  const r = profitAndLoss({ orders, items, costs: [{ product_id: 'P1', effective_from: '2026-01-01', unit_cost: P1_COST }], transactions, categories: cats(courierType), shipments, from: '2026-11-01', to: '2026-11-30' });
  assert.equal(r.net_profit, r.revenue - r.cogs - r.direct_costs - r.opex, 'identity: net = revenue - cogs - direct - opex');
  return r;
}

test('purpose helpers: sales, revenue and gifts', () => {
  assert.equal(countsAsSale({ purpose: 'sale' }), true);
  assert.equal(countsAsSale({}), true, 'a missing purpose counts as a sale');
  assert.equal(countsAsSale({ purpose: 'friends_family' }), false);
  assert.equal(countsAsSale({ purpose: 'sale', cancelled_at: '2026-11-02' }), false);
  assert.equal(countsInRevenue({ purpose: 'friends_family' }), true);
  assert.equal(countsInRevenue({ purpose: 'ugc' }), false);
  for (const p of GIFT_PURPOSES) assert.equal(isGiftOrder({ purpose: p }), true, p);
  assert.equal(isGiftOrder({ purpose: 'sale' }), false);
  assert.equal(isGiftOrder({ purpose: 'ugc', cancelled_at: '2026-11-02' }), true, 'cancellation does not stop a gift');
  assert.equal(isGiftOrder({ purpose: 'ugc', test: true }), false);
});

test('gift order: product cost and courier fee go to Gifts & seeding, not sales; direct costs drop the fee', () => {
  const gift = { orders: [order('g1', { subtotal: 60000, discounts: 60000, purpose: 'influencer' })], items: [lines('g1', 2)],
    shipments: [shipment('g1', 6000), shipment('g1', 9999, { statement: 9, date: '2026-10-31' })], transactions: [courierFee(6000)] };
  const r = runPnl(gift);
  assert.equal(r.gifts_cost, 27000);
  assert.equal(r.gifts_product_cost, 21000);
  assert.equal(r.gifts_courier_fees, 6000, 'a statement dated outside the range is ignored');
  assert.equal(r.revenue, 0);
  assert.equal(r.orders, 0);
  assert.equal(r.cogs, 0);
  assert.equal(r.units, 0);
  assert.equal(r.direct_costs, 0);
  assert.equal(r.opex, 27000);
  assert.equal(r.net_profit, -27000);
  assert.deepEqual(r.opex_by_category.find((c) => c.category_id === 'gifts'), { category_id: 'gifts', name: 'Gifts & seeding', color: '#111111', amount: 27000 });

  // The same order as a plain sale: the fee stays in direct costs, and the product cost is COGS.
  const asSale = runPnl({ ...gift, orders: [order('g1', { subtotal: 60000, discounts: 60000, purpose: 'sale' })] });
  assert.equal(asSale.direct_costs, 6000);
  assert.equal(asSale.cogs, 21000);
  assert.equal(asSale.gifts_cost, 0);
  assert.equal(asSale.direct_costs - r.direct_costs, 6000);
});

// A statement with a gift fee of 6000 and another (unmatched) fee of 2000: one courier expense of 8000.
const mixedStatement = () => ({ orders: [order('g1', { subtotal: 60000, discounts: 60000, purpose: 'influencer' })], items: [lines('g1', 2)],
  shipments: [shipment('g1', 6000), shipment(null, 2000)], transactions: [courierFee(8000)] });

test('courier category as cogs: the gift part moves out of direct costs, the rest stays there', () => {
  const r = runPnl({ ...mixedStatement(), courierType: 'cogs' });
  assert.equal(r.gifts_courier_fees, 6000);
  assert.equal(r.gifts_cost, 27000);
  assert.equal(r.direct_costs, 2000);
  assert.equal(r.opex, 27000);
  assert.equal(r.gross_profit, -2000);
  assert.equal(r.net_profit, -29000);
});

test('courier category as opex: the rest is opex, gross profit is not reduced by the courier fee', () => {
  const r = runPnl({ ...mixedStatement(), courierType: 'opex' });
  assert.equal(r.gifts_courier_fees, 6000);
  assert.equal(r.direct_costs, 0);
  assert.equal(r.gross_profit, 0, 'no blanket subtraction from direct costs');
  assert.equal(r.opex, 29000);
  assert.equal(r.net_profit, -29000, 'net profit is the same as with cogs');
  assert.equal(r.opex_by_category.find((c) => c.category_id === 1).amount, 2000);
  assert.equal(r.opex_by_category.find((c) => c.category_id === 'gifts').amount, 27000);
});

test('two courier expenses for one statement: the gift fee moves only once', () => {
  const r = runPnl({ orders: [order('g5', { subtotal: 60000, discounts: 60000, purpose: 'ugc' })], items: [lines('g5', 2)],
    shipments: [shipment('g5', 6000)], transactions: [courierFee(6000), courierFee(6000)] });
  assert.equal(r.gifts_courier_fees, 6000);
  assert.equal(r.direct_costs, 6000, 'the second expense stays in its category');
});

test('courier category as excluded: nothing moves and the gift fee is not counted', () => {
  const r = runPnl({ ...mixedStatement(), courierType: 'excluded' });
  assert.equal(r.gifts_courier_fees, 0);
  assert.equal(r.gifts_cost, 21000, 'product cost only');
  assert.equal(r.direct_costs, 0);
  assert.equal(r.opex, 21000);
  const baseline = runPnl({ orders: mixedStatement().orders, items: mixedStatement().items, transactions: [courierFee(8000)], courierType: 'excluded' });
  assert.equal(r.net_profit, baseline.net_profit, 'the gift fee does not change net profit');
});

test('a gift fee on a test or excluded order is not moved', () => {
  for (const flag of [{ test: true }, { excluded: true }]) {
    const r = runPnl({ orders: [order('t1', { subtotal: 60000, discounts: 60000, purpose: 'ugc', ...flag })], items: [lines('t1', 2)],
      shipments: [shipment('t1', 6000)], transactions: [courierFee(6000)] });
    assert.equal(r.gifts_courier_fees, 0, JSON.stringify(flag));
    assert.equal(r.direct_costs, 6000, JSON.stringify(flag));
    assert.equal(r.gifts_cost, 0, JSON.stringify(flag));
  }
});

test('cancelled gift: no product cost, but its courier fees still count', () => {
  const r = runPnl({ orders: [order('c1', { subtotal: 60000, discounts: 60000, purpose: 'giveaway', cancelled_at: '2026-11-04' })], items: [lines('c1', 2)],
    shipments: [shipment('c1', 0, { return_fee: 3000, statement: 2, date: '2026-11-07' })], transactions: [courierFee(3000, { statement: 2, date: '2026-11-07' })] });
  assert.equal(r.gifts_product_cost, 0);
  assert.equal(r.gifts_missing_units, 0);
  assert.equal(r.gifts_courier_fees, 3000);
  assert.equal(r.gifts_cost, 3000);
  assert.equal(r.direct_costs, 0);
  assert.equal(r.orders, 0);
});

test('gift line with refunded pieces: refunded pieces have no gift cost', () => {
  const r = runPnl({ orders: [order('g4', { subtotal: 60000, discounts: 60000, purpose: 'ugc' })], items: [lines('g4', 2, 'P1', 1)] });
  assert.equal(r.gifts_product_cost, P1_COST);
  assert.equal(r.gifts_cost, P1_COST);
});

test('friends & family with a refund: revenue and COGS use the pieces kept', () => {
  const r = runPnl({ orders: [order('f2', { subtotal: 60000, refunded: 30000, purpose: 'friends_family' })], items: [lines('f2', 2, 'P1', 1)] });
  assert.equal(r.revenue, 30000);
  assert.equal(r.refunds, 30000);
  assert.equal(r.friends_family_revenue, 30000);
  assert.equal(r.cogs, P1_COST);
  assert.equal(r.orders, 0);
});

test('friends & family: real revenue and COGS, shown as a sub-line; not in orders or AOV', () => {
  const ff = runPnl({ orders: [order('f1', { subtotal: 30000, discounts: 10000, purpose: 'friends_family' })], items: [lines('f1', 1)] });
  assert.equal(ff.revenue, 20000);
  assert.equal(ff.cogs, P1_COST);
  assert.equal(ff.friends_family_revenue, 20000);
  assert.equal(ff.friends_family_orders, 1);
  assert.equal(ff.orders, 0);
  assert.equal(ff.gifts_cost, 0);
  assert.equal(ff.aov, 0);

  const mixed = runPnl({ orders: [order('s1', { subtotal: 50000, purpose: 'sale' }), order('f1', { subtotal: 30000, discounts: 10000, purpose: 'friends_family' })],
    items: [lines('s1', 1), lines('f1', 1)] });
  assert.equal(mixed.orders, 1);
  assert.equal(mixed.aov, 50000, 'AOV uses normal sales only');
  assert.equal(mixed.revenue, 70000);
  assert.equal(mixed.gross_sales, 80000);
  assert.equal(mixed.friends_family_revenue, 20000);
});

test('gift with paid shipping: shipping offsets gift cost and never shows as revenue', () => {
  const r = runPnl({ orders: [order('g2', { subtotal: 60000, discounts: 60000, shipping: 5000, purpose: 'ugc' })], items: [lines('g2', 2)] });
  assert.equal(r.gifts_shipping_income, 5000);
  assert.equal(r.gifts_product_cost, 21000);
  assert.equal(r.gifts_cost, 16000);
  assert.equal(r.revenue, 0);
  assert.equal(r.shipping_income, 0);
});

test('gift pieces without a cost are reported as missing units', () => {
  const r = runPnl({ orders: [order('g3', { subtotal: 20000, discounts: 20000, purpose: 'other_gift' })], items: [lines('g3', 3, 'P2')] });
  assert.equal(r.gifts_missing_units, 3);
  assert.equal(r.gifts_product_cost, 0);
  assert.equal(r.gifts_cost, 0);
});

test('a missing purpose behaves exactly like a sale', () => {
  const base = { orders: [order('s9', { subtotal: 50000, discounts: 5000 })], items: [lines('s9', 2)] };
  const none = runPnl(base);
  const sale = runPnl({ orders: [order('s9', { subtotal: 50000, discounts: 5000, purpose: 'sale' })], items: [lines('s9', 2)] });
  assert.deepEqual(none, sale);
  assert.equal(none.orders, 1);
  assert.equal(none.cogs, 2 * P1_COST);
});

test('a shipment whose order is unknown or not a gift stays in direct costs', () => {
  const r = runPnl({ orders: [order('s10', { subtotal: 50000, purpose: 'sale' })], items: [lines('s10', 1)],
    shipments: [shipment('unknown', 4000), shipment('s10', 2000)], transactions: [courierFee(6000)] });
  assert.equal(r.direct_costs, 6000);
  assert.equal(r.gifts_courier_fees, 0);
  assert.equal(r.gifts_cost, 0);
});

test('P&L loads a gift order dated outside the range when an in-range statement ships it', async () => {
  const { pnl } = await import('../server/routes/commerce.js');
  const before = await pnl('2026-11-01', '2026-11-06');
  await insertOrder('o:gift-prev', { subtotal: 60000, discounts: 60000, date: '2026-10-31' });
  await db.query("update orders set purpose = 'ugc', purpose_source = 'manual' where id = 'o:gift-prev'");
  const st = await db.one("insert into courier_statements(courier, statement_date) values ('test', '2026-11-06') returning id");
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, status, fee, return_fee, date) values ($1, 'o:gift-prev', 'o:gift-prev', 'delivered', 6000, 0, '2026-11-06')", [st.id]);
  // The statement import books one courier-fee expense per statement, against the 'Courier & delivery' category.
  await db.query("insert into transactions(kind, subtype, date, amount, account_id, category_id, description, reference, status) select 'expense', 'courier_fees', '2026-11-06', 6000, (select id from accounts where kind = 'courier' limit 1), id, 'test', $1, 'approved' from categories where name = 'Courier & delivery'", [`courier:${st.id}`]);
  const after = await pnl('2026-11-01', '2026-11-06');
  assert.equal(after.gifts_courier_fees - before.gifts_courier_fees, 6000);
  assert.equal(after.gifts_cost - before.gifts_cost, 6000);
  assert.equal(after.orders, before.orders, 'the gift is not a sale');
  assert.equal(after.revenue, before.revenue);
});

test('customers: gift orders do not count; a gift-only customer is not listed', async () => {
  await insertOrder('o:cust-gift', { subtotal: 60000, discounts: 60000, date: '2026-11-03' });
  await db.query("update orders set purpose = 'ugc', purpose_source = 'manual' where id = 'o:cust-gift'");
  await insertOrder('o:cust-sale', { subtotal: 21000, date: '2026-11-04' });
  await insertOrder('o:cust-sale-cancel', { subtotal: 21000, date: '2026-11-05' });
  await db.query("update orders set customer_name = 'Mixed Person' where id in ('o:cust-sale', 'o:cust-sale-cancel')");
  await db.query("update orders set customer_name = 'Gift Only Person' where id = 'o:cust-gift'");
  await db.query("update orders set cancelled_at = now() where id = 'o:cust-sale-cancel'");
  const list = (await owner.get('/customers')).body.customers;
  const mixed = list.find((c) => c.name === 'Mixed Person');
  assert.ok(mixed, 'customer with a sale is listed');
  assert.equal(mixed.orders, 1, 'gift order not counted in orders');
  assert.equal(mixed.cancelled, 1, 'cancelled sale is counted');
  assert.equal(mixed.first_order, '2026-11-04', 'first order is a sale date, not the gift');
  assert.equal(list.find((c) => c.name === 'Gift Only Person'), undefined, 'gift-only customer is hidden');
  assert.ok(list.find((c) => c.name === 'Mixed Person'), 'the sale customer is still listed');
});

test('sales report: a returned shipment for a gift order is not a sales return, a cancelled sale still is', async () => {
  const ship = async (orderId, date) => db.query("insert into courier_shipments(order_name, order_id, status, fee, return_fee, date) values ($1, $2, 'returned', 0, 2500, $3)", [orderId, orderId, date]);
  const before = (await owner.get('/reports/sales?from=2026-11-01&to=2026-11-10')).body.returns.courier_returned;
  await db.query("update orders set cancelled_at = null where id = 'o:cust-gift'");
  await ship('o:cust-gift', '2026-11-04');
  await ship('o:cust-sale', '2026-11-04');
  await ship('o:cust-sale-cancel', '2026-11-04');
  await insertOrder('o:ret-test', { subtotal: 21000, date: '2026-11-04' });
  await db.query("update orders set test = true where id = 'o:ret-test'");
  await ship('o:ret-test', '2026-11-04');
  await insertOrder('o:ret-excl', { subtotal: 21000, date: '2026-11-04' });
  await db.query("update orders set excluded = true where id = 'o:ret-excl'");
  await ship('o:ret-excl', '2026-11-04');
  const after = (await owner.get('/reports/sales?from=2026-11-01&to=2026-11-10')).body.returns.courier_returned;
  assert.equal(after - before, 2, 'sale returns count, including one on a cancelled sale; gift, test and excluded returns do not');
});


// ---------------- Task 4: creators (links, totals) and the missing-costs warning ----------------

test('creatorTotals: gifts, courier fees and approved creator expenses; code sales give the return', async () => {
  const { creatorTotals } = await import('../server/creators.js');
  const t = creatorTotals({
    influencer: { id: 7 },
    giftOrders: [{ id: 'cg1', influencer_id: 7, purpose: 'influencer', local_date: '2026-11-05', cancelled_at: null, test: false, excluded: false }],
    items: [{ order_id: 'cg1', product_id: 'P1', quantity: 2, refunded_quantity: 0 }],
    costs: [{ product_id: 'P1', effective_from: '2026-01-01', unit_cost: 10500 }],
    shipments: [{ order_id: 'cg1', fee: 6000, return_fee: 0 }],
    expenses: [
      { influencer_id: 7, amount: 150000, status: 'approved', deleted_at: null },
      { influencer_id: 7, amount: 99999, status: 'pending', deleted_at: null },
      { influencer_id: 7, amount: 50000, status: 'approved', deleted_at: '2026-11-09T10:00:00Z' },
      { influencer_id: 8, amount: 70000, status: 'approved', deleted_at: null },
    ],
    codeSales: { orders: 3, revenue: 300000 },
  });
  assert.equal(t.gift_orders, 1);
  assert.equal(t.product_cost, 21000);
  assert.equal(t.shipping_fees, 6000);
  assert.equal(t.fees_paid, 150000, 'pending and deleted expenses, and other creators, are ignored');
  assert.equal(t.total_cost, 177000);
  assert.equal(t.sales, 300000);
  assert.equal(t.orders, 3);
  assert.ok(Math.abs(t.roi - 300000 / 177000) < 1e-9);
});

test('creatorTotals: a cancelled gift keeps its courier fees but has no product cost; no sales is a return of 0', async () => {
  const { creatorTotals } = await import('../server/creators.js');
  const t = creatorTotals({
    influencer: { id: 7 },
    giftOrders: [{ id: 'cc1', influencer_id: 7, purpose: 'ugc', local_date: '2026-11-06', cancelled_at: '2026-11-07T09:00:00Z', test: false, excluded: false }],
    items: [{ order_id: 'cc1', product_id: 'P1', quantity: 1, refunded_quantity: 0 }],
    costs: [{ product_id: 'P1', effective_from: '2026-01-01', unit_cost: 10500 }],
    shipments: [{ order_id: 'cc1', fee: 0, return_fee: 3000 }],
    expenses: [],
    codeSales: null,
  });
  assert.equal(t.gift_orders, 0, 'a cancelled gift is not counted as sent');
  assert.equal(t.product_cost, 0);
  assert.equal(t.shipping_fees, 3000);
  assert.equal(t.total_cost, 3000);
  assert.equal(t.sales, 0);
  assert.equal(t.roi, 0);
});

test('creatorTotals: shipping paid on valid gifts comes off the cost; a cancelled gift shipping does not', async () => {
  const { creatorTotals } = await import('../server/creators.js');
  const t = creatorTotals({
    influencer: { id: 7 },
    giftOrders: [
      { id: 'cs1', influencer_id: 7, purpose: 'influencer', local_date: '2026-11-05', cancelled_at: null, test: false, excluded: false, shipping: 7500 },
      { id: 'cs2', influencer_id: 7, purpose: 'ugc', local_date: '2026-11-06', cancelled_at: '2026-11-07T09:00:00Z', test: false, excluded: false, shipping: 5000 },
    ],
    items: [{ order_id: 'cs1', product_id: 'P1', quantity: 2, refunded_quantity: 0 }],
    costs: [{ product_id: 'P1', effective_from: '2026-01-01', unit_cost: 10500 }],
    shipments: [{ order_id: 'cs1', fee: 6000, return_fee: 0 }],
    expenses: [{ influencer_id: 7, amount: 1000, status: 'approved', deleted_at: null }],
    codeSales: null,
  });
  assert.equal(t.shipping_income, 7500, 'only the valid gift shipping counts, as in the P&L');
  assert.equal(t.product_cost, 21000);
  assert.equal(t.shipping_fees, 6000);
  assert.equal(t.total_cost, 21000 + 6000 - 7500 + 1000);
  assert.equal(t.roi, 0, 'no code sales: sales 0 over a positive cost');
});

test('creatorTotals: a refunded gift piece has no cost', async () => {
  const { creatorTotals } = await import('../server/creators.js');
  const t = creatorTotals({
    influencer: { id: 7 },
    giftOrders: [{ id: 'cr1', influencer_id: 7, purpose: 'influencer', local_date: '2026-11-05', cancelled_at: null, test: false, excluded: false }],
    items: [{ order_id: 'cr1', product_id: 'P1', quantity: 3, refunded_quantity: 1 }],
    costs: [{ product_id: 'P1', effective_from: '2026-01-01', unit_cost: 10500 }],
    shipments: [], expenses: [], codeSales: null,
  });
  assert.equal(t.product_cost, 21000);
});

// Creator expenses need a category and a payer: take the first ones the bootstrap made.
const expenseBase = async () => ({
  category_id: (await db.one('select id from categories order by sort limit 1')).id,
  account_id: (await db.one('select id from accounts order by id limit 1')).id,
  partner_id: (await db.one('select id from partners order by id limit 1')).id,
});

test('expense creator link: unknown creator is refused with 400', async () => {
  const base = await expenseBase();
  const r = await owner.post('/transactions', { kind: 'expense', date: cairoDate(), amount: '100', category_id: base.category_id, account_id: base.account_id, influencer_id: 999999 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, 'Creator not found');
});

test('expense creator link: a split expense stores the creator on every row; null clears all rows', async () => {
  const base = await expenseBase();
  const [creator] = await db.rows("insert into influencers(name) values ('Layla') returning id");
  const created = await owner.post('/transactions', { kind: 'expense', date: cairoDate(), amount: '100', category_id: base.category_id,
    influencer_id: creator.id, sources: [{ account_id: base.account_id, amount: '60' }, { partner_id: base.partner_id, amount: '40' }] });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.rows.length, 2);
  assert.deepEqual(created.body.rows.map((x) => x.influencer_id), [creator.id, creator.id]);
  const id = created.body.rows[0].id;
  const moved = await owner.patch(`/transactions/${id}`, { description: 'Layla UGC' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const still = await db.rows('select influencer_id from transactions where group_id = $1 and deleted_at is null', [created.body.group_id]);
  assert.deepEqual(still.map((x) => x.influencer_id), [creator.id, creator.id], 'a later edit without the field keeps the creator');
  const cleared = await owner.patch(`/transactions/${id}`, { influencer_id: null });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  const after = await db.rows('select influencer_id from transactions where group_id = $1 and deleted_at is null', [created.body.group_id]);
  assert.deepEqual(after.map((x) => x.influencer_id), [null, null]);
  assert.equal((await owner.patch(`/transactions/${id}`, { influencer_id: 999999 })).status, 400);
});

test('GET /products/missing-costs lists products sold or gifted without a cost, not those with one', async () => {
  await db.query("insert into products(id, title, status, source) values ('mc:nocost', 'Ivy Tee', 'active', 'manual'), ('mc:cost', 'Ivy Shirt', 'active', 'manual'), ('mc:old', 'Old Cap', 'active', 'manual')");
  await db.query("insert into product_costs(product_id, effective_from, unit_cost) values ('mc:cost', '2020-01-01', 5000)");
  await insertOrder('mc:sale', { subtotal: 1, discounts: 0 });
  await insertOrder('mc:gift', { subtotal: 1, discounts: 0 });
  await db.query("update orders set purpose = 'ugc' where id = 'mc:gift'");
  await insertOrder('mc:cancel', { subtotal: 1, discounts: 0 });
  await db.query("update orders set cancelled_at = now() where id = 'mc:cancel'");
  await insertOrder('mc:old', { subtotal: 1, discounts: 0, date: '2024-01-01' });
  const line = (id, orderId, productId, quantity) => db.query(`insert into order_items(id, order_id, product_id, title, quantity, price) values ($1, $2, $3, 'x', $4, 100)`, [id, orderId, productId, quantity]);
  await line('mc:l1', 'mc:sale', 'mc:nocost', 2);
  await line('mc:l2', 'mc:sale', 'mc:cost', 1);
  await line('mc:l3', 'mc:gift', 'mc:nocost', 1);
  await line('mc:l4', 'mc:cancel', 'mc:nocost', 5);
  await line('mc:l5', 'mc:old', 'mc:old', 4);
  const r = await owner.get('/products/missing-costs');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.products.map((p) => p.product_id);
  assert.ok(ids.includes('mc:nocost'));
  assert.ok(!ids.includes('mc:cost'), 'a product with a cost is not listed');
  assert.ok(!ids.includes('mc:old'), 'sales older than 365 days are ignored');
  const row = r.body.products.find((p) => p.product_id === 'mc:nocost');
  assert.deepEqual({ title: row.title, units_sold: row.units_sold, units_gifted: row.units_gifted }, { title: 'Ivy Tee', units_sold: 2, units_gifted: 1 });
});

test('dashboard: the missing-cost alert counts gifted units too', async () => {
  await db.query("insert into products(id, title, status, source) values ('dash:nocost', 'Dash Tee', 'active', 'manual')");
  await insertOrder('dash:gift', { subtotal: 1, discounts: 0 });
  await db.query("update orders set purpose = 'ugc' where id = 'dash:gift'");
  await db.query("insert into order_items(id, order_id, product_id, title, quantity, price) values ('dash:l1', 'dash:gift', 'dash:nocost', 'x', 3, 100)");
  const d = (await owner.get('/dashboard')).body;
  assert.ok(d.kpis.gifts_missing_units >= 3, JSON.stringify(d.kpis.gifts_missing_units));
  const n = d.kpis.cogs_missing_units + d.kpis.gifts_missing_units;
  const alert = d.alerts.find((a) => a.type === 'costs');
  assert.equal(alert.text, `${n} items sold or gifted have no product cost yet, so profit is overstated`);
});

test('GET /influencers: a linked creator shows computed totals; an unlinked one keeps its manual numbers', async () => {
  const base = await expenseBase();
  const [linked] = await db.rows("insert into influencers(name) values ('Hana') returning id");
  const [manual] = await db.rows("insert into influencers(name, cost, fee) values ('Salma', 2000, 500) returning id");
  await db.query("insert into products(id, title, status, source) values ('inf:p', 'Ivy Robe', 'active', 'manual')");
  await db.query("insert into product_costs(product_id, effective_from, unit_cost) values ('inf:p', '2020-01-01', 5000)");
  await insertOrder('inf:gift', { subtotal: 1, discounts: 0 });
  await db.query("update orders set purpose = 'influencer', influencer_id = $1 where id = 'inf:gift'", [linked.id]);
  await db.query("insert into order_items(id, order_id, product_id, title, quantity, price) values ('inf:l1', 'inf:gift', 'inf:p', 'Robe', 2, 100)");
  await db.query("insert into courier_shipments(order_id, status, fee, return_fee) values ('inf:gift', 'delivered', 6000, 0)");
  const exp = await owner.post('/transactions', { kind: 'expense', date: cairoDate(), amount: '1500', category_id: base.category_id, account_id: base.account_id, influencer_id: linked.id });
  assert.equal(exp.status, 200, JSON.stringify(exp.body));
  const r = await owner.get('/influencers');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const h = r.body.influencers.find((i) => i.id === linked.id);
  const m = r.body.influencers.find((i) => i.id === manual.id);
  assert.equal(h.linked, true);
  assert.equal(h.gift_orders, 1);
  assert.equal(h.product_cost, 10000);
  assert.equal(h.shipping_fees, 6000);
  assert.equal(h.fees_paid, 150000);
  assert.equal(h.total_cost, 166000);
  assert.equal(m.linked, false);
  assert.equal(m.total_cost, 0);
  assert.equal(m.roi, null, 'no code sales and no links: the old manual rule gives no return');
  assert.equal(m.cost + m.fee, 2500, 'the manual cost and fee are still stored');
});

test('GET /influencers: cost-based figures are only for roles that see costs (staff does not)', async () => {
  const base = await expenseBase();
  const created = await owner.post('/users', { email: 'staffcost@test.local', name: 'Staff cost', role: 'staff' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const staff = client();
  assert.equal((await staff.post('/auth/login', { email: 'staffcost@test.local', password: created.body.temporary_password })).status, 200);
  const [linked] = await db.rows("insert into influencers(name) values ('Rania') returning id");
  const [manual] = await db.rows("insert into influencers(name, cost, fee) values ('Dina', 2000, 0) returning id");
  const exp = await owner.post('/transactions', { kind: 'expense', date: cairoDate(), amount: '1000', category_id: base.category_id, account_id: base.account_id, influencer_id: linked.id });
  assert.equal(exp.status, 200, JSON.stringify(exp.body));

  const costFields = ['product_cost', 'shipping_fees', 'shipping_income', 'total_cost'];
  const ownerView = (await owner.get('/influencers')).body.influencers;
  const oRania = ownerView.find((i) => i.id === linked.id);
  assert.equal(oRania.total_cost, 100000);
  for (const f of costFields) assert.ok(Object.hasOwn(oRania, f), `owner sees ${f}`);
  assert.ok(Object.hasOwn(oRania, 'roi'), 'owner sees the return');

  const staffView = (await staff.get('/influencers')).body.influencers;
  const sRania = staffView.find((i) => i.id === linked.id);
  const sDina = staffView.find((i) => i.id === manual.id);
  for (const f of [...costFields, 'roi']) assert.equal(Object.hasOwn(sRania, f), false, `staff does not see ${f} on a linked creator`);
  assert.equal(sRania.linked, true);
  assert.equal(sRania.fees_paid, 100000);
  assert.equal(sRania.gift_orders, 0);
  for (const f of costFields) assert.equal(Object.hasOwn(sDina, f), false, `staff does not see ${f} on an unlinked creator`);
  assert.equal(sDina.linked, false);
  assert.ok(Object.hasOwn(sDina, 'roi'), 'an unlinked creator keeps its manual return');
  assert.equal(sDina.cost + sDina.fee, 2000);
});

// ---------------- CSV exports: purpose column, P&L column order ----------------
test('orders CSV: a Purpose column after the status columns, with the screen labels', async () => {
  const day = cairoDate();
  await insertOrder('csv:sale', { subtotal: 5000, discounts: 0 });
  await insertOrder('csv:ugc', { subtotal: 5000, discounts: 0 });
  await db.query("update orders set purpose = 'ugc' where id = 'csv:ugc'");
  await insertOrder('csv:ff', { subtotal: 5000, discounts: 0 });
  await db.query("update orders set purpose = 'friends_family' where id = 'csv:ff'");
  const r = await owner.csv(`/export/orders?from=${day}&to=${day}`);
  assert.equal(r.status, 200);
  const lines = r.text.trim().split('\n');
  const header = lines[0].split(',');
  assert.equal(header[header.length - 1], 'Purpose');
  assert.equal(header[header.length - 2], 'Test/Excluded');
  const purposeOfRow = (name) => lines.find((l) => l.startsWith(`${name},`)).split(',').pop();
  assert.equal(purposeOfRow('csv:sale'), 'Sale');
  assert.equal(purposeOfRow('csv:ugc'), 'UGC');
  assert.equal(purposeOfRow('csv:ff'), 'Friends & family');
});

test('P&L CSV: the two "of which" columns come after Net profit, and every row lines up with the header', async () => {
  const year = cairoDate().slice(0, 4);
  const r = await owner.csv(`/export/pnl?year=${year}`);
  assert.equal(r.status, 200);
  const rows = r.text.trim().split('\n').map((l) => l.split(','));
  const header = rows[0];
  assert.deepEqual(header.slice(-4), ['Operating expenses', 'Net profit', 'of which friends & family', 'of which Gifts & seeding']);
  assert.equal(header.length, 14);
  const col = (n) => header.indexOf(n);
  for (const row of rows.slice(1)) {
    assert.equal(row.length, header.length, row.join(','));
    // Main columns add up without the "of which" lines: gross profit - operating expenses = net profit.
    const p = (x) => Math.round(Number(x) * 100);
    assert.equal(p(row[col('Gross profit')]) - p(row[col('Operating expenses')]), p(row[col('Net profit')]), row.join(','));
  }
});

test('a gift discount code classifies a synced order, also over an earlier automatic suggestion, never over manual', async () => {
  const mk = async (id, codes, discounts) => {
    await insertOrder(id, { subtotal: 70000, discounts });
    await db.query('update orders set discount_codes = $2 where id = $1', [id, codes]);
  };
  await mk('code-ugc', ['GIFT-UGC'], 70000);
  await mk('code-ff', ['FF-200'], 30000);
  await mk('code-sale', ['SARA10'], 7000);
  await mk('code-manual', ['GIFT-UGC'], 70000);
  await classifyOrders(['code-ugc', 'code-ff', 'code-sale', 'code-manual']);
  assert.deepEqual(await purposeOf('code-ugc'), { purpose: 'ugc', purpose_source: 'code' });
  assert.deepEqual(await purposeOf('code-ff'), { purpose: 'friends_family', purpose_source: 'code' });
  assert.deepEqual(await purposeOf('code-sale'), { purpose: 'sale', purpose_source: 'default' });
  // an order first seen without the code (suggested as other gift) is corrected once the code arrives
  await mk('code-late', [], 70000);
  await classifyOrders(['code-late']);
  assert.deepEqual(await purposeOf('code-late'), { purpose: 'other_gift', purpose_source: 'auto' });
  await db.query("update orders set discount_codes = '{GIFT-INF-K9M4}' where id = 'code-late'");
  await classifyOrders(['code-late']);
  assert.deepEqual(await purposeOf('code-late'), { purpose: 'influencer', purpose_source: 'code' });
  // the owner's choice is never overwritten
  await db.query("update orders set purpose = 'giveaway', purpose_source = 'manual' where id = 'code-manual'");
  await classifyOrders(['code-manual']);
  assert.deepEqual(await purposeOf('code-manual'), { purpose: 'giveaway', purpose_source: 'manual' });
  // re-running changes nothing
  assert.deepEqual(await classifyOrders(['code-ugc', 'code-ff', 'code-sale', 'code-late', 'code-manual']), { changed: 0 });
});
