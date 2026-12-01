// Partner money end to end: real Express app, real SQL, in-memory Postgres.
// Amounts in responses are piastres: 300000 = 3,000.00 EGP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-partners-test-'));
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

const owner = client();
let other; // a second owner, to approve the first one's expenses
let P, bank, cash, ads;
const nets = async () => (await owner.get('/partners')).body.balances.map((b) => b.net);
const EGP = (x) => Math.round(x * 100);

test('setup: sign in, three equal partners, accounts and an ads category', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const p = (await owner.get('/partners')).body;
  P = p.partners.map((x) => x.id);
  assert.deepEqual(p.plans[0].items.map((i) => i.bp), [3333, 3333, 3333]);
  const accounts = (await owner.get('/accounts')).body.accounts;
  bank = accounts.find((a) => a.kind === 'bank').id;
  cash = accounts.find((a) => a.kind === 'cash').id;
  ads = (await owner.get('/categories')).body.categories.find((c) => c.pnl_type === 'opex').id;
  const u = await owner.post('/users', { email: 'p2@test.local', name: 'Owner 2', role: 'owner', partner_id: P[1] });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  other = client();
  assert.equal((await other.post('/auth/login', { email: 'p2@test.local', password: u.body.temporary_password })).status, 200);
  assert.ok(p.checks.every((c) => c.level === 'ok'), JSON.stringify(p.checks));
});

let splitId;
test('split expense: Meta ads 3,000 = Partner 1 2,000 + Bank 1,000', async () => {
  const bad1 = await owner.post('/transactions', { kind: 'expense', date: '2026-11-10', amount: '3000', category_id: ads, sources: [{ partner_id: P[0], amount: '2000' }, { account_id: bank, amount: '900' }] });
  assert.equal(bad1.status, 400); assert.match(bad1.body.error, /add up/);
  const bad2 = await owner.post('/transactions', { kind: 'expense', date: '2026-11-10', amount: '3000', category_id: ads, sources: [{ partner_id: P[0], amount: '1500' }, { partner_id: P[0], amount: '1500' }] });
  assert.equal(bad2.status, 400); assert.match(bad2.body.error, /twice/);
  const bad3 = await owner.post('/transactions', { kind: 'expense', date: '2026-11-10', amount: '3000', category_id: ads, sources: [{ partner_id: P[0], account_id: bank, amount: '1500' }, { account_id: cash, amount: '1500' }] });
  assert.equal(bad3.status, 400);

  const r = await owner.post('/transactions', { kind: 'expense', date: '2026-11-10', amount: '3000', category_id: ads, description: 'Meta ads', sources: [{ partner_id: P[0], amount: '2000' }, { account_id: bank, amount: '1000' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rows.length, 2);
  assert.ok(r.body.group_id);
  splitId = r.body.id;
  const list = (await owner.get('/transactions?kind=expense')).body.transactions.filter((t) => t.group_id === r.body.group_id);
  assert.equal(list.length, 2);
  assert.equal(list.reduce((s, t) => s + t.amount, 0), EGP(3000));
  const n = await nets();
  assert.equal(n.reduce((s, x) => s + x, 0), 0);
  assert.ok(Math.abs(n[0] - 133333) <= 1 && Math.abs(n[1] + 66667) <= 1 && Math.abs(n[2] + 66667) <= 1, String(n));
  const acc = (await owner.get('/accounts')).body.accounts.find((a) => a.id === bank);
  assert.equal(acc.balance, -EGP(1000));
});

test('editing a split expense changes it as a whole', async () => {
  const no = await owner.patch(`/transactions/${splitId}`, { amount: '5000' });
  assert.equal(no.status, 400); assert.match(no.body.error, /sources/);
  const e = await owner.patch(`/transactions/${splitId}`, { description: 'Meta ads Nov', sources: [{ partner_id: P[1], amount: '1500' }, { account_id: bank, amount: '1000' }, { account_id: cash, amount: '500' }] });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.rows.length, 3);
  assert.ok(e.body.rows.every((x) => x.description === 'Meta ads Nov' && x.group_id === e.body.rows[0].group_id));
  assert.equal(e.body.rows[0].id, splitId, 'the first row (with the receipts) is kept');
  const n = await nets();
  assert.ok(Math.abs(n[1] - 100000) <= 1 && Math.abs(n[0] + 50000) <= 1, String(n));
  // Back to one source: the rest are removed and it is a normal expense again.
  const one = await owner.patch(`/transactions/${splitId}`, { sources: [{ account_id: bank, amount: '3000' }] });
  assert.equal(one.status, 200, JSON.stringify(one.body));
  const rows = (await owner.get('/transactions?kind=expense')).body.transactions.filter((t) => t.description === 'Meta ads Nov');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].group_id, null);
  assert.deepEqual(await nets(), [0, 0, 0]);
  // And split again, then delete one row: the whole expense goes.
  const again = await owner.patch(`/transactions/${splitId}`, { sources: [{ partner_id: P[0], amount: '1000' }, { account_id: bank, amount: '2000' }] });
  assert.equal(again.status, 200);
  const d = await owner.del(`/transactions/${again.body.rows[1].id}`);
  assert.equal(d.status, 200); assert.equal(d.body.deleted, 2);
  assert.deepEqual(await nets(), [0, 0, 0]);
});

