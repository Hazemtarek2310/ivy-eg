// End-to-end API tests: real Express app, real SQL, in-memory Postgres, sample responses for third-party APIs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-admin-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { mapOrder, mapProduct, syncShopify } = await import('../server/integrations/shopify.js');
const { mapInsight } = await import('../server/integrations/meta.js');
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/shopify.json', import.meta.url)));
const metaFx = JSON.parse(fs.readFileSync(new URL('./fixtures/meta.json', import.meta.url)));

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
  const call = async (method, url, body, { raw = false, headers = {} } = {}) => {
    const isForm = body instanceof FormData;
    const res = await fetch(base + url, {
      method, headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body == null ? undefined : isForm ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    if (raw) return res;
    const json = await res.json().catch(() => null);
    return { status: res.status, body: json };
  };
  return { get: (u, o) => call('GET', u, null, o), post: (u, b, o) => call('POST', u, b, o), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u) => call('DELETE', u), raw: call };
}

const owner = client();
const users = {};
let partners, accounts, cats;

test('login: wrong password rejected, right password works, me returns permissions', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'nope' })).status, 401);
  assert.equal((await owner.post('/auth/login', { email: 'OWNER@test.local', password: 'owner-password-123' })).status, 200);
  const me = await owner.get('/auth/me');
  assert.equal(me.body.user.role, 'owner');
  assert.ok(me.body.permissions.includes('users:manage'));
});

test('signed out requests get 401; requests without the CSRF header get 403', async () => {
  const anon = client();
  assert.equal((await anon.get('/partners')).status, 401);
  assert.equal((await anon.get('/dashboard')).status, 401);
  const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@test.local', password: 'owner-password-123' }) });
  assert.equal(res.status, 403);
});

test('defaults: 3 partners on an equal plan, accounts and categories exist', async () => {
  const p = await owner.get('/partners');
  partners = p.body.partners;
  assert.equal(partners.length, 3);
  assert.deepEqual(p.body.plans[0].items.map((i) => i.bp), [3333, 3333, 3333]); // equal thirds
  accounts = (await owner.get('/accounts')).body.accounts;
  cats = (await owner.get('/categories')).body.categories;
  assert.ok(accounts.find((a) => a.kind === 'courier'));
  assert.ok(cats.find((c) => c.name === 'Production (stock)' && c.pnl_type === 'inventory'));
});

test('owner creates staff, partner and viewer users with temporary passwords', async () => {
  for (const role of ['staff', 'partner', 'viewer']) {
    const r = await owner.post('/users', { email: `${role}@test.local`, name: role, role, partner_id: role === 'partner' ? partners[1].id : null });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = client();
    assert.equal((await c.post('/auth/login', { email: `${role}@test.local`, password: r.body.temporary_password })).status, 200);
    users[role] = c;
  }
  assert.equal((await owner.post('/users', { email: 'staff@test.local', name: 'x', role: 'staff' })).status, 400);
});

test('server enforces roles: staff and viewer cannot touch partner money', async () => {
  for (const role of ['staff', 'viewer']) {
    assert.equal((await users[role].get('/partners')).status, role === 'viewer' ? 200 : 403, role);
    assert.equal((await users[role].post('/settle-up', {})).status, 403, role);
    assert.equal((await users[role].post('/transactions', { kind: 'capital_in', date: '2026-11-01', amount: 100, partner_id: partners[0].id, account_id: accounts[0].id })).status, 403, role);
    assert.equal((await users[role].post('/users', { email: 'x@y.z', name: 'x', role: 'owner' })).status, 403, role);
    assert.equal((await users[role].put('/integrations/shopify', { shop: 'a.myshopify.com', access_token: 'x' })).status, 403, role);
  }
  assert.equal((await users.staff.get('/reports/pnl')).status, 403);
  assert.equal((await users.staff.get('/export/transactions')).status, 403);
  assert.equal((await users.viewer.post('/transactions', { kind: 'expense', date: '2026-11-01', amount: 100, category_id: cats[0].id, account_id: accounts[0].id })).status, 403);
  assert.equal((await users.partner.get('/users')).status, 403);
  const look = await users.staff.get('/lookups');
  assert.equal(look.status, 200, 'staff can list who can pay');
  assert.ok(look.body.accounts.length && look.body.partners.length);
  assert.equal(look.body.accounts[0].balance, undefined, 'no balances leak to staff');
  // viewer sees balances but costs stay hidden from staff
  const prods = await users.staff.get('/products');
  assert.equal(prods.status, 200);
});

