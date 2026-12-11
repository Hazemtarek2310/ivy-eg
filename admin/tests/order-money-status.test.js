// Automatic order money status: the dashboard shows whether it is on, since when and the last run that worked; only real
// runs are logged; saving the settings screen (working days only) leaves the courier prices and in-use days alone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-order-money-status-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { syncOrderMoney, orderMoneySettings, saveOrderMoneySettings } = await import('../server/ordermoney.js');
const { cairoDate } = await import('../server/money.js');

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
const runs = async () => (await db.one("select count(*)::int n from sync_runs where integration = 'order_money'")).n;

test('dashboard: off and never run before the first switch-on', async () => {
  assert.equal((await call('POST', '/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const r = await call('GET', '/dashboard');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.order_money, { on: false, from: null, last_run_at: null });
  assert.equal(await runs(), 0);
});

test('a dry run and an off run write no sync_runs row', async () => {
  assert.deepEqual(await syncOrderMoney({ dry: true }), { added: 0, changed: 0, removed: 0, skipped_closed: 0, holding: [], flagged: [], off: true });
  await syncOrderMoney();
  assert.equal(await runs(), 0);
  assert.equal((await call('GET', '/order-money')).status, 200);
  assert.equal(await runs(), 0);
});

test('switching on logs one real run; the dashboard shows on, the Cairo day and the last run', async () => {
  const instapay = (await db.one("select id from accounts where kind = 'instapay'")).id;
  const courier = (await db.one("select id from accounts where kind = 'courier'")).id;
  const r = await call('PUT', '/order-money/settings', { on: true, instapay_account_id: instapay, courier_account_id: courier });
  assert.equal(r.status, 200);
  assert.equal(await runs(), 1);
  const om = (await call('GET', '/dashboard')).body.order_money;
  assert.equal(om.on, true);
  assert.match(om.from, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(om.from, cairoDate(r.body.settings.from), 'the Cairo day of the switch-on');
  assert.ok(om.last_run_at, 'last run is set');
  const last = await db.one("select ok, finished_at from sync_runs where integration = 'order_money' order by started_at desc limit 1");
  assert.equal(last.ok, true);
  assert.ok(last.finished_at);
});

test('a failed run is logged as not ok with its error, and does not count as the last run', async () => {
  const before = (await call('GET', '/dashboard')).body.order_money.last_run_at;
  const good = await orderMoneySettings();
  // Point the courier account at a missing id: the real run throws (ordermoney.js catch), so the row must record it.
  await saveOrderMoneySettings({ ...good, courier_account_id: 999999 });
  try {
    await assert.rejects(syncOrderMoney(), /Choose the InstaPay and courier accounts/);
  } finally {
    await saveOrderMoneySettings(good);
  }
  const failed = await db.one("select ok, error, finished_at from sync_runs where integration = 'order_money' order by started_at desc, id desc limit 1");
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Choose the InstaPay and courier accounts/);
  assert.ok(failed.finished_at);
  assert.equal((await call('GET', '/dashboard')).body.order_money.last_run_at, before, 'the failed run is not the last run');
});

test('saving the settings screen with working days only leaves courier prices and in-use days unchanged', async () => {
  const acc = (await db.one("select id from couriers where name = 'Accurate'")).id;
  await db.query("insert into courier_rates(courier_id, gov, delivery_fee, return_fee, effective_from) values ($1, 'cairo', 7500, null, '2026-06-01')", [acc]);
  const snap = async () => JSON.stringify([
    await db.rows('select courier_id, gov, delivery_fee, return_fee, effective_from from courier_rates order by courier_id, gov, effective_from'),
    await db.rows('select courier_id, from_date from courier_in_use order by from_date'),
  ]);
  const before = await snap();
  const r = await call('PUT', '/order-money/settings', { working_days: 4 });
  assert.equal(r.status, 200);
  assert.equal(r.body.settings.working_days, 4);
  assert.equal(await snap(), before);
});