test('a split expense waits for approval as a whole and is approved as a whole', async () => {
  assert.equal((await owner.put('/settings', { approval_threshold: '2500' })).status, 200);
  const r = await owner.post('/transactions', { kind: 'expense', date: '2026-11-11', amount: '3000', category_id: ads, sources: [{ partner_id: P[0], amount: '2000' }, { partner_id: P[2], amount: '1000' }] });
  assert.ok(r.body.rows.every((x) => x.status === 'pending'));
  let p = (await owner.get('/partners')).body;
  assert.deepEqual(p.balances.map((b) => b.net), [0, 0, 0], 'pending counts nowhere');
  assert.ok(p.balances[0].pending_change > 0);
  assert.equal(p.checks.find((c) => c.key === 'pending').level, 'warn');
  assert.equal((await other.post(`/transactions/${r.body.rows[1].id}/approve`, { decision: 'approved' })).status, 200);
  const rows = (await owner.get('/transactions?kind=expense')).body.transactions.filter((t) => t.group_id === r.body.group_id);
  assert.ok(rows.every((x) => x.status === 'approved'));
  p = (await owner.get('/partners')).body;
  assert.deepEqual(p.balances.map((b) => b.net), [EGP(1000), EGP(-1000), 0]);
  await owner.del(`/transactions/${r.body.id}`);
  await owner.put('/settings', { approval_threshold: '' });
});

