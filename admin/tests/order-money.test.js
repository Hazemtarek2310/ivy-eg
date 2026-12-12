// Automatic order money: InstaPay orders into the InstaPay account; COD orders through the courier account
// (collected on delivery, delivery fee, transfer N working days later). Never twice, follows refunds and cancellations,
// leaves closed months alone, and courier statement imports do not record the same money again.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-order-money-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { addWorkingDays, govKey, feeFor, plannedRows, syncOrderMoney, DEFAULT_SETTINGS } = await import('../server/ordermoney.js');
const { accountBalances } = await import('../server/money.js');

let server, base, cookie = '';
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};

const S = { ...DEFAULT_SETTINGS, on: true, from: '2026-11-10T00:00:00Z', instapay_account_id: 2, courier_account_id: 3 };
const cod = (o = {}) => ({ id: 'c1', name: '#1', local_date: '2026-11-18', created_at: '2026-11-18T09:00:00Z', total: 110500, refunded: 0, purpose: 'sale',
  payment_method: 'Cash on Delivery (COD)', financial_status: 'pending', governorate: 'Cairo', fulfillment_status: 'fulfilled', fulfilled_at: '2026-11-18T12:00:00Z', delivered_at: '2026-11-19T10:00:00Z', ...o });

test('working days skip Friday and Saturday; governorates and fees', () => {
  assert.equal(addWorkingDays('2026-11-19', 3), '2026-11-24'); // Thursday -> Tuesday
  assert.equal(addWorkingDays('2026-11-22', 3), '2026-11-25'); // Sunday -> Wednesday
  assert.equal(addWorkingDays('2026-11-20', 1), '2026-11-22'); // Friday -> Sunday
  assert.deepEqual(['Cairo', 'Giza', 'Al Jizah', 'Alexandria', 'دمياط', 'Aswan'].map(govKey), ['cairo', 'giza', 'giza', 'alexandria', 'damietta', null]);
  assert.equal(feeFor('Giza', S), 7500);
  assert.equal(feeFor('Alexandria', S), 12000);
  assert.equal(feeFor('Aswan', S), null);
  assert.equal(feeFor('Aswan', { ...S, other_fee: 9000 }), 9000);
});

test('plannedRows: COD delivered -> collected, fee, and the transfer 3 working days later', () => {
  const before = plannedRows(cod(), S, '2026-11-23');
  assert.deepEqual(before.rows.map((r) => [r.part, r.date, r.amount]), [['cod', '2026-11-19', 110500], ['cod_fee', '2026-11-19', 7500]]);
  assert.deepEqual(before.holding, { delivered: '2026-11-19', expected: '2026-11-24', amount: 110500, fee: 7500 });
  const afterPay = plannedRows(cod(), S, '2026-11-24');
  assert.deepEqual(afterPay.rows.map((r) => [r.part, r.kind, r.date, r.amount, r.account_id, r.to_account_id ?? null]),
    [['cod', 'sale', '2026-11-19', 110500, 3, null], ['cod_fee', 'expense', '2026-11-19', 7500, 3, null], ['cod_payout', 'transfer', '2026-11-24', 103000, 3, 2]]);
  assert.equal(afterPay.holding, undefined);
  // unknown fee: no fee row, flagged, the whole amount is transferred
  const aswan = plannedRows(cod({ governorate: 'Aswan' }), S, '2026-12-01');
  assert.deepEqual(aswan.rows.map((r) => [r.part, r.amount]), [['cod', 110500], ['cod_payout', 110500]]);
  assert.equal(aswan.flag, 'no_fee');
  // not delivered yet, delivered before switch-on, a gift, switched off: nothing
  assert.deepEqual(plannedRows(cod({ delivered_at: null }), S, '2026-12-01').rows, []);
  assert.deepEqual(plannedRows(cod({ delivered_at: '2026-11-05T10:00:00Z' }), S, '2026-12-01').rows, []);
  assert.deepEqual(plannedRows(cod({ purpose: 'ugc' }), S, '2026-12-01').rows, []);
  assert.deepEqual(plannedRows(cod(), { ...S, on: false }, '2026-12-01').rows, []);
  // returned after handover: nothing collected
  assert.deepEqual(plannedRows(cod({ delivered_at: null, cancelled_at: '2026-11-20T10:00:00Z' }), S, '2026-12-01').rows, []);
});

