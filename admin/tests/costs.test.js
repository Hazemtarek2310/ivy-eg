// Packs cost the sum of their pieces from a switch day (spec B). Pure tests of lineCost / missingCostProducts /
// profitAndLoss with a cost context, plus the switch endpoints against a real app.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { costContext, lineCost, missingCostProducts, monthSpan } = await import('../server/costs.js');
const { profitAndLoss } = await import('../server/money.js');

const SWITCH = '2026-12-01';
const DATE = '2026-12-20';

// Catalog as pieces.js catalog() returns it: products, variants, pack components and piece aliases.
const catalog = {
  products: [
    { id: 'blk', title: 'Black Essential Basics' },
    { id: 'wht', title: 'White Essential Basics' },
    { id: 'pk3', title: 'Build Your Own Pack (3 Pack)' },
    { id: 'ess2', title: 'Essential Basics - Pack of 2' },
  ],
  variants: [
    { id: 'blk:M', product_id: 'blk', title: 'Black / M' },
    { id: 'wht:M', product_id: 'wht', title: 'White / M' },
    { id: 'pk3:d', product_id: 'pk3', title: 'Default Title' },
    { id: 'ess2:M', product_id: 'ess2', title: 'M' },
  ],
  components: [
    { pack_product_id: 'ess2', component_product_id: 'blk', quantity: 1 },
    { pack_product_id: 'ess2', component_product_id: 'wht', quantity: 1 },
  ],
  aliases: new Map(),
};

// Product cost rows as the loaders select them (with source and created_at).
const costs = [
  { product_id: 'blk', effective_from: '2026-01-01', unit_cost: 12321, source: 'batch', created_at: '2026-01-01T00:00:00Z' },
  { product_id: 'wht', effective_from: '2026-01-01', unit_cost: 12000, source: 'batch', created_at: '2026-01-01T00:00:00Z' },
  { product_id: 'pk3', effective_from: '2026-01-01', unit_cost: 30000, source: 'manual', created_at: '2026-01-01T00:00:00Z' },
  { product_id: 'ess2', effective_from: '2026-01-01', unit_cost: 99999, source: 'manual', created_at: '2026-01-01T00:00:00Z' },
];

const line = (o) => ({ id: 'l1', order_id: 'o1', product_id: null, variant_id: null, title: 'x', variant_title: null, quantity: 1, refunded_quantity: 0, price: 90000, discount: 0, properties: null, ...o });
const byoPack = (...pieces) => line({
  product_id: 'pk3', variant_id: 'pk3:d', title: 'Build Your Own Pack (3 Pack)',
  properties: Object.fromEntries(pieces.map((p, i) => [`Item ${i + 1}`, p])),
});
const BLACK = 'Black Essential Basics (Black / M)';
const WHITE = 'White Essential Basics (White / M)';
const ctx = costContext({ costs, catalog, switchDate: SWITCH });

