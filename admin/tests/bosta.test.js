// Bosta: live parcel status through its webhook. Status only, read-only towards Bosta; COD money is still recorded by
// automatic order money (once), and Bosta's prices apply from the switch date. Payloads follow Bosta's documented
// webhook body (docs.bosta.co/docs/how-to/get-delivery-status-via-webhook).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-bosta-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { parcelGroup, normalizeEvent, secretOk } = await import('../server/integrations/bosta.js');
const { courierFee, plannedRows, syncOrderMoney, DEFAULT_SETTINGS } = await import('../server/ordermoney.js');
const { shipmentBoard } = await import('../server/shipments.js');

let server, base, cookie = '';
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = async (method, url, body, headers = {}) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body == null ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};
// Bosta itself: no session cookie, no X-IVY-Admin header, only its Authorization header.
const hook = async (body, auth) => {
  const res = await fetch(`${base}/couriers/bosta/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const T0 = Date.parse('2026-12-10T09:00:00Z');
const ev = (o) => ({ _id: 'x', trackingNumber: '48089608', state: 24, type: 'SEND', timeStamp: T0, businessReference: '#2001', numberOfAttempts: 0, isConfirmedDelivery: false, ...o });

test('status mapping by parcel type and state', () => {
  assert.equal(parcelGroup('SEND', 10, false), 'not_shipped');
  assert.equal(parcelGroup('SEND', 24, true), 'with_courier');
  assert.equal(parcelGroup('SEND', 41, true), 'with_courier');
  assert.equal(parcelGroup('SEND', 47, true), 'with_courier', 'an exception is still with the courier');
  assert.equal(parcelGroup('SEND', 45, true), 'delivered');
  assert.equal(parcelGroup('RTO', 46, true), 'returned');
  assert.equal(parcelGroup('SEND', 46, true), 'returned');
  assert.equal(parcelGroup('SEND', 100, true), 'lost');
  assert.equal(parcelGroup('SEND', 101, true), 'lost');
  assert.equal(parcelGroup('SEND', 49, false), 'not_shipped', 'cancelled before pickup was never shipped');
  assert.equal(parcelGroup('SEND', 49, true), 'with_courier', 'cancelled after pickup is on its way back');
  assert.equal(parcelGroup('CUSTOMER_RETURN_PICKUP', 46, true), 'customer_return_done');
  assert.equal(parcelGroup('EXCHANGE', 24, true), 'customer_return');
});

test('webhook body: cleaned, COD in piastres, bad bodies refused; secret check', () => {
  const e = normalizeEvent(ev({ state: 45, cod: 1105.5, trackingNumber: 48089608 }));
  assert.deepEqual([e.tracking, e.state, e.cod, e.event_at], ['48089608', 45, 110550, '2026-12-10T09:00:00.000Z']);
  assert.throws(() => normalizeEvent({ state: 45 }), /trackingNumber/);
  assert.throws(() => normalizeEvent({ trackingNumber: '1' }), /state/);
  assert.equal(secretOk('abc', 'abc'), true);
  assert.equal(secretOk('Bearer abc', 'abc'), true);
  assert.equal(secretOk('abd', 'abc'), false);
  assert.equal(secretOk(undefined, 'abc'), false);
  assert.equal(secretOk('abc', null), false);
});

let secret, courierAcc, instapayAcc;
const insertOrder = async (o) => {
  const row = { id: o.id, name: o.name, created_at: o.created_at, local_date: o.local_date, subtotal: o.total, total: o.total, refunded: 0, financial_status: 'pending',
    fulfillment_status: o.fulfillment_status ?? 'fulfilled', fulfilled_at: o.fulfilled_at ?? null, governorate: o.governorate ?? 'Cairo', payment_method: 'Cash on Delivery (COD)', source: 'shopify', purpose: 'sale', tracking_number: o.tracking_number ?? null };
  const cols = Object.keys(row);
  await db.query(`insert into orders(${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
};
const board = async () => Object.fromEntries((await shipmentBoard({ from: '2026-12-01', to: '2026-12-31', today: '2026-12-15' })).rows.map((r) => [r.name, r]));

test('setup: the webhook is closed until an owner sets it up, then needs the secret', async () => {
  assert.equal((await hook(ev({}), 'anything')).status, 404, 'not set up yet');
  assert.equal((await call('POST', '/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const r = await call('PUT', '/integrations/bosta', { action: 'connect' });
  assert.equal(r.status, 200);
  secret = r.body.webhook_secret;
  assert.ok(secret.length >= 24);
  assert.match(r.body.webhook_url, /\/api\/couriers\/bosta\/webhook$/);
  assert.equal((await hook(ev({}))).status, 401, 'no secret');
  assert.equal((await hook(ev({}), 'wrong-secret')).status, 401, 'forged secret');
  assert.equal((await hook({ state: 24 }, secret)).status, 400, 'bad body');
  const g = await call('GET', '/integrations/bosta');
  assert.equal(g.body.connected, true); assert.equal(g.body.webhook_secret, secret); assert.equal(g.body.parcels, 0);
  courierAcc = (await db.one("select id from accounts where kind = 'courier'")).id;
  instapayAcc = (await db.one("select id from accounts where kind = 'instapay'")).id;
});

test('a parcel that arrives before its order is matched after the next Shopify sync step', async () => {
  assert.equal((await hook(ev({ state: 24 }), secret)).status, 200);
  let p = await db.one('select * from courier_parcels where tracking = $1', ['48089608']);
  assert.equal(p.order_id, null);
  await insertOrder({ id: 'gid://shopify/Order/2001', name: '#2001', created_at: '2026-12-09T08:00:00Z', local_date: '2026-12-09', total: 110500, fulfilled_at: '2026-12-09T15:00:00Z' });
  const { matchParcels } = await import('../server/integrations/bosta.js');
  assert.equal(await matchParcels(), 1);
  p = await db.one('select * from courier_parcels where tracking = $1', ['48089608']);
  assert.equal(p.order_id, 'gid://shopify/Order/2001');
  assert.equal((await board())['#2001'].group, 'with_courier');
});

test('events: exception shown with its reason; duplicates and older events change nothing; delivered wins', async () => {
  assert.equal((await hook(ev({ state: 47, exceptionCode: 7, exceptionReason: 'Customer not answering', numberOfAttempts: 1, timeStamp: T0 + 3600e3 }), secret)).body.saved, true);
  let row = (await board())['#2001'];
  assert.equal(row.group, 'with_courier'); assert.equal(row.problem, 'Customer not answering'); assert.equal(row.attempts, 1);
  assert.equal((await hook(ev({ state: 47, exceptionCode: 7, numberOfAttempts: 1, timeStamp: T0 + 3600e3 }), secret)).body.saved, false, 'the same event again');
  assert.equal((await hook(ev({ state: 45, cod: 1105, timeStamp: T0 + 26 * 3600e3 }), secret)).body.saved, true);
  assert.equal((await hook(ev({ state: 41, timeStamp: T0 + 20 * 3600e3 }), secret)).body.saved, false, 'an older event arriving late');
  row = (await board())['#2001'];
  assert.equal(row.group, 'delivered'); assert.equal(row.problem, null);
  const p = await db.one('select * from courier_parcels where tracking = $1', ['48089608']);
  assert.equal(Number(p.cod), 110500); assert.equal(p.state_code, 45);
});

test("a customer's return parcel does not undo the delivery", async () => {
  assert.equal((await hook(ev({ trackingNumber: '55500011', type: 'CUSTOMER_RETURN_PICKUP', state: 23, timeStamp: T0 + 72 * 3600e3 }), secret)).status, 200);
  assert.equal((await hook(ev({ trackingNumber: '55500011', type: 'CUSTOMER_RETURN_PICKUP', state: 46, timeStamp: T0 + 96 * 3600e3 }), secret)).status, 200);
  assert.equal((await board())['#2001'].group, 'delivered');
  const g = await call('GET', '/integrations/bosta');
  assert.equal(g.body.parcels, 2);
  assert.ok(g.body.recent.some((x) => x.grp === 'customer_return_done' && x.order_name === '#2001'));
});

test('lost parcels: their own group, never counted as delivered or returned', async () => {
  await insertOrder({ id: 'gid://shopify/Order/2002', name: '#2002', created_at: '2026-12-09T08:00:00Z', local_date: '2026-12-09', total: 50000, fulfilled_at: '2026-12-09T15:00:00Z', tracking_number: '777' });
  assert.equal((await hook(ev({ trackingNumber: '777', businessReference: null, state: 24 }), secret)).status, 200);
  assert.equal((await hook(ev({ trackingNumber: '777', businessReference: null, state: 100, timeStamp: T0 + 5e6 }), secret)).status, 200);
  const p = await db.one('select * from courier_parcels where tracking = $1', ['777']);
  assert.equal(p.order_id, 'gid://shopify/Order/2002', 'matched by tracking number');
  assert.equal(p.grp, 'lost');
  const row = (await board())['#2002'];
  assert.equal(row.group, 'with_courier'); assert.equal(row.courier_status, 'lost');
  assert.equal((await call('GET', '/integrations/bosta')).body.lost, 1);
});

test('Bosta prices apply from the switch date only; unknown price is flagged, never guessed', () => {
  const S = { ...DEFAULT_SETTINGS, bosta: { from: '2026-12-05', fees: { cairo: 6500, giza: 6500 }, other_fee: null, cod_fee_bp: 100 } };
  assert.equal(courierFee('Cairo', S, 110500, '2026-12-04'), 7500, 'before the switch: Accurate');
  assert.equal(courierFee('Cairo', S, 110500, '2026-12-05'), 6500 + 1105, 'from the switch: Bosta + 1% of the cash');
  assert.equal(courierFee('Alexandria', S, 110500, '2026-12-06'), null, 'no Bosta price for Alexandria yet');
  assert.equal(courierFee('Alexandria', { ...S, bosta: { from: null } }, 110500, '2026-12-06'), 12000, 'no switch date: nothing changes');
});

test('COD is recorded once: Bosta delivered -> automatic order money; a later statement for the same order adds no money', async () => {
  // Switched on before the delivery; Bosta from 5 Dec at 65 EGP Cairo + 1%.
  const r = await call('PUT', '/order-money/settings', { on: true, instapay_account_id: instapayAcc, courier_account_id: courierAcc, bosta: { from: '2026-12-05', fees: { cairo: '65', giza: '65' }, cod_fee_pct: '1' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.settings.bosta, { from: '2026-12-05', fees: { cairo: 6500, giza: 6500, alexandria: null, damietta: null }, other_fee: null, cod_fee_bp: 100 });
  await db.query("update settings set value = jsonb_set(value, '{from}', '\"2026-12-01T00:00:00Z\"') where key = 'order_money'");
  await syncOrderMoney({ today: '2099-01-01' });
  const rows = await db.rows("select reference, amount from transactions where reference like 'auto:gid://shopify/Order/2001:%' and deleted_at is null order by reference");
  assert.deepEqual(rows.map((x) => [x.reference.split(':').at(-1), Number(x.amount)]), [['cod', 110500], ['cod_fee', 6500 + 1105], ['cod_payout', 110500 - 7605]]);
  await syncOrderMoney({ today: '2099-01-01' });
  assert.equal((await db.rows("select 1 from transactions where reference like 'auto:gid://shopify/Order/2001:%' and deleted_at is null")).length, 3, 'a second run adds nothing');
  // A Bosta statement for the same order: status only, no COD again.
  const csv = 'Order No,Status,Collected,Fees\n2001,Delivered,1105,76.05\n';
  const pv = await call('POST', '/courier/preview', { csv });
  const imp = await call('POST', '/courier/import', { csv, mapping: pv.body.mapping, courier: 'Bosta', statement_date: '2026-12-12', courier_account_id: courierAcc });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  assert.equal(imp.body.automatic, 1);
  const cod = await db.rows("select amount from transactions where subtype = 'cod' and deleted_at is null");
  assert.deepEqual(cod.map((x) => Number(x.amount)), [110500], 'the cash is counted once');
});

test('with order money off, a delivered parcel records no money at all', () => {
  const S = { ...DEFAULT_SETTINGS, on: false };
  const o = { id: 'z', name: '#Z', local_date: '2026-12-09', created_at: '2026-12-09T08:00:00Z', total: 50000, refunded: 0, purpose: 'sale', payment_method: 'COD', financial_status: 'pending',
    governorate: 'Cairo', fulfillment_status: 'fulfilled', fulfilled_at: '2026-12-09T15:00:00Z', statement_date: '2026-12-10', statement_status: 'delivered', courier_at: '2026-12-10T12:00:00Z' };
  assert.deepEqual(plannedRows(o, S, '2099-01-01').rows, []);
});

test('two first events for a new parcel at the same moment: the newer one is kept', async () => {
  const older = ev({ trackingNumber: '880', businessReference: null, state: 41, timeStamp: T0 + 1e7 });
  const newer = ev({ trackingNumber: '880', businessReference: null, state: 45, timeStamp: T0 + 2e7 });
  await Promise.all([hook(newer, secret), hook(older, secret), hook(newer, secret)]);
  const p = await db.one('select state_code from courier_parcels where tracking = $1', ['880']);
  assert.equal(p.state_code, 45);
  const big = await fetch(`${base}/couriers/bosta/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: secret }, body: JSON.stringify({ ...newer, junk: 'x'.repeat(70 * 1024) }) });
  assert.equal(big.status, 413, 'bodies over 64 KB are refused');
});

test('disconnect closes the webhook again', async () => {
  assert.equal((await call('PUT', '/integrations/bosta', { action: 'new_secret' })).status, 200);
  assert.equal((await hook(ev({ timeStamp: T0 + 9e8 }), secret)).status, 401, 'the old secret stops working');
  assert.equal((await call('PUT', '/integrations/bosta', { action: 'disconnect' })).status, 200);
  assert.equal((await hook(ev({ timeStamp: T0 + 9e8 }), secret)).status, 404);
});