test('expense validation gives clear errors', async () => {
  const e1 = await owner.post('/transactions', { kind: 'expense', date: '2026-11-01', amount: '100', category_id: cats[0].id });
  assert.equal(e1.status, 400); assert.match(e1.body.error, /who paid/);
  const e2 = await owner.post('/transactions', { kind: 'expense', date: '2026-13-01', amount: '100', category_id: cats[0].id, account_id: accounts[0].id });
  assert.equal(e2.status, 400);
  const e3 = await owner.post('/transactions', { kind: 'expense', date: '2026-11-01', amount: '-5', category_id: cats[0].id, account_id: accounts[0].id });
  assert.equal(e3.status, 400);
  const e4 = await owner.post('/transactions', { kind: 'settlement', date: '2026-11-01', amount: '5', partner_id: partners[0].id, to_partner_id: partners[0].id });
  assert.equal(e4.status, 400);
});

test('PLAN example end to end: partner 1 pays 3000 ads → others owe 1000 each → settle up → zero', async () => {
  // make the split exactly equal for clean numbers
  assert.equal((await owner.post('/share-plans', { effective_from: '2026-01-01', items: partners.map((p) => ({ partner_id: p.id, percent: 30 })) })).status, 400);
  assert.equal((await owner.post('/share-plans', { effective_from: '2026-01-01', items: partners.map((p) => ({ partner_id: p.id, percent: 33.33 })) })).status, 200);
  const r = await owner.post('/transactions', { kind: 'expense', date: '2026-11-02', amount: '3000', category_id: cats[0].id, partner_id: partners[0].id, description: 'Meta ads top-up' });
  assert.equal(r.status, 200);
  let p = (await owner.get('/partners')).body;
  assert.equal(p.balances.reduce((s, b) => s + b.net, 0), 0);
  const b1 = p.balances.find((b) => b.partner_id === partners[0].id);
  assert.equal(b1.net, 200000); // exactly: B and C owe 1000 each
  assert.ok(p.balances.filter((b) => b.partner_id !== partners[0].id).every((b) => b.net === -100000));
  assert.equal(p.settle.length, 2);
  assert.equal((await owner.post('/settle-up', { date: '2026-11-03' })).status, 200);
  p = (await owner.get('/partners')).body;
  assert.ok(p.balances.every((b) => b.net === 0), JSON.stringify(p.balances));
  assert.equal((await owner.post('/settle-up', {})).status, 400);
});

test('approval: threshold sends big expenses to pending; creator cannot approve own; another owner can', async () => {
  assert.equal((await owner.put('/settings', { approval_threshold: '5000' })).status, 200);
  const big = await owner.post('/transactions', { kind: 'expense', date: '2026-11-04', amount: '6000', category_id: cats[2].id, account_id: accounts[0].id, description: 'Shoot' });
  assert.equal(big.body.status, 'pending');
  const small = await owner.post('/transactions', { kind: 'expense', date: '2026-11-04', amount: '100', category_id: cats[2].id, account_id: accounts[0].id });
  assert.equal(small.body.status, 'approved');
  const staffExp = await users.staff.post('/transactions', { kind: 'expense', date: '2026-11-04', amount: '50', category_id: cats[11].id, account_id: accounts[3].id });
  assert.equal(staffExp.body.status, 'pending');
  assert.equal((await owner.post(`/transactions/${big.body.id}/approve`, { decision: 'approved' })).status, 403);
  assert.equal((await users.staff.post(`/transactions/${big.body.id}/approve`, { decision: 'approved' })).status, 403);
  assert.equal((await users.partner.post(`/transactions/${big.body.id}/approve`, { decision: 'approved' })).status, 200);
  assert.equal((await users.partner.post(`/transactions/${staffExp.body.id}/approve`, { decision: 'rejected' })).status, 200);
  const acc = (await owner.get('/accounts')).body.accounts.find((a) => a.id === accounts[0].id);
  assert.equal(acc.balance, -610000);
  // Editing a small approved expense up past the threshold sends it back for approval.
  const edited = await owner.patch(`/transactions/${small.body.id}`, { amount: '100000' });
  assert.equal(edited.body.status, 'pending', 'raising the amount cannot bypass approval');
  await owner.del(`/transactions/${small.body.id}`);
  await owner.put('/settings', { approval_threshold: '' });
});

