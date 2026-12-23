// Reports payloads: every endpoint the Reports page reads, on a fixed seeded dataset, must return the same values as
// before the Phase B UI change (tests/fixtures/reports-payloads.json was recorded before it). New fields may be added
// next to the old ones; no old value may change. The new direct-cost split must add up to the old combined line.
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pnlSteps } from '../src/pnlSteps.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-reports-payloads-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { seedReportsDataset, RANGE } = await import('./helpers/reports-dataset.js');

const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/reports-payloads.json', import.meta.url)));
let server, api, cur, sessionCookie = "";

before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie"); if (set) { cookie = set.split(";")[0]; sessionCookie = cookie; }
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  api = { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b) };
  await call('POST', '/auth/login', { email: 'owner@test.local', password: 'owner-password-123' });
  await seedReportsDataset(api);
  const q = `from=${RANGE.from}&to=${RANGE.to}`;
  cur = {
    pnl_june: (await api.get('/reports/pnl?from=2026-06-01&to=2026-06-30')).body,
    pnl_aug: (await api.get('/reports/pnl?from=2026-08-01&to=2026-08-31')).body,
    pnl_all: (await api.get(`/reports/pnl?${q}`)).body,
    monthly: (await api.get('/reports/monthly?year=2026')).body,
    sales: (await api.get(`/reports/sales?${q}`)).body,
    cohorts: (await api.get('/reports/cohorts?months=6')).body,
    fulfillment: (await api.get(`/reports/fulfillment?${q}`)).body,
    channels: (await api.get(`/reports/channels?${q}`)).body,
    cashflow: (await api.get('/reports/cashflow?year=2026')).body,
    shipping_profit: (await api.get(`/couriers/shipping-profit?${q}`)).body,
    forecast: await forecastOn('2026-12-12T12:00:00+02:00'),
    locks: (await api.get('/locks')).body,
    lock_check_june: (await api.get('/locks/2026-06/check')).body,
  };
  // The lock time is the wall clock at closing, not a report figure.
  for (const l of cur.locks.locks) delete l.locked_at;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// The forecast counts from today, so it is read with the clock set to the day the baseline was recorded.
async function forecastOn(instant) {
  mock.timers.enable({ apis: ['Date'], now: new Date(instant) });
  try { return (await api.get('/reports/forecast')).body; } finally { mock.timers.reset(); }
}

// Every key in the baseline must be present and equal now; arrays keep their length; new keys are allowed.
function diffs(a, b, p, out = []) {
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) { out.push(`${p} length`); return out; }
    a.forEach((x, i) => diffs(x, b[i], `${p}[${i}]`, out));
    return out;
  }
  if (a && typeof a === 'object') { for (const k of Object.keys(a)) diffs(a[k], b?.[k], `${p}.${k}`, out); return out; }
  if (a !== b) out.push(`${p}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  return out;
}

test('every report payload keeps every recorded value (the numbers did not change)', () => {
  for (const key of Object.keys(baseline)) {
    assert.deepEqual(diffs(baseline[key], cur[key], key), [], `${key} changed`);
  }
});

test('the direct-cost split adds up to the old combined line, to the piastre', () => {
  const p = cur.pnl_all.pnl;
  const split = p.direct_by_category;
  assert.ok(Array.isArray(split) && split.length >= 1, 'split present');
  assert.equal(split.reduce((s, x) => s + x.amount, 0), p.direct_costs);
  assert.deepEqual(split.map((x) => x.name).sort(), ['Courier & delivery', 'Packaging']);
});

test('the waterfall reconciles to net profit on the live payload, for each P&L range', () => {
  for (const pl of [cur.pnl_june, cur.pnl_aug, cur.pnl_all]) {
    const w = pnlSteps(pl.pnl);
    assert.equal(w.ok, true, `${pl.from} to ${pl.to}`);
    assert.equal(w.steps.at(-1).value, pl.pnl.net_profit);
  }
});

test('shipping profit is informational: it is not part of the P&L net profit', () => {
  const p = cur.pnl_all.pnl;
  const shipping = cur.shipping_profit.totals.profit;
  assert.equal(p.net_profit, p.gross_profit - p.opex, 'net profit does not move with shipping profit');
  assert.ok(Number.isInteger(shipping));
});

test('the August payload is the loss month (the Monthly and Cash flow charts have a negative bar)', () => {
  assert.ok(cur.pnl_aug.pnl.net_profit < 0);
});

// The Exports tab's files (CSV and JSON) must be byte-for-byte the same as before the change.
// tests/fixtures/reports-exports.json was recorded at HEAD d610b9f on the same dataset.
test('every Reports export (CSV and JSON) is byte-for-byte unchanged', async () => {
  const exp = JSON.parse(fs.readFileSync(new URL('./fixtures/reports-exports.json', import.meta.url)));
  const q = `from=${RANGE.from}&to=${RANGE.to}`;
  const jun = 'from=2026-06-01&to=2026-06-30';
  const paths = {
    'pnl-2026.csv': '/export/pnl?year=2026',
    'pnl-2026.json': '/export/pnl?year=2026&format=json',
    'transactions-all.csv': `/export/transactions?${q}`,
    'transactions-all.json': `/export/transactions?${q}&format=json`,
    'transactions-june.csv': `/export/transactions?${jun}`,
    'orders-all.csv': `/export/orders?${q}`,
    'orders-all.json': `/export/orders?${q}&format=json`,
  };
  for (const [name, p] of Object.entries(paths)) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${p}`, { headers: { 'X-IVY-Admin': '1', Cookie: sessionCookie } });
    assert.equal(res.status, 200, `${name} status`);
    assert.equal(await res.text(), exp[name], `${name} changed`);
  }
});
