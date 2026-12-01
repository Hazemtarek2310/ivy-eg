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