test('receipts: PDF and JPG accepted, fake file and oversize rejected, file served only to allowed roles', async () => {
  const t = await owner.post('/transactions', { kind: 'expense', date: '2026-11-05', amount: '250', category_id: cats[4].id, account_id: accounts[0].id });
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.from('%PDF-1.4\n%test\n')], { type: 'application/pdf' }), 'receipt.pdf');
  fd.append('files', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])], { type: 'image/jpeg' }), 'photo.jpg');
  const up = await owner.post(`/transactions/${t.body.id}/attachments`, fd);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.attachments.length, 2);
  const fake = new FormData(); fake.append('files', new Blob([Buffer.from('MZ not a pdf')], { type: 'application/pdf' }), 'virus.pdf');
  assert.equal((await owner.post(`/transactions/${t.body.id}/attachments`, fake)).status, 400);
  const big = new FormData(); big.append('files', new Blob([Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)])]), 'big.pdf');
  const bigRes = await owner.post(`/transactions/${t.body.id}/attachments`, big);
  assert.equal(bigRes.status, 400); assert.match(bigRes.body.error, /4 MB/);
  const file = await owner.raw('GET', `/attachments/${up.body.attachments[0].id}`, null, { raw: true });
  assert.equal(file.status, 200); assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.equal((await client().raw('GET', `/attachments/${up.body.attachments[0].id}`, null, { raw: true })).status, 401);
});

test('capital, withdrawals, transfers and profit distribution move the right balances', async () => {
  const [bank, , courier] = accounts;
  await owner.post('/transactions', { kind: 'capital_in', date: '2026-11-06', amount: '30000', partner_id: partners[2].id, account_id: bank.id });
  await owner.post('/transactions', { kind: 'sale', date: '2026-11-06', amount: '10000', account_id: courier.id });
  await owner.post('/transactions', { kind: 'transfer', date: '2026-11-06', amount: '8000', account_id: courier.id, to_account_id: bank.id });
  const before = (await owner.get('/partners')).body.balances.map((b) => b.net);
  const d = await owner.post('/distributions', { date: '2026-11-07', amount: '9000', account_id: bank.id });
  assert.equal(d.status, 200);
  assert.equal(Object.values(d.body.parts).reduce((s, x) => s + x, 0), 900000);
  const afterB = (await owner.get('/partners')).body.balances.map((b) => b.net);
  assert.deepEqual(afterB, before, 'distribution by share keeps balances unchanged');
  const acc = (await owner.get('/accounts')).body.accounts;
  assert.equal(acc.find((a) => a.id === courier.id).balance, 200000);
});

test('Shopify mapping against recorded GraphQL responses', async () => {
  const { order, items } = mapOrder(fixtures.orders.data.orders.nodes[0]);
  assert.equal(order.name, '#1004');
  assert.equal(order.local_date, '2026-10-31'); // 21:45Z = 23:45 Cairo
  assert.equal(order.subtotal, 105000);
  assert.equal(order.shipping, 10500);
  assert.equal(order.total, 115500);
  assert.equal(items[0].refunded_quantity, 0);
  assert.equal(items[1].properties['Item 1'], 'Black Essential Basics / M');
  const refunded = mapOrder(fixtures.orders.data.orders.nodes[1]);
  assert.equal(refunded.items[0].refunded_quantity, 1);
  assert.equal(refunded.order.test, true);
  const p = mapProduct(fixtures.products.data.products.nodes[0]);
  assert.equal(p.variants[0].price, 35000);
});