describe('packs cost the sum of their pieces (spec B)', () => {
  test('the switch span runs from the earlier date to today\'s month (today is passed in)', () => {
    assert.deepEqual(monthSpan('2026-11-01', '2026-12-01', '2026-12-11'), ['2026-11', '2026-12']);
    assert.deepEqual(monthSpan(null, '2026-12-01', '2026-12-11'), ['2026-12']);
    assert.deepEqual(monthSpan('2026-12-01', '2026-12-15', '2026-11-30'), [], 'starts after today: nothing to compare');
    assert.deepEqual(monthSpan(null, null, '2026-12-11'), []);
  });

  test('byo pack of 3 = 36642 (Black 12321, Black 12321, White 12000)', () => {
    const r = lineCost(byoPack(BLACK, BLACK, WHITE), DATE, ctx);
    assert.deepEqual(r, { cost: 36642, units: 1, missingUnits: 0 });
  });

  test('before the switch day the pack\'s own cost is used', () => {
    const r = lineCost(byoPack(BLACK, BLACK, WHITE), '2026-11-20', ctx);
    assert.deepEqual(r, { cost: 30000, units: 1, missingUnits: 0 });
  });

  test('fixed pack = components x quantity for the size (the pack\'s own cost is ignored)', () => {
    const fixed = line({ product_id: 'ess2', variant_id: 'ess2:M', title: 'Essential Basics - Pack of 2', variant_title: 'M', quantity: 2 });
    assert.deepEqual(lineCost(fixed, DATE, ctx), { cost: (12321 + 12000) * 2, units: 2, missingUnits: 0 });
  });

  test('unmatched piece -> missingUnits 1, cost of the other pieces only, reported by its raw text', () => {
    const pack = byoPack(BLACK, 'Mystery (X)', WHITE);
    assert.deepEqual(lineCost(pack, DATE, ctx), { cost: 12321 + 12000, units: 1, missingUnits: 1 });
    const missing = missingCostProducts([{ ...pack, local_date: DATE, gift: false }], costs, ctx);
    assert.deepEqual(missing, [{ product_id: null, title: 'Mystery (X)', units_sold: 1, units_gifted: 0 }]);
  });

  test('pack line with 0 pieces matched -> missingUnits = pieces, cost 0, listed in missingCostProducts', () => {
    const pack = byoPack('Mystery (X)', 'Other (Y)');
    assert.deepEqual(lineCost(pack, DATE, ctx), { cost: 0, units: 1, missingUnits: 2 });
    const missing = missingCostProducts([{ ...pack, local_date: DATE, gift: true }], costs, ctx);
    assert.deepEqual(missing.map((m) => [m.title, m.units_gifted]).sort(), [['Mystery (X)', 1], ['Other (Y)', 1]]);
  });

  test('a matched piece with no cost is reported under its product', () => {
    const noWhite = costs.filter((c) => c.product_id !== 'wht');
    const c2 = costContext({ costs: noWhite, catalog, switchDate: SWITCH });
    const pack = byoPack(BLACK, WHITE);
    assert.deepEqual(lineCost(pack, DATE, c2), { cost: 12321, units: 1, missingUnits: 1 });
    assert.deepEqual(missingCostProducts([{ ...pack, local_date: DATE, gift: false }], noWhite, c2),
      [{ product_id: 'wht', title: 'White Essential Basics', units_sold: 1, units_gifted: 0 }]);
  });

  test('a single (non-pack) line keeps today\'s rule: own cost x net units', () => {
    const single = line({ product_id: 'blk', variant_id: 'blk:M', title: 'Black Essential Basics', variant_title: 'Black / M', quantity: 3, refunded_quantity: 1 });
    assert.deepEqual(lineCost(single, DATE, ctx), { cost: 12321 * 2, units: 2, missingUnits: 0 });
  });

  test('P&L: a pack sale costs its pieces; without a context the old rule is kept', () => {
    const orders = [{ id: 'o1', local_date: DATE, subtotal: 90000, discounts: 0, refunded: 0, shipping: 0, test: false, excluded: false, cancelled_at: null, purpose: 'sale' }];
    const items = [byoPack(BLACK, 'Mystery (X)', WHITE)];
    const range = { from: '2026-12-01', to: '2026-12-31', orders, items, transactions: [], categories: [], shipments: [] };
    const withCtx = profitAndLoss({ ...range, costs, ctx });
    assert.equal(withCtx.cogs, 12321 + 12000);
    assert.equal(withCtx.cogs_missing_units, 1);
    assert.equal(withCtx.units, 1);
    const old = profitAndLoss({ ...range, costs });
    assert.equal(old.cogs, 30000, 'no context: the pack\'s own cost, as before');
    assert.equal(old.cogs_missing_units, 0);
  });
});