test('plannedRows: InstaPay paid -> one sale into the InstaPay account; refunds lower it; cancelled or unpaid -> nothing', () => {
  const ip = (o = {}) => cod({ payment_method: 'InstaPay', financial_status: 'paid', delivered_at: null, fulfilled_at: null, fulfillment_status: null, ...o });
  assert.deepEqual(plannedRows(ip(), S, '2026-12-01').rows, [{ part: 'instapay', kind: 'sale', subtype: 'instapay', date: '2026-11-18', amount: 110500, account_id: 2 }]);
  assert.equal(plannedRows(ip({ financial_status: 'partially_refunded', refunded: 35000 }), S, '2026-12-01').rows[0].amount, 75500);
  assert.deepEqual(plannedRows(ip({ financial_status: 'pending' }), S, '2026-12-01').rows, []);
  assert.deepEqual(plannedRows(ip({ cancelled_at: '2026-11-18T10:00:00Z' }), S, '2026-12-01').rows, []);
  assert.deepEqual(plannedRows(ip({ created_at: '2026-11-01T10:00:00Z' }), S, '2026-12-01').rows, []); // before switch-on
  // a delivered InstaPay order is not COD: no courier rows
  assert.deepEqual(plannedRows(ip({ delivered_at: '2026-11-19T10:00:00Z', fulfilled_at: '2026-11-18T12:00:00Z', fulfillment_status: 'fulfilled' }), S, '2026-12-01').rows.map((r) => r.part), ['instapay']);
});

