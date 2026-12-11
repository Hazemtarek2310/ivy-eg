// Every way money is recorded, end to end, checked in three places at once after each step:
// account balances (Cash & accounts), partner balances (Partners) and the profit report (Reports).
// Runs with no approval limit and with one, as two owners. Amounts are piastres: 100000 = 1,000.00 EGP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-scenarios-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');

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
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u) => call('DELETE', u) };
}

const EGP = (x) => Math.round(x * 100);
const DAY = '2026-11-15';
const owner = client();
let other, P, bank, cash, insta, ads;

// What the books should say, kept by hand next to the app.
const want = { acc: new Map(), contrib: new Map(), settle: new Map(), opex: 0 };
const addAcc = (id, x) => want.acc.set(id, (want.acc.get(id) || 0) + x);
const addContrib = (pid, x) => want.contrib.set(pid, (want.contrib.get(pid) || 0) + x); // shared between all partners
const addSettle = (pid, x) => want.settle.set(pid, (want.settle.get(pid) || 0) + x); // between two partners only
/** An approved expense's effect: sources [{ account_id | partner_id, amount }], sign +1 to add, -1 to take back. */
function expenseEffect(sources, sign = 1) {
  for (const s of sources) {
    if (s.account_id) addAcc(s.account_id, -sign * s.amount);
    else addContrib(s.partner_id, sign * s.amount);
    want.opex += sign * s.amount;
  }
}

async function check(label) {
  const accounts = (await owner.get('/accounts')).body.accounts;
  for (const a of accounts) assert.equal(a.balance, want.acc.get(a.id) || 0, `${label}: ${a.name} balance`);
  const p = (await owner.get('/partners')).body;
  const totalContrib = [...want.contrib.values()].reduce((s, x) => s + x, 0);
  const nets = p.balances.map((b) => b.net);
  assert.equal(nets.reduce((s, x) => s + x, 0), 0, `${label}: partner balances add up to 0`);
  for (const b of p.balances) {
    const exact = (want.contrib.get(b.partner_id) || 0) - totalContrib / P.length + (want.settle.get(b.partner_id) || 0);
    assert.ok(Math.abs(b.net - exact) <= 1, `${label}: ${b.name} balance ${b.net}, expected about ${exact}`);
  }
  const pnl = (await owner.get(`/reports/pnl?from=2026-11-01&to=2026-11-30`)).body.pnl;
  assert.equal(pnl.opex, want.opex, `${label}: running costs in the profit report`);
  const tx = (await owner.get('/transactions?kind=expense&from=2026-11-01&to=2026-11-30')).body.transactions;
  assert.equal(tx.filter((x) => x.status === 'approved').reduce((s, x) => s + x.amount, 0), want.opex, `${label}: Expenses page "Total spent"`);
  return { tx, p };
}

const expense = (body) => owner.post('/transactions', { kind: 'expense', date: DAY, category_id: ads, ...body });
const src = (s) => s.map((x) => ({ ...x, amount: (x.amount / 100).toFixed(2) })); // piastres -> the EGP text the page sends

test('setup: two owners, three equal partners, nothing recorded', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const p = (await owner.get('/partners')).body;
  P = p.partners.map((x) => x.id);
  const accounts = (await owner.get('/accounts')).body.accounts;
  bank = accounts.find((a) => a.kind === 'bank').id;
  cash = accounts.find((a) => a.kind === 'cash').id;
  insta = accounts.find((a) => a.id !== bank && a.id !== cash && a.kind !== 'courier')?.id ?? accounts.find((a) => a.id !== bank && a.id !== cash).id;
  ads = (await owner.get('/categories')).body.categories.find((c) => c.pnl_type === 'opex').id;
  const u = await owner.post('/users', { email: 'p2@test.local', name: 'Owner 2', role: 'owner', partner_id: P[1] });
  other = client();
  assert.equal((await other.post('/auth/login', { email: 'p2@test.local', password: u.body.temporary_password })).status, 200);
  await check('start');
});

