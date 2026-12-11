// API tests for wave 2: month close, backup & restore, factory payables, restock, supplies,
// cash flow & forecast, targets, daily summary, customer notes, search, sales breakdowns.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-admin-features-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { generateRecurring } = await import('../server/routes/money.js');
const { cairoDate } = await import('../server/money.js');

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
  const call = async (method, url, body, { raw = false } = {}) => {
    const isForm = body instanceof FormData;
    const res = await fetch(base + url, {
      method, headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) },
      body: body == null ? undefined : isForm ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    if (raw) return res;
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { get: (u, o) => call('GET', u, null, o), post: (u, b, o) => call('POST', u, b, o), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u, b) => call('DELETE', u, b), raw: call };
}
const owner = client();
const u = {};
let partners, accounts, cats, bank, courier;
const today = cairoDate();
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const expense = (date, amount, extra = {}) => owner.post('/transactions', { kind: 'expense', date, amount, category_id: cats.find((c) => c.pnl_type === 'opex').id, account_id: bank.id, description: `exp ${date}`, ...extra });

test('setup: sign in, users for each role, sample data', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  partners = (await owner.get('/partners')).body.partners;
  accounts = (await owner.get('/accounts')).body.accounts;
  cats = (await owner.get('/categories')).body.categories;
  bank = accounts.find((a) => a.kind === 'bank'); courier = accounts.find((a) => a.kind === 'courier');
  for (const role of ['partner', 'staff', 'viewer']) {
    const r = await owner.post('/users', { email: `${role}@test.local`, name: role, role, partner_id: role === 'partner' ? partners[1].id : null });
    const c = client(); assert.equal((await c.post('/auth/login', { email: `${role}@test.local`, password: r.body.temporary_password })).status, 200); u[role] = c;
  }
  assert.equal((await owner.post('/sample', { action: 'load' })).status, 200);
});