// ---------------- Switch endpoints and the Products payload (real app, in-memory Postgres) ----------------
describe('cost switch API', () => {
  let server, base, owner, db;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-costs-test-'));
  function client() {
    let cookie = '';
    const call = async (method, url, body) => {
      const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b) };
  }

  before(async () => {
    process.env.DATA_DIR = tmp;
    process.env.ADMIN_EMAIL = 'owner@test.local';
    process.env.ADMIN_PASSWORD = 'owner-password-123';
    const dbm = await import('../server/db.js');
    db = dbm.db;
    await dbm.connect({ memory: true });
    const app = await import('../server/app.js');
    await app.bootstrap({ log: () => {} });
    const { setSetting } = await import('../server/settings.js');
    await setSetting('cost_packs_from_pieces_from', '2026-11-01'); // explicit: never today's date
    server = app.createApp().listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
    owner = client();
    assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  });
  after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  test('GET returns the switch date; a dry PUT shows P&L COGS before and after per month and saves nothing', async () => {
    await db.query("insert into products(id, title, status, source) values ('sw-black','Sw Black boxer','active','manual'), ('sw-white','Sw White boxer','active','manual'), ('sw-pack','Build Your Own Pack (3 Pack)','active','manual')");
    await db.query("insert into variants(id, product_id, title, price, source) values ('sw-black:m','sw-black','Black / M',80000,'manual'), ('sw-white:m','sw-white','White / M',80000,'manual'), ('sw-pack:d','sw-pack','Default Title',90000,'manual')");
    await db.query("insert into product_costs(product_id, effective_from, unit_cost, source) values ('sw-black','2026-01-01',12321,'manual'),('sw-white','2026-01-01',12000,'manual'),('sw-pack','2026-01-01',30000,'manual')");
    await db.query(`insert into orders(id, name, created_at, local_date, subtotal, total, source) values ('sw-o1', '#sw1', '2026-11-20T10:00:00Z', '2026-11-20', 90000, 90000, 'shopify')`);
    await db.query(`insert into order_items(id, order_id, product_id, variant_id, title, variant_title, quantity, price, refunded_quantity, properties) values ('sw-l1','sw-o1','sw-pack','sw-pack:d','Build Your Own Pack (3 Pack)', null, 1, 90000, 0, $1::jsonb)`,
      [JSON.stringify({ 'Item 1': 'Sw Black boxer (Black / M)', 'Item 2': 'Sw Black boxer (Black / M)', 'Item 3': 'Sw White boxer (White / M)' })]);

    assert.deepEqual((await owner.get('/settings/cost-switch')).body, { date: '2026-11-01' });
    const dry = await owner.put('/settings/cost-switch', { date: '2026-12-01', dry: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.dry, true);
    assert.ok(Array.isArray(dry.body.months));
    // The values, with today pinned (the span ends at today's month):
    const { switchPreview } = await import('../server/routes/commerce.js');
    const rows = await switchPreview('2026-11-01', '2026-12-01', '2026-12-11');
    assert.deepEqual(rows.map((m) => m.month), ['2026-11', '2026-12'], 'the span starts at the earlier date');
    assert.deepEqual(rows[0], { month: '2026-11', before: 36642, after: 30000 });
    assert.deepEqual((await owner.get('/settings/cost-switch')).body, { date: '2026-11-01' }, 'a dry run saves nothing');
  });

  test('a save is allowed when no month in the span is closed', async () => {
    const ok = await owner.put('/settings/cost-switch', { date: '2026-12-01' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual((await owner.get('/settings/cost-switch')).body, { date: '2026-12-01' });
  });

  test('a save is refused when a month in the span is closed, and nothing changes', async () => {
    assert.equal((await owner.post('/locks', { month: '2026-11' })).status, 200);
    const refused = await owner.put('/settings/cost-switch', { date: '2026-11-01' });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(refused.body.error, /November 2026/);
    assert.deepEqual((await owner.get('/settings/cost-switch')).body, { date: '2026-12-01' });
  });

  test('a bad date is refused', async () => {
    assert.equal((await owner.put('/settings/cost-switch', { date: 'soon' })).status, 400);
  });

  test('Products: a fixed pack shows its pieces\' sum, a build-your-own pack shows no cost with a note', async () => {
    const { setSetting } = await import('../server/settings.js');
    await setSetting('cost_packs_from_pieces_from', '2026-01-01'); // switched for any day the test runs
    await db.query("insert into products(id, title, status, source) values ('pp-ess','Essential Basics - Pack of 2','active','manual')");
    await db.query("insert into variants(id, product_id, title, price, source) values ('pp-ess:m','pp-ess','M',90000,'manual')");
    await db.query("insert into pack_components(pack_product_id, component_product_id, quantity) values ('pp-ess','sw-black',1),('pp-ess','sw-white',1)");
    const products = (await owner.get('/products')).body.products;
    const fixed = products.find((p) => p.id === 'pp-ess');
    assert.equal(fixed.unit_cost, 12321 + 12000);
    assert.equal(fixed.cost_note, undefined);
    const byo = products.find((p) => p.id === 'sw-pack');
    assert.equal(byo.unit_cost, null);
    assert.equal(byo.cost_note, 'from the pieces chosen');
    assert.equal(byo.margin, null);
  });

  test('switch preview: each month equals the real monthly P&L COGS under each switch date (packs across months, a cost change, a gift with its statement in another month)', async (t) => {
    const { switchPreview, pnl, packContext } = await import('../server/routes/commerce.js');
    await db.query("insert into products(id, title, status, source) values ('pv-black','PV Black boxer','active','manual'), ('pv-white','PV White boxer','active','manual'), ('pv-pack','Build Your Own Pack (3 Pack)','active','manual')");
    await db.query("insert into variants(id, product_id, title, price, source) values ('pv-black:m','pv-black','Black / M',80000,'manual'), ('pv-white:m','pv-white','White / M',80000,'manual'), ('pv-pack:d','pv-pack','Default Title',90000,'manual')");
    await db.query("insert into product_costs(product_id, effective_from, unit_cost, source) values ('pv-black','2026-01-01',12000,'manual'),('pv-black','2026-11-10',13000,'manual'),('pv-white','2026-01-01',11000,'manual'),('pv-pack','2026-01-01',30000,'manual')");
    const packProps = { 'Item 1': 'PV Black boxer (Black / M)', 'Item 2': 'PV White boxer (White / M)', 'Item 3': 'PV Black boxer (Black / M)' };
    const order = async (id, name, date, purpose = 'sale') => db.query("insert into orders(id, name, created_at, local_date, subtotal, total, source, purpose) values ($1,$2,$3,$4,90000,90000,'shopify',$5)", [id, name, date + 'T10:00:00Z', date, purpose]);
    const item = (id, orderId, productId, variantId, title, qty, props) => db.query("insert into order_items(id, order_id, product_id, variant_id, title, variant_title, quantity, price, refunded_quantity, properties) values ($1,$2,$3,$4,$5,null,$6,90000,0,$7::jsonb)", [id, orderId, productId, variantId, title, qty, props ? JSON.stringify(props) : null]);
    await order('pv-o1', '#pv1', '2026-10-20'); await item('pv-l1', 'pv-o1', 'pv-pack', 'pv-pack:d', 'Build Your Own Pack (3 Pack)', 1, packProps);
    await order('pv-o2', '#pv2', '2026-11-20'); await item('pv-l2', 'pv-o2', 'pv-pack', 'pv-pack:d', 'Build Your Own Pack (3 Pack)', 1, packProps);
    await order('pv-o3', '#pv3', '2026-12-05'); await item('pv-l3', 'pv-o3', 'pv-pack', 'pv-pack:d', 'Build Your Own Pack (3 Pack)', 1, packProps);
    await order('pv-o4', '#pv4', '2026-11-05'); await item('pv-l4', 'pv-o4', 'pv-black', 'pv-black:m', 'PV Black boxer', 2, null);
    await order('pv-g1', '#pvg', '2026-10-31', 'influencer'); await item('pv-lg', 'pv-g1', 'pv-black', 'pv-black:m', 'PV Black boxer', 1, null);
    const st = await db.one("insert into courier_statements(courier, statement_date) values ('Accurate', '2026-11-03') returning id");
    await db.query("insert into courier_shipments(statement_id, order_name, order_id, status, fee, return_fee, date) values ($1, '#pvg', 'pv-g1', 'delivered', 6000, 0, '2026-11-03')", [st.id]);
    const rows = await switchPreview('2026-10-15', '2026-11-15', '2026-12-11');
    const pre = await packContext();
    const lastDay = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
    const real = async (month, switchDate) => (await pnl(`${month}-01`, `${month}-${String(lastDay(month)).padStart(2, '0')}`, { ...pre, switchDate })).cogs;
    const expected = [];
    for (const month of ['2026-10', '2026-11', '2026-12']) expected.push({ month, before: await real(month, '2026-10-15'), after: await real(month, '2026-11-15') });
    t.diagnostic(`switchPreview: ${JSON.stringify(rows)}`);
    t.diagnostic(`real monthly P&L: ${JSON.stringify(expected)}`);
    assert.deepEqual(rows, expected);
  });
});