for (const limit of [null, 5000]) {
  const tag = limit ? `with a ${limit} EGP approval limit` : 'with no approval limit';
  test(`expenses ${tag}: brand account, partner pocket, split, every payer change, delete`, async () => {
    assert.equal((await owner.put('/settings', { approval_threshold: limit ? String(limit) : '' })).status, 200);

    // 1. Paid from a brand account.
    let r = await expense({ amount: '1000', account_id: bank, description: 'A' });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.status, 'approved'); assert.equal(r.body.amount, EGP(1000));
    expenseEffect([{ account_id: bank, amount: EGP(1000) }]);
    await check('brand account');
    const a = r.body.id;

    // 2. From a partner's own pocket (odd amount, to exercise the rounding).
    r = await expense({ amount: '900.01', partner_id: P[0], description: 'B' });
    assert.equal(r.body.status, 'approved');
    expenseEffect([{ partner_id: P[0], amount: 90001 }]);
    await check('partner pocket');
    const b = r.body.id;

    // 3. Split between two partners ("split between us") and a brand account.
    const s3 = [{ partner_id: P[0], amount: EGP(1200) }, { partner_id: P[2], amount: EGP(1000.5) }, { account_id: cash, amount: EGP(299.5) }];
    r = await expense({ amount: '2500', sources: src(s3), description: 'C' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.amount, EGP(2500)); assert.ok(r.body.rows.every((x) => x.status === 'approved'), `${tag}: split under the limit is approved`);
    expenseEffect(s3);
    await check('split');
    const c = r.body.id;

    // 4. Single -> split.
    const s4 = [{ partner_id: P[1], amount: EGP(500) }, { account_id: insta, amount: EGP(500) }];
    r = await owner.patch(`/transactions/${a}`, { amount: '1000', sources: src(s4) });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.amount, EGP(1000));
    assert.ok(r.body.rows.every((x) => x.status === 'approved'));
    expenseEffect([{ account_id: bank, amount: EGP(1000) }], -1); expenseEffect(s4);
    await check('single to split');

    // 5. Split -> a different split.
    const s5 = [{ partner_id: P[2], amount: EGP(300) }, { partner_id: P[0], amount: EGP(300) }, { account_id: bank, amount: EGP(400) }];
    r = await owner.patch(`/transactions/${a}`, { amount: '1000', sources: src(s5) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    expenseEffect(s4, -1); expenseEffect(s5);
    await check('split to another split');

    // 6. Split -> one source.
    r = await owner.patch(`/transactions/${c}`, { amount: '2500', sources: src([{ account_id: bank, amount: EGP(2500) }]) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    expenseEffect(s3, -1); expenseEffect([{ account_id: bank, amount: EGP(2500) }]);
    await check('split to one source');

    // 7. Partner pocket -> brand account, and a new amount.
    r = await owner.patch(`/transactions/${b}`, { amount: '450', account_id: cash, partner_id: null });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.status, 'approved');
    expenseEffect([{ partner_id: P[0], amount: 90001 }], -1); expenseEffect([{ account_id: cash, amount: EGP(450) }]);
    await check('pocket to account');

    // 8. Delete them all: everything goes back to where it was.
    for (const [id, s] of [[a, s5], [b, [{ account_id: cash, amount: EGP(450) }]], [c, [{ account_id: bank, amount: EGP(2500) }]]]) {
      assert.equal((await owner.del(`/transactions/${id}`)).status, 200);
      expenseEffect(s, -1);
    }
    const { tx } = await check('all deleted');
    assert.equal(tx.length, 0);
  });
}

test('approval limit: over the limit waits and counts nowhere; approve counts it, reject never does; editing over the limit sends it back', async () => {
  await owner.put('/settings', { approval_threshold: '5000' });

  // Over the limit, split between partners: pending, nothing moves.
  const s = [{ partner_id: P[0], amount: EGP(3000) }, { partner_id: P[1], amount: EGP(3000) }];
  let r = await expense({ amount: '6000', sources: src(s) });
  assert.equal(r.body.amount, EGP(6000)); assert.ok(r.body.rows.every((x) => x.status === 'pending'));
  let { p } = await check('pending split');
  assert.ok(p.balances[0].pending_change > 0, 'the Partners page shows what will change');
  assert.equal((await owner.post(`/transactions/${r.body.id}/approve`, { decision: 'approved' })).status, 403, 'nobody approves their own');
  assert.equal((await other.post(`/transactions/${r.body.rows[1].id}/approve`, { decision: 'approved' })).status, 200);
  expenseEffect(s);
  await check('approved split');
  const split = r.body.id;

  // Over the limit from the bank, rejected: never counts.
  r = await expense({ amount: '7000', account_id: bank });
  assert.equal(r.body.status, 'pending');
  await check('pending single');
  assert.equal((await other.post(`/transactions/${r.body.id}/approve`, { decision: 'rejected' })).status, 200);
  await check('rejected single');
  assert.equal((await owner.del(`/transactions/${r.body.id}`)).status, 200);

  // Under the limit, then edited over it: back to waiting, and it stops counting until approved.
  r = await expense({ amount: '4000', account_id: cash });
  assert.equal(r.body.status, 'approved');
  expenseEffect([{ account_id: cash, amount: EGP(4000) }]);
  await check('under the limit');
  const e = await owner.patch(`/transactions/${r.body.id}`, { amount: '5500', account_id: cash });
  assert.equal(e.body.status, 'pending', 'the page must say it is waiting, not just "Saved"');
  expenseEffect([{ account_id: cash, amount: EGP(4000) }], -1);
  await check('edited over the limit');
  assert.equal((await other.post(`/transactions/${r.body.id}/approve`, { decision: 'approved' })).status, 200);
  expenseEffect([{ account_id: cash, amount: EGP(5500) }]);
  await check('re-approved');

  // An approved split edited over the limit waits again as a whole.
  const s2 = [{ partner_id: P[0], amount: EGP(4000) }, { account_id: bank, amount: EGP(3000) }];
  const e2 = await owner.patch(`/transactions/${split}`, { amount: '7000', sources: src(s2) });
  assert.equal(e2.status, 200, JSON.stringify(e2.body));
  assert.ok(e2.body.rows.every((x) => x.status === 'pending'));
  expenseEffect(s, -1);
  await check('split edited over the limit');
  assert.equal((await other.post(`/transactions/${split}/approve`, { decision: 'approved' })).status, 200);
  expenseEffect(s2);
  await check('split re-approved');

  for (const id of [split, r.body.id]) assert.equal((await owner.del(`/transactions/${id}`)).status, 200);
  expenseEffect(s2, -1); expenseEffect([{ account_id: cash, amount: EGP(5500) }], -1);
  await owner.put('/settings', { approval_threshold: '' });
  await check('cleaned up');
});

test('income, transfer, capital in, withdrawal, settlement, profit payout', async () => {
  let r = await owner.post('/transactions', { kind: 'income', date: DAY, amount: '2000', account_id: bank });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  addAcc(bank, EGP(2000));
  await check('income');

  r = await owner.post('/transactions', { kind: 'transfer', date: DAY, amount: '750.25', account_id: bank, to_account_id: cash });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  addAcc(bank, -75025); addAcc(cash, 75025);
  await check('transfer');

  r = await owner.post('/transactions', { kind: 'capital_in', date: DAY, amount: '3000', partner_id: P[1], account_id: bank });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  addAcc(bank, EGP(3000)); addContrib(P[1], EGP(3000));
  await check('capital in');

  r = await owner.post('/transactions', { kind: 'withdrawal', date: DAY, amount: '300', partner_id: P[2], account_id: cash });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  addAcc(cash, -EGP(300)); addContrib(P[2], -EGP(300));
  await check('withdrawal');

  r = await owner.post('/transactions', { kind: 'settlement', date: DAY, amount: '100', partner_id: P[0], to_partner_id: P[1] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  addSettle(P[0], EGP(100)); addSettle(P[1], -EGP(100));
  await check('settlement');

  r = await owner.post('/distributions', { date: DAY, amount: '1500', account_id: bank });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  addAcc(bank, -EGP(1500)); // shared exactly by the plan: partner balances do not move
  await check('profit payout');

  const p = (await owner.get('/partners')).body;
  assert.ok(p.checks.every((c) => c.level !== 'bad'), JSON.stringify(p.checks));
});

// Production rounds, pack cost, couriers and automatic order money, end to end (spec: production-rounds-and-couriers,
// worked examples A3, A4, B, C3 and section 8c). Every expected number is worked out by hand here; the test reads the
// books just before it and asserts changes from there, because the earlier tests in this file use November.
test('round → payments → sales → delivery: every number by hand', async () => {
  const { db } = await import('../server/db.js');
  const { syncOrderMoney, orderMoneySettings, saveOrderMoneySettings } = await import('../server/ordermoney.js');
  const accounts = async () => new Map((await owner.get('/accounts')).body.accounts.map((a) => [a.id, a.balance]));
  const pnlFor = async () => (await owner.get('/reports/pnl?from=2026-12-01&to=2026-12-31')).body.pnl;
  const partnerNet = async (pid) => (await owner.get('/partners')).body.balances.find((b) => b.partner_id === pid).net;
  const roundOf = async (id) => (await owner.get('/batches')).body.batches.find((b) => b.id === id);

  // Set-up: the pack switch day explicit (on or before 2026-12-20), order money on with explicit Accurate and accounts.
  assert.equal((await owner.put('/settings/cost-switch', { date: '2026-12-01' })).status, 200);
  const all = (await owner.get('/accounts')).body.accounts;
  const courierAcc = all.find((a) => a.kind === 'courier').id;
  const instapayAcc = all.find((a) => a.kind === 'instapay').id;
  const productionCat = (await owner.get('/categories')).body.categories.find((c) => c.pnl_type === 'inventory').id;
  await db.query("insert into products(id, title, status, source) values ('es-black', 'Es Black boxer', 'active', 'manual'), ('es-white', 'Es White boxer', 'active', 'manual'), ('es-pack', 'Build Your Own Pack (3 Pack)', 'active', 'manual')");
  await db.query("insert into variants(id, product_id, title, price, source) values ('es-black:m', 'es-black', 'Black / M', 40000, 'manual'), ('es-white:m', 'es-white', 'White / M', 40000, 'manual'), ('es-pack:d', 'es-pack', 'Default Title', 90000, 'manual')");
  assert.equal((await owner.post('/products/es-black/costs', { effective_from: '2026-11-01', unit_cost: '110.00' })).status, 200);
  const on = await owner.put('/order-money/settings', { on: true, instapay_account_id: instapayAcc, courier_account_id: courierAcc });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  // The switch-on moment is real time; pin it before the test's deliveries so the test does not depend on today's date.
  await saveOrderMoneySettings({ ...(await orderMoneySettings()), from: '2026-12-01T00:00:00.000Z' });

  // 1. The spec round: Black 300 planned, White 200; five cost lines, 61,000.00 in all.
  const created = await owner.post('/batches', { name: 'Restock Dec 2026', status: 'in_production',
    outputs: [{ product_id: 'es-black', planned: 300 }, { product_id: 'es-white', planned: 200 }],
    costs: [
      { label: 'Fabric', supplier: 'Fabric Shop', amount: '38000.00' },
      { label: 'Straps & elastic', amount: '9000.00' },
      { label: 'Sewing', supplier: 'Sewing Workshop', amount: '10000.00' },
      { label: 'Labels & tags', amount: '2520.00' },
      { label: 'Black dye extra', amount: '1480.00', product_id: 'es-black' },
    ] });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const roundId = created.body.id;
  const fabric = (await roundOf(roundId)).costs.find((c) => c.label === 'Fabric');
  const sewing = (await roundOf(roundId)).costs.find((c) => c.label === 'Sewing');
  assert.equal((await roundOf(roundId)).total_cost, 6100000);

  // 2. Fabric 10,000 from owner A's pocket; Sewing 10,000 from the bank. Measured around both payments.
  const beforeAcc = await accounts();
  const beforeOpex = (await pnlFor()).opex;
  const beforeA = await partnerNet(P[0]);
  const beforeB = await partnerNet(P[1]);
  const beforeC = await partnerNet(P[2]);
  const pocket = await owner.post('/transactions', { kind: 'expense', date: '2026-12-05', amount: '10000.00', category_id: productionCat, partner_id: P[0], batch_cost_id: fabric.id });
  assert.equal(pocket.status, 200, JSON.stringify(pocket.body));
  assert.equal(pocket.body.batch_id, roundId);
  const bank2 = await owner.post('/transactions', { kind: 'expense', date: '2026-12-05', amount: '10000.00', category_id: productionCat, account_id: bank, batch_cost_id: sewing.id });
  assert.equal(bank2.status, 200, JSON.stringify(bank2.body));
  const afterAcc = await accounts();
  assert.equal(afterAcc.get(bank) - beforeAcc.get(bank), -1000000, 'the bank pays Sewing: -10,000.00');
  assert.equal((await pnlFor()).opex, beforeOpex, 'P&L running costs unchanged: payments are stock purchases');
  // Partner A paid 1,000,000 piastres (10,000.00) from a pocket; 1,000,000 is split three ways (MONEY_RULES 5: each share is
  // 333,333 or 333,334, the extra piastre rotates). So A moves by 1,000,000 - share_A = 666,666 or 666,667 (666,666.67
  // exact), B and C by -333,333 or -333,334 each. The three moves always add up to exactly 0 (partner balances net to 0).
  const dA = (await partnerNet(P[0])) - beforeA;
  const dB = (await partnerNet(P[1])) - beforeB;
  const dC = (await partnerNet(P[2])) - beforeC;
  assert.ok([666666, 666667].includes(dA), `partner A moves by +6,666.66 or +6,666.67, got ${dA}`);
  assert.ok([-333333, -333334].includes(dB), `partner B owes a third, got ${dB}`);
  assert.ok([-333333, -333334].includes(dC), `partner C owes a third, got ${dC}`);
  assert.equal(dA + dB + dC, 0, 'the three partner moves add up to exactly 0; the bank payment moves no partner');
  const lines = (await roundOf(roundId)).costs;
  assert.equal(lines.find((c) => c.label === 'Fabric').paid, 1000000);
  assert.equal(lines.find((c) => c.label === 'Sewing').paid, 1000000);

  // 3. Receive on 2026-12-15 with 40 Black pieces before the round, none of White.
  const got = await owner.post(`/batches/${roundId}/receive`, { received_at: '2026-12-15', outputs: [
    { product_id: 'es-black', good: 296, before: 40 }, { product_id: 'es-white', good: 200, before: 0 }] });
  assert.equal(got.status, 200, JSON.stringify(got.body));
  const black = got.body.rows.find((r) => r.product_id === 'es-black');
  const white = got.body.rows.find((r) => r.product_id === 'es-white');
  assert.equal(black.round_cost, 12500, 'Black: 120.00 + 1,480 / 296 = 125.00');
  assert.equal(white.round_cost, 12000, 'White: 120.00');
  assert.equal(black.new_avg, 12321, '(40 x 110.00 + 296 x 125.00) / 336 = 123.21');
  assert.equal(white.new_avg, 12000);

  // 4. Sales on 2026-12-20: a Black single (400.00 + 105.00 shipping) and a build-your-own pack of 3 (900.00 + 105.00).
  const cogsBefore = (await pnlFor()).cogs;
  const order = (id, name, total, lineSql) => db.query(
    `insert into orders(id, name, created_at, local_date, subtotal, shipping, shipping_paid, total, governorate, fulfilled_at, fulfillment_status,
       delivered_at, financial_status, payment_method, source, purpose)
     values ($1, $2, '2026-12-20T10:00:00Z', '2026-12-20', $3, 10500, 10500, $4, 'Cairo', '2026-12-20T10:00:00Z', 'fulfilled',
       '2026-12-21T12:00:00Z', 'pending', 'Cash on delivery', 'shopify', 'sale')`, [id, name, total - 10500, total]);
  await order('es-o1', '#es1', 50500);
  await db.query("insert into order_items(id, order_id, product_id, variant_id, title, variant_title, quantity, price, refunded_quantity) values ('es-l1', 'es-o1', 'es-black', 'es-black:m', 'Es Black boxer', 'Black / M', 1, 40000, 0)");
  await order('es-o2', '#es2', 100500);
  await db.query("insert into order_items(id, order_id, product_id, variant_id, title, variant_title, quantity, price, refunded_quantity, properties) values ('es-l2', 'es-o2', 'es-pack', 'es-pack:d', 'Build Your Own Pack (3 Pack)', null, 1, 90000, 0, $1::jsonb)",
    [JSON.stringify({ 'Item 1': 'Es Black boxer (Black / M)', 'Item 2': 'Es Black boxer (Black / M)', 'Item 3': 'Es White boxer (White / M)' })]);
  const cogsAfter = (await pnlFor()).cogs;
  assert.equal(cogsAfter - cogsBefore, 48963, 'P&L COGS for December: 12,321 + 36,642 = 48,963 (489.63)');

  // 5. Delivered Monday 2026-12-21 through Shopify, Accurate in Cairo (75.00). Automatic money: sale, fee, then the transfer.
  const courierBefore = (await accounts()).get(courierAcc);
  const instapayBefore = (await accounts()).get(instapayAcc);
  const shipping = (await owner.get('/couriers/shipping-profit?from=2026-12-01&to=2026-12-31')).body;
  for (const id of ['es-o1', 'es-o2']) assert.equal(shipping.orders.find((o) => o.id === id).profit, 3000, `${id}: 105.00 paid - 75.00 courier = +30.00`);
  await syncOrderMoney({ today: '2026-12-21' }); // delivered, transfers not due yet (3 working days)
  // Each order's entries on their own: the sale into the courier account and the Accurate fee taken out of it.
  const auto = async (id, part) => (await db.rows('select kind, amount, account_id, date::text as d from transactions where reference = $1 and deleted_at is null', [`auto:${id}:${part}`])).map((r) => ({ ...r, amount: Number(r.amount), account_id: Number(r.account_id) }));
  assert.deepEqual(await auto('es-o1', 'cod'), [{ kind: 'sale', amount: 50500, account_id: courierAcc, d: '2026-12-21' }], 'es-o1: +505.00 held by the courier');
  assert.deepEqual(await auto('es-o1', 'cod_fee'), [{ kind: 'expense', amount: 7500, account_id: courierAcc, d: '2026-12-21' }], 'es-o1: -75.00 Accurate fee');
  assert.deepEqual(await auto('es-o2', 'cod'), [{ kind: 'sale', amount: 100500, account_id: courierAcc, d: '2026-12-21' }], 'es-o2: +1,005.00 held by the courier');
  assert.deepEqual(await auto('es-o2', 'cod_fee'), [{ kind: 'expense', amount: 7500, account_id: courierAcc, d: '2026-12-21' }], 'es-o2: -75.00 Accurate fee');
  assert.equal((await accounts()).get(courierAcc) - courierBefore, 50500 - 7500 + 100500 - 7500, 'courier account: +136,000 in total');
  assert.equal((await accounts()).get(instapayAcc), instapayBefore, 'nothing transferred yet');
  // Friday and Saturday are off: Monday + 3 working days = Thursday 2026-12-24.
  await syncOrderMoney({ today: '2026-12-24' });
  assert.deepEqual(await auto('es-o1', 'cod_payout'), [{ kind: 'transfer', amount: 43000, account_id: courierAcc, d: '2026-12-24' }], 'es-o1: 505.00 - 75.00 = 430.00 to InstaPay');
  assert.deepEqual(await auto('es-o2', 'cod_payout'), [{ kind: 'transfer', amount: 93000, account_id: courierAcc, d: '2026-12-24' }], 'es-o2: 1,005.00 - 75.00 = 930.00 to InstaPay');
  assert.equal((await accounts()).get(courierAcc), courierBefore, 'the courier account is back where it started');
  assert.equal((await accounts()).get(instapayAcc) - instapayBefore, 43000 + 93000);
});
