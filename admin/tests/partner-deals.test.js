// IVY partner deals: commission on the sales made with a creator's code (delivered & paid only), the all-time balance,
// payouts recorded as Partner commission expenses, and the discount codes list.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-deals-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { partnerStatus, commissionOf, shortName, orderSales, partnerSummary } = await import('../server/partners.js');
const { mapDiscountNode } = await import('../server/integrations/shopify.js');

let server, base;
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

let cookie = '';
const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};
const api = { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b) };

const D = '2026-10-10';
async function order(id, o = {}) {
  const row = { id, name: `#${id}`, created_at: `${o.date || D}T10:00:00Z`, local_date: o.date || D, subtotal: 100000, discounts: 10000, refunded: 0, total: 90000,
    discount_codes: ['SARA10'], customer_name: 'Mona Adel', financial_status: 'pending', fulfillment_status: null, fulfilled_at: null, delivered_at: null,
    cancelled_at: null, test: false, purpose: 'sale', source: 'shopify', ...o };
  delete row.date;
  const cols = Object.keys(row);
  await db.query(`insert into orders(${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
}
const delivered = { fulfillment_status: 'fulfilled', fulfilled_at: `${D}T12:00:00Z`, delivered_at: `${D}T18:00:00Z` };

test('pure: commission rounds half up per order, names are shortened, sales leave out delivery', () => {
  assert.equal(commissionOf(90000, 1000), 9000);
  assert.equal(commissionOf(33333, 1000), 3333); // 3333.3
  assert.equal(commissionOf(33333, 750), 2500); // 2499.975
  assert.equal(commissionOf(0, 1000), 0);
  assert.equal(shortName('Sara Mohamed Ali'), 'Sara A.');
  assert.equal(shortName('  sara  '), 'sara');
  assert.equal(shortName('سارة محمد'), 'سارة م.');
  assert.equal(shortName(null), 'Customer');
  assert.equal(orderSales({ subtotal: 100000, discounts: 10000, refunded: 20000, shipping: 7500 }), 70000);
  assert.equal(orderSales({ subtotal: 1000, discounts: 0, refunded: 5000 }), 0);
});

test('pure: where a partner order stands', () => {
  assert.equal(partnerStatus({ created_at: '2026-10-10T10:00:00Z' }), 'placed');
  assert.equal(partnerStatus({ fulfilled_at: '2026-10-10T12:00:00Z', fulfillment_status: 'fulfilled' }), 'with_courier');
  assert.equal(partnerStatus({ ...delivered, financial_status: 'pending' }), 'delivered_unpaid');
  assert.equal(partnerStatus({ ...delivered, financial_status: 'paid' }), 'earned');
  assert.equal(partnerStatus({ ...delivered, financial_status: 'partially_refunded' }), 'earned');
  assert.equal(partnerStatus({ ...delivered, financial_status: 'refunded' }), 'returned');
  assert.equal(partnerStatus({ cancelled_at: '2026-10-11T10:00:00Z' }), 'cancelled');
  assert.equal(partnerStatus({ fulfilled_at: '2026-10-10T12:00:00Z', fulfillment_status: 'fulfilled', cancelled_at: '2026-10-12T10:00:00Z' }), 'returned');
  // a courier statement saying delivered counts as delivered
  assert.equal(partnerStatus({ fulfilled_at: '2026-10-10T12:00:00Z', financial_status: 'paid' }, { statement_date: '2026-10-12', status: 'delivered' }), 'earned');
});

test('pure: totals add up line by line and count customers once', () => {
  const s = partnerSummary([
    { id: 'a', customer_name: 'Mona Adel', subtotal: 33333, discounts: 0, refunded: 0, ...delivered, financial_status: 'paid' },
    { id: 'b', customer_name: 'mona adel', subtotal: 33333, discounts: 0, refunded: 0, ...delivered, financial_status: 'paid' },
    { id: 'c', customer_name: 'Omar', subtotal: 10000, discounts: 0, refunded: 0 },
  ], 750);
  assert.deepEqual(s.earned, { orders: 2, customers: 1, sales: 66666, commission: 5000 }); // 2500 + 2500, not round(4999.95)
  assert.deepEqual(s.placed, { orders: 3, customers: 2, sales: 76666, possible_commission: 5750 });
});

test('pure: Shopify discount nodes map to one row per code', () => {
  const rows = mapDiscountNode({ id: 'gid://shopify/DiscountCodeNode/1', codeDiscount: { __typename: 'DiscountCodeBasic', title: 'Sara', status: 'ACTIVE', startsAt: '2026-10-01T00:00:00Z', endsAt: null, usageLimit: null,
    codes: { nodes: [{ code: 'sara10', asyncUsageCount: 4 }, { code: 'SARA-VIP', asyncUsageCount: 0 }] }, customerGets: { value: { __typename: 'DiscountPercentage', percentage: 0.1 } } } });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { code: 'SARA10', title: 'Sara', status: 'active', starts_at: '2026-10-01T00:00:00Z', ends_at: null, usage_limit: null, shopify_uses: 4, value: { type: 'percent', percent: 10 }, discount_id: 'gid://shopify/DiscountCodeNode/1' });
  assert.deepEqual(mapDiscountNode({ id: 'x', codeDiscount: { __typename: 'DiscountCodeFreeShipping', title: 'Ship', status: 'EXPIRED', codes: { nodes: [{ code: 'FREE-SHIPPING' }] } } })[0].value, { type: 'free_shipping' });
  assert.deepEqual(mapDiscountNode({ id: 'y', codeDiscount: { __typename: 'DiscountCodeBasic', title: 'Flat', status: 'ACTIVE', codes: { nodes: [{ code: 'LESS50' }] }, customerGets: { value: { __typename: 'DiscountAmount', amount: { amount: '50.0' } } } } })[0].value, { type: 'amount', amount: 5000 });
});

let partner;
test('setup: sign in, add a partner with a 10% commission, and orders with the code', async () => {
  assert.equal((await api.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  partner = (await api.post('/influencers', { name: 'Sara Ahmed', discount_code: 'sara10' })).body;
  const p = await api.patch(`/influencers/${partner.id}`, { commission_percent: 10, discount_percent: 10, discount_code: 'sara10' });
  assert.equal(p.status, 200);
  assert.equal(p.body.commission_bp, 1000);
  assert.equal(p.body.discount_code, 'SARA10');
  assert.equal(p.body.status, 'planned'); // fields not sent stay as they were
  assert.equal((await api.patch(`/influencers/${partner.id}`, { commission_percent: 120 })).status, 400);

  await order('p1', { ...delivered, financial_status: 'paid' }); // earned: 90,000 sales -> 9,000
  await order('p2', { ...delivered, financial_status: 'paid', customer_name: 'Mona Adel', discount_codes: ['sara10'] }); // same customer, lower-case code
  await order('p3', { ...delivered, financial_status: 'pending', customer_name: 'Laila Samir' }); // delivered, not paid
  await order('p4', { customer_name: 'Hana' }); // placed
  await order('p5', { cancelled_at: `${D}T11:00:00Z`, customer_name: 'Nour' }); // cancelled
  await order('p6', { ...delivered, delivered_at: null, cancelled_at: `${D}T20:00:00Z`, customer_name: 'Rana' }); // returned
  await order('p7', { ...delivered, financial_status: 'partially_refunded', subtotal: 50000, discounts: 5000, refunded: 10000, customer_name: 'Dina' }); // earned: 35,000 -> 3,500
  await order('p8', { ...delivered, financial_status: 'paid', test: true }); // test order: never counts
  await order('p9', { ...delivered, financial_status: 'paid', discount_codes: ['OTHER5'] }); // another code
  await order('p10', { ...delivered, financial_status: 'paid', date: '2026-09-20' }); // earlier month: in the balance, not in October
  await order('g1', { discount_codes: ['GIFT-UGC'], purpose: 'ugc', subtotal: 35000, discounts: 35000 }); // a gift code
});

test('statement: tags every order, earns only on delivered & paid, balance is all time', async () => {
  const r = await api.get(`/partner-deals/${partner.id}?from=2026-10-01&to=2026-10-31`);
  assert.equal(r.status, 200);
  const st = Object.fromEntries(r.body.rows.map((x) => [x.id, x.status]));
  assert.deepEqual(st, { p1: 'earned', p2: 'earned', p3: 'delivered_unpaid', p4: 'placed', p5: 'cancelled', p6: 'returned', p7: 'earned' });
  assert.deepEqual(r.body.earned, { orders: 3, customers: 2, sales: 215000, commission: 21500 });
  assert.deepEqual(r.body.placed, { orders: 5, customers: 4, sales: 395000, possible_commission: 39500 });
  assert.equal(r.body.rows.find((x) => x.id === 'p1').customer, 'Mona A.');
  assert.equal(r.body.rows[0].customer_key, undefined); // internal grouping key is not sent
  assert.deepEqual(r.body.balance, { earned_all_time: 30500, paid: 0, waiting_approval: 0, owed: 30500 });

  const only = await api.get(`/partner-deals/${partner.id}?from=2026-10-01&to=2026-10-31&only=earned`);
  assert.deepEqual(only.body.rows.map((x) => x.id), ['p1', 'p2', 'p7']);
});

test('payouts: an approved Partner commission expense lowers what is owed; a pending one waits', async () => {
  const list = await api.get('/partner-deals?from=2026-10-01&to=2026-10-31');
  const cat = list.body.commission_category_id;
  assert.ok(cat);
  assert.equal(list.body.partners.length, 1);
  const acc = (await db.one("select id from accounts where kind = 'bank'")).id;
  const paid = await api.post('/transactions', { kind: 'expense', date: '2026-10-31', amount: '200', category_id: cat, account_id: acc, influencer_id: partner.id, description: 'Commission October' });
  assert.equal(paid.status, 200);
  await db.query(`insert into transactions(kind, date, amount, category_id, account_id, influencer_id, status) values ('expense', '2026-11-01', 5000, $1, $2, $3, 'pending')`, [cat, acc, partner.id]);
  // An expense for the same creator in another category (e.g. a posting fee) is not a commission payout.
  const other = (await db.one("select id from categories where name = 'Influencers & gifting'")).id;
  await api.post('/transactions', { kind: 'expense', date: '2026-10-31', amount: '500', category_id: other, account_id: acc, influencer_id: partner.id });
  const r = await api.get(`/partner-deals/${partner.id}?from=2026-10-01&to=2026-10-31`);
  assert.deepEqual(r.body.balance, { earned_all_time: 30500, paid: 20000, waiting_approval: 5000, owed: 10500 });
});

test('the commission category keeps working after it is renamed', async () => {
  await db.query("update categories set name = 'Creator commission' where key = 'partner_commission'");
  const r = await api.get(`/partner-deals/${partner.id}?from=2026-10-01&to=2026-10-31`);
  assert.equal(r.body.balance.paid, 20000);
});

test('discount codes: codes used in orders are listed even without Shopify; gift codes are grouped apart', async () => {
  const r = await api.get('/marketing/codes?from=2026-10-01&to=2026-10-31');
  assert.equal(r.status, 200);
  assert.equal(r.body.shopify.ok, false);
  const by = Object.fromEntries(r.body.codes.map((c) => [c.code, c]));
  // SARA10 in October: the not-cancelled sale orders p1, p2, p3, p4, p7. Cancelled (p5, p6) and test (p8) orders never count.
  assert.equal(by.SARA10.orders, 5);
  assert.equal(by.SARA10.group, 'sale');
  assert.deepEqual(by.SARA10.partner, { id: partner.id, name: 'Sara Ahmed' });
  assert.equal(by.SARA10.orders_all_time, 6); // + September
  assert.equal(by['GIFT-UGC'].group, 'gift');
  assert.equal(by['GIFT-UGC'].gift_orders, 1);
  assert.equal(by['GIFT-UGC'].revenue, 0);
  assert.equal(by.OTHER5.orders, 1);
});