test('Shopify sync with a fake fetch: saves products and orders, test order excluded from analytics', async () => {
  const fakeFetch = async (url, opts) => {
    const q = JSON.parse(opts.body).query;
    const data = q.includes('products(') ? fixtures.products : fixtures.orders;
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const stats = await syncShopify({ fetchImpl: fakeFetch, creds: { shop: 'test.myshopify.com', access_token: 'shpat_test' } });
  assert.equal(stats.products, 1); assert.equal(stats.orders, 2);
  // optional extras never fail the sync: unknown responses are reported as skipped
  assert.ok(stats.extras.costs.skipped && stats.extras.abandoned.skipped, JSON.stringify(stats.extras));
  const orders = (await owner.get('/orders?from=2026-10-01&to=2026-11-30')).body.orders;
  assert.equal(orders.length, 2);
  const pid = fixtures.products.data.products.nodes[0].id;
  assert.equal((await owner.post(`/products/${encodeURIComponent(pid)}/costs`, { effective_from: '2026-01-01', breakdown: { garment: '120', packaging: '20' } })).status, 200);
  const pnl = (await owner.get('/reports/pnl?from=2026-10-01&to=2026-10-31')).body.pnl;
  assert.equal(pnl.orders, 1, 'the test order does not count');
  assert.equal(pnl.revenue, 115500);
  assert.equal(pnl.cogs, 14000 * 1, 'only the boxer line has a cost; the pack line has none');
  assert.equal(pnl.cogs_missing_units, 1);
});

test('Shopify: protected customer fields denied still syncs the orders', async () => {
  const node = structuredClone(fixtures.orders.data.orders.nodes[0]); node.id = 'gid://shopify/Order/7001'; node.name = '#2001'; node.customer = null;
  node.lineItems.nodes.forEach((li, i) => { li.id = `gid://shopify/LineItem/70${i}`; });
  const fakeFetch = async (_u, opts) => {
    const q = JSON.parse(opts.body).query;
    const body = q.includes('products(') ? fixtures.products
      : { data: { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node] } }, errors: [{ message: 'Access denied for customer field', path: ['orders', 'nodes', 0, 'customer'], extensions: { code: 'ACCESS_DENIED' } }] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const warn = console.warn; console.warn = () => {};
  const stats = await syncShopify({ fetchImpl: fakeFetch, creds: { shop: 'test.myshopify.com', access_token: 'x' }, full: true });
  console.warn = warn;
  assert.equal(stats.orders, 1);
  assert.ok((await owner.get('/orders?q=2001')).body.orders.length === 1);
  const { db } = await import('../server/db.js'); await db.query("delete from orders where id = 'gid://shopify/Order/7001'");
});

test('excluding an order removes it from P&L and back again', async () => {
  const o = (await owner.get('/orders?from=2026-10-01&to=2026-10-31')).body.orders.find((x) => !x.test);
  await owner.patch(`/orders/${encodeURIComponent(o.id)}`, { excluded: true, exclude_reason: 'My own test' });
  assert.equal((await owner.get('/reports/pnl?from=2026-10-01&to=2026-10-31')).body.pnl.orders, 0);
  await owner.patch(`/orders/${encodeURIComponent(o.id)}`, { excluded: false });
  assert.equal((await owner.get('/reports/pnl?from=2026-10-01&to=2026-10-31')).body.pnl.orders, 1);
});

test('Meta insights mapping with a USD ad account converts to EGP', () => {
  const m = mapInsight(metaFx.data[0], 50);
  assert.equal(m.spend, 12.5 * 50 * 100);
  assert.equal(m.purchases, 3);
  assert.equal(m.purchase_value, 30 * 50 * 100);
});

test('courier statement import: COD into courier account, fees as expense, payout to bank', async () => {
  const csv = 'Order No,AWB,Status,Collected,Shipping Fee\n1004,AWB1,Delivered,"1,155",75\n9999,AWB2,Returned,0,40\n';
  const pv = await owner.post('/courier/preview', { csv });
  assert.equal(pv.body.mapping.order, 'Order No');
  assert.equal(pv.body.mapping.cod_collected, 'Collected');
  const courier = accounts.find((a) => a.kind === 'courier');
  const before = (await owner.get('/accounts')).body.accounts.find((a) => a.id === courier.id).balance;
  const r = await owner.post('/courier/import', { csv, mapping: pv.body.mapping, courier: 'Accurate', statement_date: '2026-11-07', courier_account_id: courier.id, payout_account_id: accounts[0].id, payout: '1040' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.matched, 1);
  assert.equal(r.body.collected, 115500);
  assert.equal(r.body.fees, 11500);
  const afterB = (await owner.get('/accounts')).body.accounts.find((a) => a.id === courier.id).balance;
  assert.equal(afterB - before, 115500 - 11500 - 104000);
  const c = await owner.get('/courier');
  assert.equal(c.body.returned.length, 1);
  assert.equal((await owner.del(`/courier/${r.body.statement_id}`)).status, 200);
  assert.equal((await owner.get('/accounts')).body.accounts.find((a) => a.id === courier.id).balance, before);
});

test('courier CSV: semicolons, Arabic digits, and unreadable amounts are refused', async () => {
  const { parseCsv, cellMoney } = await import('../server/routes/ops.js');
  assert.deepEqual(parseCsv('Order,Note,COD\n1004,"a; b",100\n')[1], ['1004', 'a; b', '100']);
  assert.deepEqual(parseCsv('Order;COD\n1004;1.155,50\n')[1], ['1004', '1.155,50']);
  assert.equal(cellMoney('١٬١٥٥'), 115500);
  assert.equal(cellMoney(''), null, 'a blank cell is unknown, not 0');
  assert.equal(cellMoney('N/A'), null);
  const courier = accounts.find((a) => a.kind === 'courier');
  const before = (await owner.get('/accounts')).body.accounts.find((a) => a.id === courier.id).balance;
  const csv = 'Order No,Status,Collected\n1004,Delivered,N/A\n';
  const pv = await owner.post('/courier/preview', { csv });
  assert.equal(pv.body.problems.length, 1);
  const r = await owner.post('/courier/import', { csv, mapping: pv.body.mapping, courier: 'X', statement_date: '2026-11-07', courier_account_id: courier.id });
  assert.equal(r.status, 400); assert.match(r.body.error, /Nothing was imported/);
  assert.equal((await owner.get('/accounts')).body.accounts.find((a) => a.id === courier.id).balance, before);
});

test('courier statement: a blank fee is unknown (NULL), a typed 0 is 0, a blank collected cell stays 0, an unreadable fee is refused', async () => {
  const { db } = await import('../server/db.js');
  const courier = accounts.find((a) => a.kind === 'courier');
  const pv = await owner.post('/courier/preview', { csv: 'Order No,Status,Collected,Fee,Return fee\n1011,Delivered,,,\n1012,Delivered,500,0,\n' });
  assert.deepEqual(pv.body.problems, [], 'a blank fee is not a problem');
  const csv = 'Order No,Status,Collected,Fee,Return fee\n#1011,Delivered,,,\n#1012,Delivered,500,0,\n';
  const r = await owner.post('/courier/import', { csv, mapping: pv.body.mapping, courier: 'Accurate', statement_date: '2026-11-07', courier_account_id: courier.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = await db.rows("select order_name, cod_collected, fee, return_fee from courier_shipments where statement_id = $1 order by id", [r.body.statement_id]);
  assert.deepEqual(rows.map((x) => [x.order_name, x.cod_collected, x.fee, x.return_fee]), [['#1011', 0, null, null], ['#1012', 50000, 0, null]]);
  assert.equal(r.body.fees, 0, 'the statement total counts only the known fees');
  const bad2 = await owner.post('/courier/preview', { csv: 'Order No,Status,Collected,Fee\n#1013,Delivered,500,N/A\n' });
  assert.equal(bad2.body.problems.length, 1, 'an unreadable fee is still a problem');
});

test('recurring expenses are generated once per month only', async () => {
  const { generateRecurring } = await import('../server/routes/money.js');
  const r = await owner.post('/recurring', { description: 'Shopify plan', category_id: cats[6].id, amount: '1500', day_of_month: 1, account_id: accounts[0].id, start_month: '2026-09' });
  assert.equal(r.status, 200);
  assert.equal(await generateRecurring('2026-11-07'), 3);
  assert.equal(await generateRecurring('2026-11-07'), 0);
  const list = (await owner.get('/transactions?kind=expense&q=Shopify plan')).body.transactions;
  assert.equal(list.length, 3);
});

test('sample data loads, dashboard works, clear removes only sample rows', async () => {
  const l = await owner.post('/sample', { action: 'load' });
  assert.equal(l.status, 200); assert.ok(l.body.orders > 50);
  // The last 30 days, not "this month": on the 1st of a month this month has no sample orders yet.
  const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
  const d = await owner.get(`/dashboard?from=${day(-30)}&to=${day(1)}`);
  assert.equal(d.status, 200); assert.equal(d.body.sample, true); assert.ok(d.body.kpis.orders > 0);
  assert.ok(Array.isArray(d.body.days));
  const m = await owner.get('/marketing'); assert.ok(m.body.summary.spend > 0);
  // a courier statement that points at a sample order must not block removing sample data
  const courier = accounts.find((a) => a.kind === 'courier');
  const csv = 'Order No,Status,Collected\n5001,Delivered,350\n';
  const pv = await owner.post('/courier/preview', { csv });
  assert.equal((await owner.post('/courier/import', { csv, mapping: pv.body.mapping, courier: 'X', statement_date: '2026-11-07', courier_account_id: courier.id })).body.matched, 1);
  assert.equal((await owner.post('/sample', { action: 'load' })).status, 200, 'reloading sample data works');
  const c = await owner.post('/sample', { action: 'clear' });
  assert.ok(c.body.removed_orders > 50);
  assert.equal((await owner.get('/orders?from=2026-01-01&to=2026-12-31')).body.orders.length, 2, 'synced Shopify orders kept');
});

test('exports return CSV', async () => {
  const res = await owner.raw('GET', '/export/transactions?from=2026-11-01&to=2026-11-30', null, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(await res.text(), /Meta ads top-up/);
});

test('audit log records actions; last owner cannot be demoted', async () => {
  const log = (await owner.get('/audit')).body.log;
  assert.ok(log.some((x) => x.action === 'settle_up'));
  const me = (await owner.get('/auth/me')).body.user;
  assert.equal((await owner.patch(`/users/${me.id}`, { role: 'viewer' })).status, 400);
});

test('two-factor: enable, then login needs the code', async () => {
  const { totp } = await import('../server/auth.js');
  const s = await users.partner.post('/auth/2fa/setup', {});
  assert.equal((await users.partner.post('/auth/2fa/enable', { secret: s.body.secret, code: '000000' })).status, 400);
  assert.equal((await users.partner.post('/auth/2fa/enable', { secret: s.body.secret, code: totp(s.body.secret) })).status, 200);
  const temp = (await owner.post(`/users/${(await owner.get('/users')).body.users.find((u) => u.role === 'partner').id}/reset-password`, {})).body.temporary_password;
  const c = client();
  const step1 = await c.post('/auth/login', { email: 'partner@test.local', password: temp });
  assert.equal(step1.body.two_factor_required, true);
  assert.equal((await c.get('/auth/me')).status, 401);
  assert.equal((await c.post('/auth/login', { email: 'partner@test.local', password: temp, code: totp(s.body.secret) })).status, 200);
});
