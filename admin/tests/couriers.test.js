// Couriers: governorates, dated prices per courier, the one fee function (spec C1-C2), and the Shopify fields it reads.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-couriers-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { setSetting } = await import('../server/settings.js');
const { bootstrap, createApp } = await import('../server/app.js');
const { govOf } = await import('../server/governorates.js');
const { loadCourierData, courierFor, orderFee, migrateCouriersOnce } = await import('../server/couriers.js');
const { govKey } = await import('../server/ordermoney.js');
const { copyOrderMoneyToCouriers } = await import('../server/couriers.js');
const { mapOrder } = await import('../server/integrations/shopify.js');

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/shopify.json', import.meta.url)));

// The live settings as they are before this version: Cairo at 80 EGP (a non-default value, so the copy is visible).
before(async () => {
  await connect({ memory: true });
  await setSetting('order_money', { on: false, fees: { cairo: 8000 } });
  await bootstrap({ log: () => {} });
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('govOf: names in English and Arabic, codes, and aliases; unknown text is null', () => {
  assert.equal(govOf('Cairo', null, new Map()), 'cairo');
  assert.equal(govOf('Cairo Governorate', null, new Map()), 'cairo');
  assert.equal(govOf('القاهرة', null, new Map()), 'cairo');
  assert.equal(govOf('محافظة القاهرة', null, new Map()), 'cairo');
  assert.equal(govOf('Giza', null, new Map()), 'giza');
  assert.equal(govOf('Al Jizah', null, new Map()), 'giza');
  assert.equal(govOf('الجيزة', null, new Map()), 'giza');
  assert.equal(govOf('Alexandria', null, new Map()), 'alexandria');
  assert.equal(govOf('الاسكندرية', null, new Map()), 'alexandria', 'plain alef spelling');
  assert.equal(govOf('الإسكندرية', null, new Map()), 'alexandria', 'hamza alef spelling');
  assert.equal(govOf('Kafr el-Sheikh', null, new Map()), 'kafr_el_sheikh');
  assert.equal(govOf('Aswan', null, new Map()), 'aswan');
  assert.equal(govOf('Narnia', null, new Map()), null);
  assert.equal(govOf('', null, new Map()), null);
  assert.equal(govOf('Cairo', 'EG-C', new Map()), 'cairo', 'code first');
  assert.equal(govOf('Something else', 'EG-GZ', new Map()), 'giza', 'the code wins over the text');
  assert.equal(govOf('Something else', 'GZ', new Map()), 'giza', 'Shopify codes without the EG- prefix');
  assert.equal(govOf('Masr el gedida', null, new Map([['masr gedida', 'cairo']])), 'cairo', 'alias');
  assert.equal(govOf('6th of October', null, new Map()), 'giza', 'Shopify extra province');
  assert.equal(govOf('Helwan', null, new Map()), 'cairo', 'Shopify extra province');
});

test('govOf covers every text the old govKey matched (same key)', () => {
  const old = ['Cairo', 'Giza', 'Al Jizah', 'Alexandria', 'دمياط', 'القاهرة', 'الجيزة', 'الإسكندرية', 'New Cairo', 'Cairo, Egypt',
    'Alexandria City', 'Alex', 'Giza Governorate', 'Jiza', 'الاسكندرية', 'دمياط الجديدة', 'القاهرة الجديدة', 'Damiet', 'Alexandria Governorate'];
  for (const t of old) {
    assert.ok(govKey(t), `the old regex matches ${t}`);
    assert.equal(govOf(t, null, new Map()), govKey(t), t);
  }
});

test('govOf: the old substring forms still map (last resort), ambiguity never falls back', () => {
  assert.equal(govOf('بالقاهرة', null, new Map()), 'cairo');
  assert.equal(govOf('بالاسكندرية', null, new Map()), 'alexandria');
  assert.equal(govOf('Alexandrian', null, new Map()), 'alexandria');
  assert.equal(govOf('Cairotown', null, new Map()), 'cairo');
  assert.equal(govOf('Cairo Giza', null, new Map()), null, 'two named: null, the fallback does not run');
});

test('govOf: a text naming two governorates is ambiguous and maps to null', () => {
  assert.equal(govOf('Cairo Giza', null, new Map()), null);
  assert.equal(govOf('Alexandria, Damietta', null, new Map()), null);
  assert.equal(govOf('Narnia', null, new Map()), null, 'nothing named');
});

const ACC = 1, BOS = 2;
const data = {
  couriers: [{ id: ACC, name: 'Accurate', active: true, cod_fee_bp: 0 }, { id: BOS, name: 'Bosta', active: true, cod_fee_bp: 100 }],
  inUse: [{ courier_id: ACC, from_date: '2000-01-01' }, { courier_id: BOS, from_date: '2026-12-05' }],
  rates: [
    { courier_id: ACC, gov: 'cairo', delivery_fee: 7500, return_fee: null, effective_from: '2000-01-01' },
    { courier_id: ACC, gov: 'alexandria', delivery_fee: 12000, return_fee: null, effective_from: '2000-01-01' },
    { courier_id: BOS, gov: 'cairo', delivery_fee: 6500, return_fee: null, effective_from: '2026-12-05' },
    { courier_id: BOS, gov: 'cairo', delivery_fee: 7000, return_fee: null, effective_from: '2026-12-20' },
    { courier_id: ACC, gov: 'other', delivery_fee: null, return_fee: null, effective_from: '2000-01-01' },
  ],
  aliases: new Map(),
};
const cairo = (o = {}) => ({ id: 'o1', name: '#1', local_date: '2026-12-09', governorate: 'Cairo', total: 110500, refunded: 0, fulfilled_at: '2026-12-09T15:00:00Z', ...o });

test('orderFee: Accurate Cairo delivered = 7500; no courier fee rows are invented', () => {
  const r = orderFee(cairo({ fulfilled_at: '2026-11-18T12:00:00Z', local_date: '2026-11-18' }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 7500, 'before the Bosta switch date');
  assert.equal(r.courier_id, ACC);
  assert.equal(r.gov, 'cairo');
  assert.equal(r.reason, 'rate');
});

test('orderFee: Bosta Cairo 6500 at 100 bp on 110500 = 7605 (cash-collection fee rounded half up)', () => {
  const r = orderFee(cairo({ parcel_courier: 'Bosta', handover: '2026-12-09' }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 6500 + 1105);
  assert.equal(r.delivery, 6500);
  assert.equal(r.cod, 1105);
  assert.equal(r.courier_id, BOS);
});

test('orderFee: a rate change on 2026-12-20 applies only to handover on or after that day', () => {
  const before = orderFee(cairo({ parcel_courier: 'Bosta', fulfilled_at: '2026-12-19T10:00:00Z' }), data, { outcome: 'delivered' });
  const on = orderFee(cairo({ parcel_courier: 'Bosta', fulfilled_at: '2026-12-20T10:00:00Z' }), data, { outcome: 'delivered' });
  assert.equal(before.delivery, 6500);
  assert.equal(on.delivery, 7000);
});

test('orderFee: returned with no return fee is unknown, never 0', () => {
  const r = orderFee(cairo(), data, { outcome: 'returned' });
  assert.equal(r.fee, null);
  assert.equal(r.reason, 'no_rate');
});

test('orderFee: a statement fee for the order wins over the rate', () => {
  const r = orderFee(cairo({ statement_fee: 9000 }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 9000);
  assert.equal(r.reason, 'statement');
});

test('orderFee: unknown governorate, unknown courier and no rate are reported, not guessed', () => {
  assert.equal(orderFee(cairo({ governorate: 'Narnia' }), data, { outcome: 'delivered' }).reason, 'no_gov', 'text that matches nothing');
  assert.equal(orderFee(cairo({ governorate: 'Aswan' }), data, { outcome: 'delivered' }).reason, 'no_rate', 'known governorate, no rate, no other row');
  assert.equal(orderFee(cairo({ governorate: null }), data, { outcome: 'delivered' }).reason, 'no_gov');
  const none = { ...data, inUse: [] };
  assert.deepEqual([orderFee(cairo(), none, { outcome: 'delivered' }).fee, orderFee(cairo(), none, { outcome: 'delivered' }).reason], [null, 'no_courier']);
});

test('courierFor: parcel, then statement courier, then the courier in use on the handover date', () => {
  assert.equal(courierFor(cairo({ parcel_courier: 'bosta' }), data), BOS, 'a Bosta parcel, name matched case-insensitively');
  assert.equal(courierFor(cairo({ statement_courier: 'Accurate' }), data), ACC, 'the statement courier');
  assert.equal(courierFor(cairo({ fulfilled_at: '2026-12-04T10:00:00Z' }), data), ACC, 'in use on the handover date: before the switch');
  assert.equal(courierFor(cairo({ fulfilled_at: '2026-12-05T10:00:00Z' }), data), BOS, 'in use from the switch date');
  assert.equal(courierFor(cairo({ fulfilled_at: null, local_date: '2026-12-06' }), data), BOS, 'no handover date: the order date decides');
});

test('migration copies the settings into the courier tables (Cairo at 80 EGP here)', async () => {
  const d = await loadCourierData(db);
  const acc = d.couriers.find((c) => c.name === 'Accurate');
  const bos = d.couriers.find((c) => c.name === 'Bosta');
  assert.ok(acc && bos);
  const rate = d.rates.find((r) => r.courier_id === acc.id && r.gov === 'cairo');
  assert.equal(Number(rate.delivery_fee), 8000);
  assert.equal(rate.effective_from, '2000-01-01');
  assert.equal(d.rates.find((r) => r.courier_id === acc.id && r.gov === 'alexandria').delivery_fee, 12000, 'the default is copied too');
  assert.equal(d.inUse.find((u) => u.courier_id === acc.id).from_date, '2000-01-01');
  assert.equal(d.inUse.some((u) => u.courier_id === bos.id), false, 'Bosta is not in use (no switch date)');
  assert.equal(bos.cod_fee_bp, 0);
  assert.equal(await migrateCouriersOnce(async () => ({})), false, 'runs once: the flag is set');
  // two instances at once: both calls finish, and the in-use row for a date is not duplicated
  const ss = { fees: { cairo: 8000 }, bosta: { from: '2026-12-05', fees: { cairo: 6500 }, cod_fee_bp: 100 } };
  await copyOrderMoneyToCouriers(ss, db);
  await copyOrderMoneyToCouriers(ss, db);
  const inUse = await db.rows("select from_date::text d from courier_in_use where from_date = '2026-12-05'");
  assert.equal(inUse.length, 1, 'copying again changes nothing duplicated');
  assert.equal(Number((await db.one("select delivery_fee from courier_rates r join couriers c on c.id = r.courier_id where c.name = 'Bosta' and r.gov = 'cairo' and r.effective_from = '2026-12-05'")).delivery_fee), 6500);
});

test('Shopify mapping reads the shipping paid after discounts and the province code', () => {
  const node = fixtures.orders.data.orders.nodes[0];
  const { order } = mapOrder(node);
  assert.equal(order.shipping, 10500, 'revenue keeps the shipping before discounts');
  assert.equal(order.shipping_paid, 9500, 'what the customer paid after shipping discounts');
  assert.equal(order.province_code, 'C');
  assert.equal(govOf(order.governorate, order.province_code, new Map()), 'cairo');
  const noField = mapOrder(fixtures.orders.data.orders.nodes[1]).order;
  assert.equal(noField.shipping_paid, null, 'no value from Shopify: null, not 0');
});


// ---- Shipping profit (spec C3) and the Couriers API (C4) ----
const couriers = await import('../server/couriers.js');
const { defaultWindow } = await import('../server/shipments.js');

test('shippingProfit: +30.00 (paid 10500, Accurate Cairo 7500)', () => {
  assert.deepEqual(couriers.shippingProfit({ shipping_paid: 10500 }, { fee: 7500 }, 'delivered'), { paid: 10500, cost: 7500, profit: 3000 });
});

test('shippingProfit: +28.95 (Bosta 6500 + 1% of 110500 = 7605, paid 10500)', () => {
  assert.equal(couriers.shippingProfit({ shipping_paid: 10500 }, { fee: 6500 + 1105 }, 'delivered').profit, 2895);
});

test('shippingProfit: −75.00 for free shipping (paid 0, Cairo Accurate)', () => {
  assert.equal(couriers.shippingProfit({ shipping_paid: 0 }, { fee: 7500 }, 'delivered').profit, -7500);
});

test('shippingProfit: −75.00 for a returned parcel with return fee 7500 (paid counts as 0)', () => {
  assert.deepEqual(couriers.shippingProfit({ shipping_paid: 10500 }, { fee: 7500 }, 'returned'), { paid: 0, cost: 7500, profit: -7500 });
});

test('shippingProfit: a null shipping_paid falls back to shipping; an unknown fee is unknown, never 0', () => {
  assert.equal(couriers.shippingProfit({ shipping_paid: null, shipping: 10500 }, { fee: 7500 }, 'delivered').profit, 3000);
  assert.deepEqual(couriers.shippingProfit({ shipping_paid: 10500 }, { fee: null }, 'delivered'), { unknown: true });
  assert.deepEqual(couriers.shippingProfit({ shipping_paid: 10500 }, { fee: null }, 'returned'), { unknown: true });
});

test('customersPay: the most common shipping paid per governorate over the last 60 days; ties go to the higher value', () => {
  const today = '2026-12-11';
  const o = (governorate, local_date, shipping_paid, shipping = 0) => ({ governorate, province_code: null, local_date, shipping_paid, shipping });
  const rows = [
    o('Cairo', '2026-12-01', 10500), o('Cairo', '2026-12-02', 10500), o('Cairo', '2026-12-03', 10500), o('Cairo', '2026-12-04', 0), o('Cairo', '2026-12-05', 0),
    o('Cairo', '2026-09-01', 2000), // older than 60 days: not counted
    o('Giza', '2026-12-01', 5000), o('Giza', '2026-12-02', 5000), o('Giza', '2026-12-03', 7500), o('Giza', '2026-12-04', 7500),
    o('Alexandria', '2026-12-01', null, 6000), // no shipping_paid: the shipping charge
    o('Narnia', '2026-12-01', 1000), // unknown governorate: no key
  ];
  const cp = couriers.customersPay(rows, new Map(), today);
  assert.equal(cp.cairo, 10500);
  assert.equal(cp.giza, 7500, 'a tie goes to the higher value');
  assert.equal(cp.alexandria, 6000);
  assert.equal(cp.narnia, undefined);
  assert.equal(defaultWindow(today).from, '2026-10-12');
});

// The API: real routes on the same in-memory database. Order money is off here, so rate changes only write the rows.
describe('Couriers API', () => {
  let server, base;
  const api = () => {
    let cookie = '';
    const call = async (method, url, body) => {
      const res = await fetch(base + url, {
        method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) },
        body: body == null ? undefined : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b) };
  };
  const owner = api();
  const put = (o) => {
    const row = { id: o.id, name: o.id, created_at: `${o.local_date}T08:00:00Z`, local_date: o.local_date, subtotal: 110500, total: 110500, shipping: o.shipping ?? 10500,
      shipping_paid: o.shipping_paid, governorate: o.governorate, fulfilled_at: o.fulfilled_at ?? null, fulfillment_status: o.fulfillment_status ?? null,
      delivered_at: o.delivered_at ?? null, shipment_status: o.shipment_status ?? null, shipment_status_at: o.shipment_status_at ?? null,
      financial_status: 'paid', source: 'shopify', purpose: 'sale', payment_method: o.payment_method ?? null };
    const cols = Object.keys(row);
    return db.query(`insert into orders(${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  };
  const idOf = async (name) => (await db.one('select id from couriers where name = $1', [name])).id;

  before(async () => {
    server = createApp().listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
    assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  });
  after(() => { server.close(); });

  test('the Couriers API needs a sign-in', async () => {
    const anon = await fetch(`${base}/couriers`, { headers: { 'X-IVY-Admin': '1' } });
    assert.equal(anon.status, 401);
  });

  test('rates: Accurate Cairo 75 (delivery) and 75 (return) from 2000; Bosta on from 5 Dec at 1% cash fee', async () => {
    const acc = await idOf('Accurate');
    const bos = await idOf('Bosta');
    assert.equal((await owner.put(`/couriers/${acc}/rates`, { gov: 'cairo', delivery_fee: 75, return_fee: 75, effective_from: '2000-01-01' })).status, 200);
    assert.equal((await owner.patch(`/couriers/${bos}`, { cod_fee_pct: 1 })).status, 200);
    assert.equal((await owner.post(`/couriers/${bos}/in-use`, { from_date: '2026-12-05' })).status, 200);
    assert.equal((await owner.put(`/couriers/${bos}/rates`, { gov: 'cairo', delivery_fee: 65, return_fee: null, effective_from: '2026-12-05' })).status, 200);
    const created = await owner.post('/couriers', { name: 'Test Courier', cod_fee_pct: 0 });
    assert.equal(created.status, 200);
    assert.equal(created.body.courier.name, 'Test Courier');
  });

  test('shipping profit for a range: totals, unknown excluded and counted, lost, with courier, overcharge', async () => {
    await put({ id: 'a-plus30', local_date: '2026-11-20', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-11-20T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2026-11-21T12:00:00Z' });
    await put({ id: 'b-bosta', local_date: '2026-12-09', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-12-09T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2026-12-10T10:00:00Z' });
    await put({ id: 'c-free', local_date: '2026-11-20', governorate: 'Cairo', shipping_paid: 0, fulfilled_at: '2026-11-20T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2026-11-21T12:00:00Z' });
    await put({ id: 'd-returned', local_date: '2026-11-20', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-11-20T10:00:00Z', fulfillment_status: 'fulfilled', shipment_status: 'not_delivered', shipment_status_at: '2026-11-22T10:00:00Z' });
    await put({ id: 'e-unknown', local_date: '2026-11-20', governorate: 'Atlantis', shipping_paid: 10500, fulfilled_at: '2026-11-20T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2026-11-21T12:00:00Z' });
    await put({ id: 'f-overcharge', local_date: '2026-11-20', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-11-20T10:00:00Z', fulfillment_status: 'fulfilled' });
    await put({ id: 'g-lost', local_date: '2026-11-20', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-11-20T10:00:00Z', fulfillment_status: 'fulfilled' });
    await put({ id: 'h-with-courier', local_date: '2026-12-10', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-12-10T10:00:00Z', fulfillment_status: 'fulfilled' });
    // the statement says 90 for f (the rate is 75): an overcharge; g is lost, the statement's return fee is 75
    const st1 = await db.one("insert into courier_statements(courier, statement_date) values ('Accurate', '2026-11-25') returning id");
    await db.query("insert into courier_shipments(statement_id, order_id, order_name, status, fee, return_fee) values ($1, 'f-overcharge', 'f-overcharge', 'delivered', 9000, 0)", [st1.id]);
    const st2 = await db.one("insert into courier_statements(courier, statement_date) values ('Accurate', '2026-11-26') returning id");
    await db.query("insert into courier_shipments(statement_id, order_id, order_name, status, fee, return_fee) values ($1, 'g-lost', 'g-lost', 'lost', 0, 7500)", [st2.id]);

    const r = await owner.get('/couriers/shipping-profit?from=2026-11-01&to=2026-12-31');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.totals, { delivered: 4, returned: 1, paid: 31500, cost: 46605, profit: -15105, unknown_orders: 1, unknown_paid: 10500 });
    assert.equal(r.body.lost, 1);
    assert.equal(r.body.with_courier, 1);
    assert.deepEqual(r.body.waiting.map((w) => [w.id, w.handed_over, w.gov, w.courier]), [['h-with-courier', '2026-12-10', 'cairo', 'Bosta']], 'still with the courier: listed, no profit');
    assert.equal('profit' in r.body.waiting[0], false);
    assert.equal(r.body.orders.find((o) => o.id === 'a-plus30').profit, 3000);
    assert.equal(r.body.orders.find((o) => o.id === 'b-bosta').profit, 2895);
    assert.equal(r.body.orders.find((o) => o.id === 'c-free').profit, -7500);
    assert.equal(r.body.orders.find((o) => o.id === 'd-returned').profit, -7500);
    const e = r.body.orders.find((o) => o.id === 'e-unknown');
    assert.equal(e.unknown, true, 'listed as unknown');
    assert.equal(e.reason, 'no_gov', 'with the reason');
    assert.equal(e.profit, null, 'and no sum');
    assert.deepEqual(r.body.overcharged.map((x) => [x.order.id, x.charged, x.agreed]), [['f-overcharge', 9000, 7500]]);
    const profits = r.body.orders.filter((o) => !o.unknown).map((o) => o.profit);
    assert.deepEqual(profits, [...profits].sort((a, b) => a - b), 'worst first');
  });

  test('rate PUT in a closed month is refused and nothing is saved', async () => {
    await db.query("insert into period_locks(month) values ('2026-09') on conflict do nothing");
    const acc = await idOf('Accurate');
    const r = await owner.put(`/couriers/${acc}/rates`, { gov: 'cairo', delivery_fee: 99, return_fee: null, effective_from: '2026-09-15' });
    assert.equal(r.status, 409);
    assert.equal(await db.one("select count(*)::int n from courier_rates where effective_from = '2026-09-15'").then((x) => x.n), 0);
  });

  test('GET /couriers: couriers, in-use, the rates grid, customers pay and unmatched governorates', async () => {
    const r = await owner.get('/couriers');
    assert.equal(r.status, 200);
    assert.ok(r.body.couriers.some((c) => c.name === 'Bosta' && c.cod_fee_pct === 1));
    assert.ok(r.body.in_use.some((u) => u.name === 'Bosta' && u.from_date === '2026-12-05'));
    const cairo = r.body.rates.find((g) => g.gov === 'cairo');
    assert.equal(cairo.en, 'Cairo');
    assert.ok(cairo.per_courier[String(await idOf('Accurate'))].history.length >= 1);
    assert.ok(r.body.rates.some((g) => g.gov === 'other'));
    assert.deepEqual(r.body.unmatched, [{ governorate: 'Atlantis', orders: 1 }]);
  });

  test('POST /governorate-aliases: the gov must be a known key or other', async () => {
    assert.equal((await owner.post('/governorate-aliases', { text: 'Atlantis', gov: 'narnia' })).status, 400);
    assert.equal((await owner.post('/governorate-aliases', { text: 'Atlantis', gov: 'other' })).status, 200);
    assert.equal(await db.one("select gov from governorate_aliases where text = 'Atlantis'").then((x) => x.gov), 'other');
  });
  test('by_gov: avg_paid and avg_cost over the known orders, rounded half up (R26)', async () => {
    await put({ id: 'i-avg-1', local_date: '2026-10-05', governorate: 'Cairo', shipping_paid: 10500, fulfilled_at: '2026-10-05T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2026-10-06T10:00:00Z' });
    await put({ id: 'i-avg-2', local_date: '2026-10-05', governorate: 'Cairo', shipping_paid: 0, fulfilled_at: '2026-10-05T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2026-10-06T10:00:00Z' });
    const r = await owner.get('/couriers/shipping-profit?from=2026-10-01&to=2026-10-31');
    const cairo = r.body.by_gov.find((g) => g.gov === 'cairo');
    assert.equal(cairo.orders, 2);
    assert.equal(cairo.avg_paid, 5250);
    assert.equal(cairo.avg_cost, 7500);
  });

  test('InstaPay delivered via Bosta: the delivery fee only, no cash-collection % (R25)', async () => {
    await put({ id: 'j-instapay', local_date: '2027-01-05', governorate: 'Cairo', payment_method: 'InstaPay', shipping_paid: 10500, fulfilled_at: '2027-01-05T10:00:00Z', fulfillment_status: 'fulfilled', delivered_at: '2027-01-06T10:00:00Z' });
    const r = await owner.get('/couriers/shipping-profit?from=2027-01-01&to=2027-01-31');
    const o = r.body.orders.find((x) => x.id === 'j-instapay');
    assert.equal(o.courier, 'Bosta');
    assert.equal(o.cost, 6500);
    assert.equal(o.profit, 4000);
  });

  test('rate PUT: a key left out keeps the value (or inherits the rate in force on a new row); only an explicit null clears it (R27a)', async () => {
    const acc = await idOf('Accurate');
    const url = `/couriers/${acc}/rates`;
    const rowOf = () => db.one("select delivery_fee, return_fee from courier_rates where courier_id = $1 and gov = 'cairo' and effective_from = '2027-02-01'", [acc]);
    assert.equal((await owner.put(url, { gov: 'cairo', return_fee: 80, effective_from: '2027-02-01' })).status, 200);
    let x = await rowOf();
    assert.equal(Number(x.delivery_fee), 7500, 'new dated row: delivery inherits the rate in force (75)');
    assert.equal(Number(x.return_fee), 8000);
    assert.equal((await owner.put(url, { gov: 'cairo', delivery_fee: 60, effective_from: '2027-02-01' })).status, 200);
    x = await rowOf();
    assert.equal(Number(x.delivery_fee), 6000);
    assert.equal(Number(x.return_fee), 8000, 'the existing row keeps the return fee left out of the body');
    assert.equal((await owner.put(url, { gov: 'cairo', delivery_fee: null, effective_from: '2027-02-01' })).status, 200);
    x = await rowOf();
    assert.equal(x.delivery_fee, null, 'an explicit null clears it');
    assert.equal(Number(x.return_fee), 8000);
  });
});

test('InstaPay (prepaid): the delivery fee only, no cash-collection %: Bosta 6500 on 110500 -> fee 6500, profit 4000 (R25)', () => {
  const r = orderFee(cairo({ parcel_courier: 'Bosta', handover: '2026-12-09', payment_method: 'InstaPay' }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 6500);
  assert.equal(r.cod, 0);
  assert.equal(couriers.shippingProfit({ shipping_paid: 10500 }, r, 'delivered').profit, 4000);
});