// ---------------- Month close ----------------
test('month close: refused while an expense is pending; closing stores a P&L snapshot', async () => {
  await owner.put('/settings', { approval_threshold: '5000' });
  const big = await expense('2026-09-10', '6000');
  assert.equal(big.body.status, 'pending');
  const chk = await owner.get('/locks/2026-09/check');
  assert.equal(chk.body.can_close, false);
  const refused = await owner.post('/locks', { month: '2026-09' });
  assert.equal(refused.status, 400); assert.match(refused.body.error, /waiting for approval/);
  assert.equal((await u.partner.post(`/transactions/${big.body.id}/approve`, { decision: 'approved' })).status, 200);
  await owner.put('/settings', { approval_threshold: '' });
  assert.equal((await u.staff.post('/locks', { month: '2026-09' })).status, 403, 'staff cannot close');
  const ok = await u.partner.post('/locks', { month: '2026-09' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const locks = (await owner.get('/locks')).body.locks;
  assert.equal(locks[0].month, '2026-09');
  assert.equal(typeof locks[0].snapshot.net_profit, 'number');
  assert.equal(locks[0].current_net_profit, locks[0].snapshot.net_profit, 'unchanged right after closing');
});

test('month close: every write path into a closed month is refused with 409', async () => {
  const inSep = (await owner.get('/transactions?from=2026-09-01&to=2026-09-30&kind=expense')).body.transactions[0];
  const oct = await expense('2026-10-03', '100');
  const fd = () => { const f = new FormData(); f.append('files', new Blob([Buffer.from('%PDF-1.4\n')], { type: 'application/pdf' }), 'r.pdf'); return f; };
  const checks = {
    'create in closed month': await expense('2026-09-15', '100'),
    'edit a closed-month expense': await owner.patch(`/transactions/${inSep.id}`, { amount: '1' }),
    'move an open expense into the closed month': await owner.patch(`/transactions/${oct.body.id}`, { date: '2026-09-20' }),
    'delete a closed-month expense': await owner.del(`/transactions/${inSep.id}`),
    'attach a receipt in a closed month': await owner.post(`/transactions/${inSep.id}/attachments`, fd()),
    'settle up dated in the closed month': await owner.post('/settle-up', { date: '2026-09-30', transfers: [{ from_partner_id: partners[1].id, to_partner_id: partners[0].id, amount: 100 }] }),
    'profit distribution dated in the closed month': await owner.post('/distributions', { date: '2026-09-30', amount: '300', account_id: bank.id }),
    'courier statement dated in the closed month': await owner.post('/courier/import', { csv: 'Order,Collected\n5001,100\n', mapping: { order: 'Order', cod_collected: 'Collected' }, courier: 'Accurate', statement_date: '2026-09-28', courier_account_id: courier.id }),
    'share change effective inside the closed month': await owner.post('/share-plans', { effective_from: '2026-09-15', items: partners.map((p) => ({ partner_id: p.id, percent: 33.33 })) }),
    'share change effective before the closed month': await owner.post('/share-plans', { effective_from: '2026-08-01', items: partners.map((p) => ({ partner_id: p.id, percent: 33.33 })) }),
    'product cost from before the closed month': await owner.post('/products/sample:black-essential/costs', { effective_from: '2026-08-01', unit_cost: '99' }),
  };
  for (const [what, res] of Object.entries(checks)) { assert.equal(res.status, 409, `${what}: ${JSON.stringify(res.body)}`); assert.match(res.body.error, /September 2026/, what); }
  // approving: a pending expense that ended up in the closed month
  const pend = await db.one(`insert into transactions(kind, date, amount, category_id, account_id, status, created_by) values ('expense','2026-09-12',500,$1,$2,'pending',1) returning id`, [cats[0].id, bank.id]);
  assert.equal((await u.partner.post(`/transactions/${pend.id}/approve`, { decision: 'approved' })).status, 409);
  // excluding an order from a closed month
  const sepOrder = await db.one("select id from orders where local_date between '2026-09-01' and '2026-09-30' limit 1");
  if (sepOrder) assert.equal((await owner.patch(`/orders/${encodeURIComponent(sepOrder.id)}`, { excluded: true })).status, 409);
  // still allowed: changes after the closed month
  assert.equal((await owner.post('/products/sample:black-essential/costs', { effective_from: '2026-10-01', unit_cost: '140' })).status, 200);
  const later = await owner.post('/share-plans', { effective_from: '2026-10-01', items: partners.map((p) => ({ partner_id: p.id, percent: 33.33 })) });
  assert.equal(later.status, 200);
  assert.equal((await owner.del(`/share-plans/${later.body.id}`)).status, 200);
});

test('month close: recurring generation skips the closed month instead of writing into it', async () => {
  const r = await owner.post('/recurring', { description: 'Shopify plan', category_id: cats[0].id, amount: '1200', day_of_month: 5, account_id: bank.id, start_month: '2026-09' });
  assert.equal(r.status, 200);
  await generateRecurring(today);
  const rows = (await owner.get('/transactions?kind=expense&q=Shopify plan')).body.transactions.map((t) => t.date).sort();
  assert.ok(!rows.some((d) => d.startsWith('2026-09')), rows.join(','));
  assert.ok(rows.includes('2026-10-05'));
});

test('month close: only an owner can reopen; after reopening the month accepts changes', async () => {
  assert.equal((await u.partner.del('/locks/2026-09')).status, 403);
  assert.equal((await owner.del('/locks/2026-09', { reason: 'late receipt' })).status, 200);
  assert.equal((await expense('2026-09-15', '100')).status, 200);
  const audit = (await owner.get(`/audit?from=${today}&to=${today}`)).body.log.map((a) => a.action);
  assert.ok(audit.includes('close_month') && audit.includes('reopen_month'));
});

// ---------------- Factory payables ----------------
let batchId;
test('factory payables: paid = approved payments linked to the batch; pending ones are not counted', async () => {
  const b = await owner.post('/batches', { supplier: 'Nile Factory', product_id: 'sample:white-essential', quantity: 100, unit_cost: '150', ordered_at: today, status: 'in_production' });
  assert.equal(b.status, 200); batchId = b.body.id;
  const prod = cats.find((c) => c.pnl_type === 'inventory').id;
  assert.equal((await owner.post('/transactions', { kind: 'expense', date: today, amount: '5000', category_id: prod, account_id: bank.id, batch_id: batchId, description: 'Deposit' })).status, 200);
  assert.equal((await owner.post('/transactions', { kind: 'expense', date: today, amount: '1000', category_id: prod, partner_id: partners[2].id, batch_id: batchId, description: 'Partner paid part' })).status, 200);
  assert.equal((await u.staff.post('/transactions', { kind: 'expense', date: today, amount: '2000', category_id: prod, account_id: bank.id, batch_id: batchId, description: 'staff, pending' })).body.status, 'pending');
  const list = (await owner.get('/batches')).body;
  const x = list.batches.find((y) => y.id === batchId);
  assert.deepEqual([x.total, x.paid, x.pending_payments, x.owed], [1500000, 600000, 200000, 900000]);
  // Supplier owed counts the cost lines' own payments only (R8). The 600000 paid without a line shows at round level.
  assert.equal(list.suppliers.find((s) => s.supplier === 'Nile Factory').owed, 1500000);
  const staffView = (await u.staff.get('/batches')).body;
  assert.equal(staffView.batches.find((y) => y.id === batchId).paid, undefined, 'staff do not see payments');
  assert.equal(staffView.suppliers, null);
  assert.equal((await owner.post('/transactions', { kind: 'expense', date: today, amount: '1', category_id: prod, account_id: bank.id, batch_id: 999999 })).status, 400);
  const cancelled = await owner.patch(`/batches/${batchId}`, { status: 'cancelled' });
  assert.equal(cancelled.status, 200);
  assert.equal((await owner.get('/batches')).body.batches.find((y) => y.id === batchId).owed, 0);
  await owner.patch(`/batches/${batchId}`, { status: 'in_production' });
});

test('forecast counts what the factory is still owed and upcoming recurring costs', async () => {
  const f = (await owner.get('/reports/forecast')).body;
  const owed = (await owner.get('/batches')).body.owed_total;
  assert.equal(f.factory_owed, owed);
  const h30 = f.horizons[0];
  assert.equal(h30.known, f.cash + f.courier_held + f.pending_cod - h30.recurring - f.factory_owed);
  assert.ok(f.horizons[2].recurring >= h30.recurring);
  assert.equal((await u.staff.get('/reports/forecast')).status, 403);
});

// ---------------- Restock ----------------
test('restock: a batch split by size adds incoming to that size and lowers its suggestion', async () => {
  const before = (await owner.get('/restock?lead=21&cover=30')).body.products.find((p) => p.product_id === 'sample:white-essential');
  const m = before.sizes.find((s) => s.size === 'M');
  const b = await owner.post('/batches', { supplier: 'Nile Factory', product_id: 'sample:white-essential', unit_cost: '140', status: 'ordered', items: [{ variant_id: 'sample:white-essential:M', quantity: 7 }, { variant_id: 'sample:white-essential:L', quantity: 3 }] });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.quantity, 10, 'quantity = sum of sizes');
  const after = (await owner.get('/restock?lead=21&cover=30')).body.products.find((p) => p.product_id === 'sample:white-essential');
  const m2 = after.sizes.find((s) => s.size === 'M');
  assert.equal(m2.incoming - m.incoming, 7);
  assert.equal(m2.suggest, Math.max(0, m2.target - Math.max(0, m2.stock) - m2.incoming));
  assert.equal(after.incoming_unsplit, before.incoming_unsplit, 'split batch is not double counted at product level');
  assert.equal((await owner.post('/batches', { supplier: 'x', product_id: 'sample:white-essential', unit_cost: '1', items: [{ variant_id: 'sample:candy-pink:M', quantity: 2 }] })).status, 400, 'size from another product refused');
});

// ---------------- Supplies ----------------
test('supplies: estimated stock = count + received − orders since the count; low ones raise an alert', async () => {
  const since = addDays(today, -10);
  const s = await owner.post('/supplies', { name: 'Mailer box', per_order: 1, unit_cost: '9', low_at: 1000, stock: 400, date: since });
  assert.equal(s.status, 200);
  const orders = (await db.one("select count(*)::int n from orders where local_date > $1 and local_date <= $2 and not test and not excluded and cancelled_at is null", [since, today])).n;
  let row = (await owner.get('/supplies')).body.supplies.find((x) => x.id === s.body.id);
  assert.equal(row.estimated, 400 - orders);
  assert.equal((await owner.post(`/supplies/${s.body.id}/moves`, { kind: 'in', quantity: 50, date: today })).status, 200);
  row = (await owner.get('/supplies')).body.supplies.find((x) => x.id === s.body.id);
  assert.equal(row.estimated, 450 - orders);
  assert.equal(row.low, true);
  const dash = (await owner.get('/dashboard')).body;
  assert.ok(dash.alerts.some((a) => a.type === 'supplies' && a.items.some((i) => i.startsWith('Mailer box'))));
  // a new count resets the estimate
  assert.equal((await owner.post(`/supplies/${s.body.id}/moves`, { kind: 'count', quantity: 120, date: today })).status, 200);
  assert.equal((await owner.get('/supplies')).body.supplies.find((x) => x.id === s.body.id).estimated, 120);
  assert.equal((await u.viewer.post('/supplies', { name: 'nope' })).status, 403);
});

// ---------------- Cash flow ----------------
test('cash flow: this month closes at the total of all account balances', async () => {
  const year = Number(today.slice(0, 4));
  const cf = (await owner.get(`/reports/cashflow?year=${year}`)).body.months;
  const cur = cf.find((m) => m.month === today.slice(0, 7));
  const accts = (await owner.get('/accounts')).body.accounts;
  assert.equal(cur.closing, accts.reduce((s, a) => s + a.balance, 0));
  for (const m of cf) assert.equal(m.closing, m.opening + m.net);
});

// ---------------- Targets ----------------
test('targets: progress uses the month-to-date P&L and projects a full month', async () => {
  const month = today.slice(0, 7);
  const t = await owner.put(`/targets/${month}`, { revenue: '100000', orders: 120, net_profit: '20000', ad_spend: '15000' });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const pnl = (await owner.get(`/reports/pnl?from=${month}-01&to=${today}`)).body.pnl;
  const rev = t.body.metrics.find((m) => m.key === 'revenue');
  assert.equal(rev.actual, pnl.revenue);
  assert.equal(rev.target, 10000000);
  assert.equal(rev.projected, Math.round((pnl.revenue / t.body.elapsed) * t.body.days));
  assert.equal((await u.staff.put(`/targets/${month}`, { revenue: '1' })).status, 403);
  assert.equal((await owner.get('/targets?month=2031-01')).body.elapsed, 0);
});

// ---------------- Daily summary ----------------
test('daily summary: text for WhatsApp, profit hidden from staff', async () => {
  const d = (await owner.get(`/digest?date=${addDays(today, -1)}`)).body;
  assert.match(d.text, /Orders: \d+/); assert.match(d.text, /Net profit/);
  const pnl = (await owner.get(`/reports/pnl?from=${d.date}&to=${d.date}`)).body.pnl;
  assert.equal(d.orders, pnl.orders);
  assert.equal((await u.staff.get('/digest')).status, 403, 'staff have no dashboard access');
  const v = (await u.viewer.get('/digest')).body;
  assert.ok(v.text.includes('Net profit'));
});

// ---------------- Customers ----------------
test('customer detail and notes: block a COD-risk customer, flag shows on their orders', async () => {
  const list = (await owner.get('/customers')).body.customers;
  const c = list[0];
  const d = await owner.get(`/customers/${encodeURIComponent(c.id)}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.stats.orders, c.orders);
  assert.equal((await u.staff.patch(`/customers/${encodeURIComponent(c.id)}`, { blocked: true })).status, 403);
  const p = await owner.patch(`/customers/${encodeURIComponent(c.id)}`, { note: 'Refused twice', blocked: true, tags: ['vip', 'vip', 'cod-risk'] });
  assert.deepEqual(p.body.tags, ['vip', 'cod-risk']);
  assert.equal((await owner.get('/customers')).body.customers.find((x) => x.id === c.id).blocked, true);
  const orders = (await owner.get('/orders')).body.orders.filter((o) => o.customer_id === c.id);
  assert.ok(orders.length && orders.every((o) => o.customer_blocked));
  assert.equal((await owner.get('/customers/nobody')).status, 404);
});

// ---------------- Search ----------------
test('search: finds orders and customers; staff never see partner money in results', async () => {
  const r = (await owner.get('/search?q=5001')).body.results;
  assert.ok(r.some((x) => x.type === 'order' && x.title.startsWith('#5001')));
  await owner.post('/transactions', { kind: 'capital_in', date: today, amount: '700', partner_id: partners[0].id, account_id: bank.id, description: 'Zebra capital' });
  assert.ok((await owner.get('/search?q=Zebra')).body.results.some((x) => x.type === 'money'));
  assert.equal((await u.staff.get('/search?q=Zebra')).body.results.length, 0);
  assert.deepEqual((await owner.get('/search?q=a')).body.results, []);
});

// ---------------- Sales breakdowns & cohorts ----------------
test('sales breakdown units match the P&L, and cohorts add up', async () => {
  const from = addDays(today, -30);
  const s = (await owner.get(`/reports/sales?from=${from}&to=${today}`)).body;
  const pnl = (await owner.get(`/reports/pnl?from=${from}&to=${today}`)).body.pnl;
  assert.equal(s.orders, pnl.orders);
  // Packs are opened into pieces for size/colour/product, so those add up to pieces, not cart lines.
  assert.equal(s.by_size.reduce((x, r) => x + r.units, 0), s.pieces);
  assert.ok(s.pieces > pnl.units && s.pieces_from_packs > 0, 'packs add pieces');
  assert.equal(s.by_type.reduce((x, r) => x + r.units, 0), pnl.units, 'packs vs singles stays per cart line');
  assert.equal(s.by_product.reduce((x, r) => x + r.revenue, 0), s.by_type.reduce((x, r) => x + r.revenue, 0), 'pack revenue is split over its pieces without losing a piastre');
  assert.equal(s.by_weekday.reduce((x, r) => x + r.orders, 0), pnl.orders);
  assert.equal(s.customers.new + s.customers.returning, pnl.orders);
  const c = (await owner.get('/reports/cohorts?months=4')).body.cohorts;
  assert.equal(c.length, 4);
  for (const k of c) assert.equal(k.months[0].customers, k.size, 'everyone in a cohort ordered in its first month');
});

test('integration keys encrypted with another key (moved installation) show as disconnected, not a crash', async () => {
  await db.query(`insert into settings(key, value) values ('secret:shopify', $1) on conflict (key) do update set value = excluded.value`,
    [JSON.stringify({ iv: '00'.repeat(12), tag: '00'.repeat(16), data: 'abcd' })]);
  const r = await owner.get('/integrations');
  assert.equal(r.status, 200);
  assert.equal(r.body.shopify.connected, false);
  await db.query("delete from settings where key = 'secret:shopify'");
});

// ---------------- Backup & restore (last: it replaces the data) ----------------
test('backup and restore: rows and receipts come back, id counters continue, everyone signs in again', async () => {
  const t = await expense(today, '321', { description: 'Backup receipt' });
  const f = new FormData(); f.append('files', new Blob([Buffer.from('%PDF-1.4\n% backup test\n')], { type: 'application/pdf' }), 'keep.pdf');
  const att = (await owner.post(`/transactions/${t.body.id}/attachments`, f)).body.attachments[0];
  assert.equal((await u.partner.get('/backup')).status, 403, 'partners cannot download the whole database');
  const res = await owner.raw('GET', '/backup', null, { raw: true });
  assert.equal(res.status, 200);
  const text = await res.text();
  const backup = JSON.parse(text);
  assert.ok(!('sessions' in backup.tables), 'login sessions are not in the backup');
  const counts = { tx: (await db.one('select count(*)::int n from transactions')).n, orders: (await db.one('select count(*)::int n from orders')).n };
  // changes after the backup, which the restore must undo
  await expense(today, '999', { description: 'After backup' });
  fs.rmSync(path.join(tmp, 'uploads'), { recursive: true, force: true });
  const bad1 = new FormData(); bad1.append('file', new Blob([text]), 'b.json');
  assert.equal((await owner.post('/backup/restore', bad1)).status, 400, 'needs typed confirmation');
  const fd = new FormData(); fd.append('confirm', 'RESTORE'); fd.append('file', new Blob([text], { type: 'application/json' }), 'b.json');
  const rr = await owner.post('/backup/restore', fd);
  assert.equal(rr.status, 200, JSON.stringify(rr.body));
  assert.equal((await db.one('select count(*)::int n from transactions')).n, counts.tx);
  assert.equal((await db.one('select count(*)::int n from orders')).n, counts.orders);
  assert.equal((await owner.get('/partners')).status, 401, 'signed out after restore');
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const file = await owner.raw('GET', `/attachments/${att.id}`, null, { raw: true });
  assert.equal(file.status, 200, 'receipt restored');
  assert.match(await file.text(), /backup test/);
  const next = await expense(today, '55', { description: 'After restore' });
  assert.equal(next.status, 200, `id counters were reset: ${JSON.stringify(next.body)}`);
  assert.ok(next.body.id > t.body.id);
  const p = (await owner.get('/partners')).body;
  assert.equal(p.balances.reduce((s, b) => s + b.net, 0), 0, 'balances still sum to zero');
  const notBackup = new FormData(); notBackup.append('confirm', 'RESTORE'); notBackup.append('file', new Blob(['{"hello":1}']), 'x.json');
  assert.equal((await owner.post('/backup/restore', notBackup)).status, 400);
});