let instapay, courier;
const insertOrder = async (o) => {
  const row = { id: o.id, name: o.name, created_at: o.created_at, local_date: o.local_date, subtotal: o.total, total: o.total, refunded: 0, financial_status: o.financial_status, fulfillment_status: o.fulfillment_status ?? null,
    fulfilled_at: o.fulfilled_at ?? null, delivered_at: o.delivered_at ?? null, governorate: o.governorate, payment_method: o.payment_method, source: 'shopify', purpose: 'sale' };
  const cols = Object.keys(row);
  await db.query(`insert into orders(${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
};
const auto = () => db.rows("select reference, kind, date::text d, amount, account_id, to_account_id from transactions where reference like 'auto:%' and deleted_at is null order by reference");

test('switching on: needs both accounts, starts now, and records nothing from before', async () => {
  assert.equal((await call('POST', '/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  instapay = (await db.one("select id from accounts where kind = 'instapay'")).id;
  courier = (await db.one("select id from accounts where kind = 'courier'")).id;
  assert.equal((await call('PUT', '/order-money/settings', { on: true })).status, 400);
  await insertOrder(cod({ id: 'old', name: '#OLD', created_at: '2026-01-05T09:00:00Z', delivered_at: '2026-01-06T09:00:00Z' }));
  const r = await call('PUT', '/order-money/settings', { on: true, instapay_account_id: instapay, courier_account_id: courier });
  assert.equal(r.status, 200);
  assert.ok(Date.now() - Date.parse(r.body.settings.from) < 60_000);
  assert.deepEqual(await auto(), []);
});

test('sync: records each part once, follows refunds and cancellations, and balances add up', async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  await insertOrder(cod({ id: 'c1', name: '#C1', created_at: iso(now + 1000), delivered_at: iso(now + 2000), local_date: '2026-11-18' }));
  await insertOrder({ ...cod({ id: 'i1', name: '#I1', created_at: iso(now + 1000), local_date: '2026-11-18' }), payment_method: 'InstaPay', financial_status: 'paid', delivered_at: null, fulfilled_at: null, fulfillment_status: null });
  const far = '2099-01-01';
  const r1 = await syncOrderMoney({ today: far });
  assert.equal(r1.added, 4);
  const rows = await auto();
  assert.deepEqual(rows.map((x) => [x.reference, x.kind, Number(x.amount)]), [
    ['auto:c1:cod', 'sale', 110500], ['auto:c1:cod_fee', 'expense', 7500], ['auto:c1:cod_payout', 'transfer', 103000], ['auto:i1:instapay', 'sale', 110500]]);
  assert.equal((await syncOrderMoney({ today: far })).added, 0, 'a second run records nothing new');
  // balances: InstaPay got the InstaPay order and the courier transfer; the courier account is back to 0
  const accounts = await db.rows('select * from accounts');
  const tx = await db.rows('select * from transactions where deleted_at is null');
  const bal = Object.fromEntries(accountBalances(accounts, tx).map((a) => [a.id, a.balance]));
  assert.equal(bal[instapay], 110500 + 103000);
  assert.equal(bal[courier], 0);
  // a partial refund lowers the InstaPay sale; a cancelled order loses its rows
  await db.query("update orders set refunded = 35000, financial_status = 'partially_refunded' where id = 'i1'");
  await db.query("update orders set cancelled_at = now() where id = 'c1'");
  const r2 = await syncOrderMoney({ today: far });
  assert.deepEqual([r2.changed, r2.removed], [1, 3]);
  assert.deepEqual((await auto()).map((x) => [x.reference, Number(x.amount)]), [['auto:i1:instapay', 75500]]);
});

test('closed months are never changed; the page view is only a preview', async () => {
  await db.query("insert into period_locks(month) values ('2026-11') on conflict do nothing");
  await db.query("update orders set refunded = 0, financial_status = 'paid' where id = 'i1'");
  const r = await syncOrderMoney({ today: '2099-01-01' });
  assert.equal(r.skipped_closed, 1);
  assert.equal(Number((await auto())[0].amount), 75500, 'the November row stays as it was');
  await db.query("delete from period_locks where month = '2026-11'");
  const view = await call('GET', '/order-money');
  assert.equal(view.status, 200);
  assert.equal(view.body.status.changed, 1, 'the preview sees the change');
  assert.equal(Number((await auto())[0].amount), 75500, 'but reading did not write it');
});

test('a courier statement does not record the money of orders handled automatically', async () => {
  const now = Date.now();
  await insertOrder(cod({ id: 'c2', name: '#C2', created_at: new Date(now + 5000).toISOString(), delivered_at: new Date(now + 6000).toISOString() }));
  await syncOrderMoney({ today: '2099-01-01' });
  const csv = 'Order,Status,COD,Fee\n#C2,Delivered,1105,75\n#X9,Delivered,500,75\n';
  const r = await call('POST', '/courier/import', { csv, mapping: { order: 'Order', status: 'Status', cod_collected: 'COD', fee: 'Fee' }, courier: 'Accurate', statement_date: '2026-11-25', courier_account_id: courier });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.automatic, 1);
  assert.equal(r.body.collected, 50000, 'only the order without automatic rows (#X9) is recorded from the statement');
  assert.equal(r.body.fees, 7500);
});

test('automatic rows cannot be edited or deleted by hand', async () => {
  const t = await db.one("select id from transactions where reference like 'auto:%' and deleted_at is null limit 1");
  assert.equal((await call('PATCH', `/transactions/${t.id}`, { amount: '1' })).status, 400);
  assert.equal((await call('DELETE', `/transactions/${t.id}`)).status, 400);
});

test('two order-money runs at the same time post each order exactly once', async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  await insertOrder(cod({ id: 'race1', name: '#RACE1', created_at: iso(now + 9000), delivered_at: iso(now + 9500), local_date: '2026-11-18' }));
  await insertOrder(cod({ id: 'race2', name: '#RACE2', created_at: iso(now + 9000), delivered_at: iso(now + 9600), local_date: '2026-11-18' }));
  await Promise.all([syncOrderMoney({ today: '2099-01-01' }), syncOrderMoney({ today: '2099-01-01' }), syncOrderMoney({ today: '2099-01-01' })]);
  const dup = await db.rows("select reference, count(*)::int n from transactions where reference like 'auto:race%' and deleted_at is null group by reference");
  assert.equal(dup.length, 6, 'two orders x (cod, fee, payout)');
  assert.deepEqual(dup.filter((x) => x.n !== 1), [], 'no reference is posted twice');
});

test('the courier statement fee is what the automatic rows use (statement first, then the rate)', async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const day = new Date(now + 86400_000).toISOString().slice(0, 10); // a statement day after switch-on
  const st = await db.one("insert into courier_statements(courier, statement_date, payout) values ('Accurate', $1, 0) returning id", [day]);
  // Cairo rate is 75 EGP; the statement says 90 EGP: the statement wins.
  await insertOrder(cod({ id: 'sf1', name: '#SF1', created_at: iso(now + 9000), delivered_at: iso(now + 9700), local_date: '2026-11-18' }));
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, status, cod_collected, fee, return_fee, date) values ($1, '#SF1', 'sf1', 'delivered', 110500, 9000, 0, $2)", [st.id, day]);
  await syncOrderMoney({ today: '2099-01-01' });
  const rows = await db.rows("select reference, amount from transactions where reference like 'auto:sf1:%' and deleted_at is null order by reference");
  assert.deepEqual(rows.map((x) => [x.reference, Number(x.amount)]), [['auto:sf1:cod', 110500], ['auto:sf1:cod_fee', 9000], ['auto:sf1:cod_payout', 101500]]);
});

test('a blank statement fee is unknown: the rate decides; a typed 0 is a known free delivery', async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const day = new Date(now + 2 * 86400_000).toISOString().slice(0, 10);
  const st = await db.one("insert into courier_statements(courier, statement_date, payout) values ('Accurate', $1, 0) returning id", [day]);
  await insertOrder(cod({ id: 'sfb', name: '#SFB', created_at: iso(now + 9000), delivered_at: iso(now + 9800), local_date: '2026-11-18' }));
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, status, cod_collected, fee, return_fee, date) values ($1, '#SFB', 'sfb', 'delivered', 110500, NULL, NULL, $2)", [st.id, day]);
  await insertOrder(cod({ id: 'sfz', name: '#SFZ', created_at: iso(now + 9000), delivered_at: iso(now + 9900), local_date: '2026-11-18' }));
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, status, cod_collected, fee, return_fee, date) values ($1, '#SFZ', 'sfz', 'delivered', 110500, 0, 0, $2)", [st.id, day]);
  await syncOrderMoney({ today: '2099-01-01' });
  const rows = await db.rows("select reference, amount from transactions where reference like 'auto:sf%' and reference not like 'auto:sf1:%' and deleted_at is null order by reference");
  assert.deepEqual(rows.map((x) => [x.reference, Number(x.amount)]), [
    ['auto:sfb:cod', 110500], ['auto:sfb:cod_fee', 7500], ['auto:sfb:cod_payout', 103000],
    ['auto:sfz:cod', 110500], ['auto:sfz:cod_payout', 110500]]);
});