test('a split expense under the approval limit is counted at once, with its true total', async () => {
  assert.equal((await owner.put('/settings', { approval_threshold: '2500' })).status, 200);
  const r = await owner.post('/transactions', { kind: 'expense', date: '2026-11-11', amount: '2000', category_id: ads, sources: [{ partner_id: P[0], amount: '1000' }, { partner_id: P[1], amount: '1000' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.amount, EGP(2000), 'the reply carries the total in piastres, not 100 times it');
  assert.ok(r.body.rows.every((x) => x.status === 'approved'), 'a 2,000 EGP split is under the 2,500 limit');
  // Editing it (still under the limit) keeps it approved.
  const e = await owner.patch(`/transactions/${r.body.id}`, { amount: '2400', sources: [{ partner_id: P[0], amount: '1200' }, { partner_id: P[1], amount: '1200' }] });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.amount, EGP(2400));
  assert.ok(e.body.rows.every((x) => x.status === 'approved'));
  await owner.del(`/transactions/${r.body.id}`);
  await owner.put('/settings', { approval_threshold: '' });
  assert.deepEqual(await nets(), [0, 0, 0]);
});

test('equal capital: Partner 1 puts 30,000 in the bank; the others top up 30,000 each and all are even', async () => {
  await owner.post('/transactions', { kind: 'capital_in', date: '2026-11-12', amount: '30000', partner_id: P[0], account_id: bank });
  const p = (await owner.get('/partners')).body;
  assert.deepEqual(p.balances.map((b) => b.net), [EGP(20000), EGP(-10000), EGP(-10000)]);
  const plan = p.even_up.in;
  assert.ok(plan.possible);
  assert.deepEqual(plan.parts.map((x) => [x.partner_id, x.amount]), [[P[1], EGP(30000)], [P[2], EGP(30000)]]);
  const body = { direction: 'in', date: p.even_up.date, account_id: bank, group_id: plan.group_id, parts: plan.parts };
  // Tampered amounts are refused.
  const t = await owner.post('/partners/even-up', { ...body, parts: plan.parts.map((x) => ({ ...x, amount: x.amount - 1 })) });
  assert.equal(t.status, 409);
  const ok = await owner.post('/partners/even-up', body);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(await nets(), [0, 0, 0]);
  assert.equal((await owner.post('/partners/even-up', body)).status, 400, 'cannot record the same round twice');
  const acc = (await owner.get('/accounts')).body.accounts.find((a) => a.id === bank);
  assert.equal(acc.balance, EGP(90000), 'the deleted split expense no longer touches the bank; three deposits of 30,000');
});

test('Meta ads 3,000 by Partner 1, then the brand pays them back', async () => {
  await owner.post('/transactions', { kind: 'expense', date: '2026-11-13', amount: '3000', category_id: ads, partner_id: P[0], description: 'Meta ads' });
  const p = (await owner.get('/partners')).body;
  assert.deepEqual(p.balances.map((b) => b.net), [EGP(2000), EGP(-1000), EGP(-1000)]);
  assert.deepEqual(p.even_up.out.parts.map((x) => [x.partner_id, x.amount]), [[P[0], EGP(3000)]]);
  assert.deepEqual(p.settle.map((x) => [x.from_partner_id, x.to_partner_id, x.amount]), [[P[1], P[0], EGP(1000)], [P[2], P[0], EGP(1000)]]);
  // Not enough in the cash box: refused with a clear message.
  const poor = await owner.post('/partners/even-up', { direction: 'out', date: p.even_up.date, account_id: cash, group_id: p.even_up.out.group_id, parts: p.even_up.out.parts });
  assert.equal(poor.status, 400); assert.match(poor.body.error, /less than/);
  const ok = await owner.post('/partners/even-up', { direction: 'out', date: p.even_up.date, account_id: bank, group_id: p.even_up.out.group_id, parts: p.even_up.out.parts });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(await nets(), [0, 0, 0]);
});

test('statement: every line explained, opening + lines = closing = balance', async () => {
  await owner.post('/transactions', { kind: 'expense', date: '2026-11-20', amount: '600', category_id: ads, partner_id: P[2], description: 'Boosted post' });
  const p = (await owner.get('/partners')).body;
  for (const b of p.balances) {
    const all = (await owner.get(`/partners/${b.partner_id}/statement`)).body;
    assert.equal(all.closing, b.net);
    assert.equal(all.lines.at(-1).balance, b.net);
    const part = (await owner.get(`/partners/${b.partner_id}/statement?from=2026-11-13&to=2026-11-30`)).body;
    assert.equal(part.opening + part.lines.reduce((s, l) => s + l.effect, 0), part.closing);
    assert.equal(part.closing, b.net);
  }
  const s1 = (await owner.get(`/partners/${P[0]}/statement?from=2026-11-20&to=2026-11-20`)).body; // a fixed day, so other tests' "today" rows never fall inside
  assert.equal(s1.lines.length, 1);
  assert.equal(s1.lines[0].paid, 0);
  assert.equal(s1.lines[0].share, EGP(200));
  assert.equal(s1.lines[0].sources[0].partner_id, P[2]);
  assert.equal(s1.lines[0].category_name !== null, true);
  assert.equal((await owner.get('/partners/999/statement')).status, 404);
});

test('profit payout keeps balances exactly as they were and is one group', async () => {
  const before = await nets();
  const d = await owner.post('/distributions', { date: '2026-11-21', amount: '10000.01', account_id: bank });
  assert.equal(d.status, 200);
  assert.equal(Object.values(d.body.parts).reduce((s, x) => s + x, 0), 1000001);
  assert.deepEqual(await nets(), before);
  const rows = (await owner.get('/transactions?kind=withdrawal')).body.transactions.filter((t) => t.subtype === 'profit');
  assert.equal(new Set(rows.map((t) => t.group_id)).size, 1);
});

test('month close counts a split expense once: a receipt on any part counts, waiting counts as one', async () => {
  const r = await owner.post('/transactions', { kind: 'expense', date: '2026-10-05', amount: '3000', category_id: ads, description: 'October ads', sources: [{ partner_id: P[0], amount: '2000' }, { account_id: bank, amount: '1000' }] });
  assert.equal(r.status, 200);
  let check = (await owner.get('/locks/2026-10/check')).body;
  assert.ok(check.issues.some((i) => /1 expense has no receipt/.test(i.text)), JSON.stringify(check.issues));
  // Upload a receipt to the first part only.
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1' }, body: JSON.stringify({ email: 'owner@test.local', password: 'owner-password-123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.from('%PDF-1.4\n%test\n')], { type: 'application/pdf' }), 'receipt.pdf');
  const up = await fetch(`${base}/transactions/${r.body.id}/attachments`, { method: 'POST', headers: { 'X-IVY-Admin': '1', Cookie: cookie }, body: fd });
  assert.equal(up.status, 200);
  check = (await owner.get('/locks/2026-10/check')).body;
  assert.ok(!check.issues.some((i) => /no receipt/.test(i.text)), JSON.stringify(check.issues));
  // A waiting split expense is one expense to approve, not two.
  await owner.put('/settings', { approval_threshold: '100' });
  const w = await owner.post('/transactions', { kind: 'expense', date: '2026-10-06', amount: '500', category_id: ads, sources: [{ partner_id: P[1], amount: '300' }, { account_id: bank, amount: '200' }] });
  check = (await owner.get('/locks/2026-10/check')).body;
  assert.equal(check.pending.length, 1);
  assert.equal(check.pending[0].amount, EGP(500));
  await owner.put('/settings', { approval_threshold: '' });
  await owner.del(`/transactions/${w.body.id}`);
  await owner.del(`/transactions/${r.body.id}`);
});

test('the books check is clean at the end', async () => {
  const p = (await owner.get('/partners')).body;
  assert.equal(p.balances.reduce((s, b) => s + b.net, 0), 0);
  for (const key of ['zero_sum', 'statements', 'sources', 'groups', 'accounts', 'pending']) assert.equal(p.checks.find((c) => c.key === key).level, 'ok', key);
  assert.equal(p.balances[0].net_exact, undefined, 'internal numbers are not sent');
});
