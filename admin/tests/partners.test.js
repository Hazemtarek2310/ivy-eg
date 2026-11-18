// Partner money: worked examples (checkable with a calculator) and a randomised stress test.
// Amounts are piastres: 300000 = 3,000.00 EGP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocate, seedOf, partnerBalances, partnerEntries, partnerStatement, evenUpPlan, bestEvenUp, settleUp,
  accountBalances, profitAndLoss, checkBooks, planAt,
} from '../server/money.js';

const P = [{ id: 1, name: 'Partner 1' }, { id: 2, name: 'Partner 2' }, { id: 3, name: 'Partner 3' }];
// The real default plan: 33.33% each, stored as 3333 basis points each, which is exactly one third.
const THIRDS = [{ effective_from: '2026-01-01', items: [{ partner_id: 1, bp: 3333 }, { partner_id: 2, bp: 3333 }, { partner_id: 3, bp: 3333 }] }];
let nextId = 1;
const tx = (o) => ({ id: nextId++, status: 'approved', deleted_at: null, date: '2026-11-10', ...o });
const nets = (t, plans = THIRDS, partners = P) => partnerBalances(t, plans, partners).map((b) => b.net);
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const EGP = (x) => Math.round(x * 100);

/** Turn an even-up plan into the rows the server would record. */
function record(plan, direction, account_id = 1, date = '2026-11-10') {
  return plan.parts.map((p) => tx({ kind: direction === 'in' ? 'capital_in' : 'withdrawal', subtype: direction === 'in' ? 'top_up' : 'pay_back',
    partner_id: p.partner_id, account_id, amount: p.amount, group_id: plan.group_id, date }));
}
const ids = (n) => Array.from({ length: n }, (_, i) => `group-${i}`);
const planFor = (t, direction, plans = THIRDS, partners = P, date = '2026-11-10') =>
  bestEvenUp(partnerBalances(t, plans, partners), planAt(plans, date), direction, ids(12));

// ---------------- Worked examples ----------------

test('Meta ads 3,000 paid by Partner 1 personally: the other two each owe 1,000', () => {
  const t = [tx({ kind: 'expense', partner_id: 1, amount: EGP(3000), category_id: 1 })];
  assert.deepEqual(nets(t), [EGP(2000), EGP(-1000), EGP(-1000)]);
});

test('equal capital: Partner 1 puts 30,000 in the bank, the others each still have 30,000 to put in', () => {
  const t = [tx({ kind: 'capital_in', partner_id: 1, account_id: 1, amount: EGP(30000) })];
  assert.deepEqual(nets(t), [EGP(20000), EGP(-10000), EGP(-10000)]);
  const plan = planFor(t, 'in');
  assert.ok(plan.possible);
  assert.deepEqual(plan.parts.map((p) => [p.partner_id, p.amount]), [[2, EGP(30000)], [3, EGP(30000)]]);
  assert.deepEqual(nets([...t, ...record(plan, 'in')]), [0, 0, 0]);
});

test('Meta ads 3,000 by Partner 1, evened up three ways, each ends at exactly zero', () => {
  const base = [tx({ kind: 'expense', partner_id: 1, amount: EGP(3000), category_id: 1 })];
  // a) the brand pays Partner 1 back 3,000
  const out = planFor(base, 'out');
  assert.deepEqual(out.parts.map((p) => [p.partner_id, p.amount]), [[1, EGP(3000)]]);
  assert.deepEqual(nets([...base, ...record(out, 'out')]), [0, 0, 0]);
  // b) the other two put 3,000 each into the brand (now all three have put in 3,000)
  const inn = planFor(base, 'in');
  assert.deepEqual(inn.parts.map((p) => [p.partner_id, p.amount]), [[2, EGP(3000)], [3, EGP(3000)]]);
  assert.deepEqual(nets([...base, ...record(inn, 'in')]), [0, 0, 0]);
  // c) the other two pay Partner 1 1,000 each
  const pay = settleUp(partnerBalances(base, THIRDS, P));
  assert.deepEqual(pay.map((s) => [s.from_partner_id, s.to_partner_id, s.amount]), [[2, 1, EGP(1000)], [3, 1, EGP(1000)]]);
  const settled = pay.map((s) => tx({ kind: 'settlement', partner_id: s.from_partner_id, to_partner_id: s.to_partner_id, amount: s.amount }));
  assert.deepEqual(nets([...base, ...settled]), [0, 0, 0]);
});

test('paying back twice is never hidden: settle up AND a brand pay-back shows Partner 1 now owes', () => {
  const t = [
    tx({ kind: 'expense', partner_id: 1, amount: EGP(3000), category_id: 1 }),
    tx({ kind: 'settlement', partner_id: 2, to_partner_id: 1, amount: EGP(1000) }),
    tx({ kind: 'settlement', partner_id: 3, to_partner_id: 1, amount: EGP(1000) }),
    tx({ kind: 'withdrawal', subtype: 'reimbursement', partner_id: 1, account_id: 1, amount: EGP(3000) }),
  ];
  assert.deepEqual(nets(t), [EGP(-2000), EGP(1000), EGP(1000)]);
});

test('Partner 1 takes 5,000 for themselves: put it back, or the others take the same, or pay 1,666.67 each', () => {
  const t = [tx({ kind: 'withdrawal', subtype: 'drawings', partner_id: 1, account_id: 1, amount: EGP(5000) })];
  const n = nets(t);
  assert.equal(sum(n), 0);
  // Partner 1: took 5,000, their share of it is 1,666.67, so they are 3,333.33 behind; the others 1,666.67 ahead each.
  assert.ok(Math.abs(n[0] + 333333) <= 1, String(n));
  assert.ok(Math.abs(n[1] - 166667) <= 1 && Math.abs(n[2] - 166667) <= 1);
  const back = planFor(t, 'in');
  assert.deepEqual(back.parts.map((p) => [p.partner_id, p.amount]), [[1, EGP(5000)]]);
  assert.deepEqual(nets([...t, ...record(back, 'in')]), [0, 0, 0]);
  const same = planFor(t, 'out');
  assert.deepEqual(same.parts.map((p) => [p.partner_id, p.amount]), [[2, EGP(5000)], [3, EGP(5000)]]);
  assert.deepEqual(nets([...t, ...record(same, 'out')]), [0, 0, 0]);
  const pay = settleUp(partnerBalances(t, THIRDS, P));
  assert.equal(sum(pay.map((s) => s.amount)), -n[0]);
  assert.ok(pay.every((s) => s.from_partner_id === 1 && Math.abs(s.amount - 166667) <= 1));
});

test('profit payout of 10,000.01 splits by shares and leaves balances exactly unchanged', () => {
  const before = [tx({ kind: 'expense', partner_id: 2, amount: 77777, category_id: 1 })];
  const g = 'payout-1';
  const parts = allocate(1000001, THIRDS[0].items, seedOf(g));
  assert.equal(sum([...parts.values()]), 1000001);
  const payout = [...parts].map(([pid, amount]) => tx({ kind: 'withdrawal', subtype: 'profit', partner_id: pid, account_id: 1, amount, group_id: g }));
  assert.deepEqual(nets([...before, ...payout]), nets(before));
});

test('split expense: Meta ads 3,000 = Partner 1 2,000 + Bank 1,000', () => {
  const g = 'split-1';
  const t = [
    tx({ kind: 'expense', partner_id: 1, amount: EGP(2000), category_id: 1, group_id: g, subtype: 'split' }),
    tx({ kind: 'expense', account_id: 1, amount: EGP(1000), category_id: 1, group_id: g, subtype: 'split' }),
  ];
  // Only Partner 1's 2,000 came from a pocket: they are owed 2/3 of it, the others 1/3 each.
  const n = nets(t);
  assert.equal(sum(n), 0);
  assert.ok(Math.abs(n[0] - 133333) <= 1 && Math.abs(n[1] + 66667) <= 1 && Math.abs(n[2] + 66667) <= 1, String(n));
  // Profit sees one 3,000 expense; the bank lost 1,000.
  const pnl = profitAndLoss({ orders: [], items: [], costs: [], transactions: t, categories: [{ id: 1, name: 'Ads', pnl_type: 'opex' }], from: '2026-11-01', to: '2026-11-30' });
  assert.equal(pnl.opex, EGP(3000));
  assert.equal(accountBalances([{ id: 1, name: 'Bank', opening_balance: 0 }], t)[0].balance, -EGP(1000));
  // The statement shows it as one line.
  const st = partnerStatement(partnerEntries(t, THIRDS), 1);
  assert.equal(st.lines.length, 1);
  assert.equal(st.lines[0].amount, EGP(3000));
  assert.equal(st.lines[0].paid, EGP(2000));
});

test('an expense paid only from a brand account changes nobody\'s balance', () => {
  const t = [tx({ kind: 'expense', account_id: 1, amount: EGP(12345), category_id: 1 })];
  assert.deepEqual(nets(t), [0, 0, 0]);
  assert.equal(partnerEntries(t, THIRDS).length, 0);
});

test('a fourth partner joins on 1 Dec for 25%, old costs keep the thirds', () => {
  const P4 = [...P, { id: 4, name: 'Partner 4' }];
  const plans = [...THIRDS, { effective_from: '2026-12-01', items: [1, 2, 3, 4].map((id) => ({ partner_id: id, bp: 2500 })) }];
  const t = [
    tx({ kind: 'expense', partner_id: 1, amount: EGP(3000), date: '2026-11-20', category_id: 1 }),
    tx({ kind: 'expense', partner_id: 1, amount: EGP(4000), date: '2026-12-05', category_id: 1 }),
  ];
  assert.deepEqual(nets(t, plans, P4), [EGP(2000 + 3000), EGP(-1000 - 1000), EGP(-1000 - 1000), EGP(-1000)]);
  const plan = bestEvenUp(partnerBalances(t, plans, P4), planAt(plans, '2026-12-10'), 'in', ids(12));
  assert.deepEqual(nets([...t, ...record(plan, 'in', 1, '2026-12-10')], plans, P4), [0, 0, 0, 0]);
});

test('a partner with no share any more can only be evened up by paying directly', () => {
  const P4 = [...P, { id: 4, name: 'Partner 4' }];
  const plans = [{ effective_from: '2026-01-01', items: [1, 2, 3, 4].map((id) => ({ partner_id: id, bp: 2500 })) }, { effective_from: '2026-12-01', items: THIRDS[0].items }];
  const t = [tx({ kind: 'expense', partner_id: 4, amount: EGP(4000), date: '2026-11-20', category_id: 1 })];
  const b = partnerBalances(t, plans, P4);
  const p = evenUpPlan(b, planAt(plans, '2026-12-10'), 1, 'in');
  assert.equal(p.possible, false);
  assert.match(p.reason, /Partner 4/);
  assert.ok(evenUpPlan(b, planAt(plans, '2026-12-10'), 1, 'out').possible); // the brand can pay them back
  const pay = settleUp(b);
  assert.deepEqual(nets([...t, ...pay.map((s) => tx({ kind: 'settlement', partner_id: s.from_partner_id, to_partner_id: s.to_partner_id, amount: s.amount }))], plans, P4), [0, 0, 0, 0]);
});

test('statement: opening balance + lines = closing = the card balance, for any date range', () => {
  const t = [
    tx({ kind: 'expense', partner_id: 1, amount: EGP(3000), date: '2026-10-05', category_id: 1 }),
    tx({ kind: 'capital_in', partner_id: 2, account_id: 1, amount: EGP(9000), date: '2026-11-02' }),
    tx({ kind: 'settlement', partner_id: 3, to_partner_id: 1, amount: EGP(500), date: '2026-11-15' }),
    tx({ kind: 'expense', partner_id: 3, amount: EGP(600), date: '2026-12-01', category_id: 1 }),
  ];
  const entries = partnerEntries(t, THIRDS);
  for (const b of partnerBalances(t, THIRDS, P)) {
    const all = partnerStatement(entries, b.partner_id);
    assert.equal(all.closing, b.net);
    const nov = partnerStatement(entries, b.partner_id, { from: '2026-11-01', to: '2026-11-30' });
    const before = partnerStatement(entries, b.partner_id, { to: '2026-10-31' }).closing;
    assert.equal(nov.opening, before);
    assert.equal(nov.closing, nov.opening + sum(nov.lines.map((l) => l.effect)));
    for (const l of nov.lines) assert.equal(l.effect, l.paid - l.share);
  }
  // Partner 3, October: their share of Partner 1's ads is 1,000.
  const p3 = partnerStatement(entries, 3, { to: '2026-10-31' });
  assert.equal(p3.lines[0].share, EGP(1000));
  assert.equal(p3.lines[0].paid, 0);
  assert.equal(p3.closing, -EGP(1000));
});

test('waiting-for-approval expenses count nowhere until approved', () => {
  const t = [tx({ kind: 'expense', partner_id: 1, amount: EGP(3000), status: 'pending', category_id: 1 })];
  assert.deepEqual(nets(t), [0, 0, 0]);
  assert.deepEqual(partnerBalances(t, THIRDS, P, { includePending: true }).map((b) => b.net), [EGP(2000), EGP(-1000), EGP(-1000)]);
  assert.equal(checkBooks({ transactions: t, accounts: [], plans: THIRDS, partners: P }).find((c) => c.key === 'pending').level, 'warn');
});

test('books check passes on clean books and catches a broken group', () => {
  const ok = [tx({ kind: 'expense', partner_id: 1, amount: 100, category_id: 1 })];
  const res = checkBooks({ transactions: ok, accounts: [{ id: 1, name: 'Bank', opening_balance: 0 }], plans: THIRDS, partners: P });
  assert.ok(res.every((c) => c.level === 'ok'), JSON.stringify(res));
  const broken = [
    tx({ kind: 'expense', partner_id: 1, amount: 100, category_id: 1, group_id: 'g', date: '2026-11-01' }),
    tx({ kind: 'expense', account_id: 1, amount: 100, category_id: 1, group_id: 'g', date: '2026-11-02' }),
  ];
  const r2 = checkBooks({ transactions: broken, accounts: [{ id: 1, name: 'Bank', opening_balance: 0 }], plans: THIRDS, partners: P });
  assert.equal(r2.find((c) => c.key === 'groups').level, 'fail');
  assert.equal(r2.find((c) => c.key === 'accounts').level, 'warn');
});

test('equal shares: the leftover piastre rotates, so no partner always pays it', () => {
  const got = new Map([[1, 0], [2, 0], [3, 0]]);
  for (let id = 1; id <= 300; id++) for (const [pid, v] of allocate(100, THIRDS[0].items, id)) got.set(pid, got.get(pid) + v);
  // 300 splits of 1.00 EGP = 300.00 EGP; each partner carries exactly 100.00.
  assert.deepEqual([...got.values()], [10000, 10000, 10000]);
});

// ---------------- Randomised stress test ----------------

function rng(seed) { // mulberry32
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function scenario(seed) {
  const r = rng(seed);
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const pick = (xs) => xs[int(0, xs.length - 1)];
  const nP = int(2, 5);
  const partners = Array.from({ length: nP }, (_, i) => ({ id: i + 1, name: `P${i + 1}` }));
  const shares = () => {
    const kind = int(0, 2);
    if (kind === 0) return partners.map((p) => ({ partner_id: p.id, bp: Math.floor(10000 / nP) })); // equal, e.g. 3333 each
    if (kind === 1) return partners.map((p) => ({ partner_id: p.id, bp: int(1, 9000) }));          // any proportions
    return partners.filter((p, i) => i === 0 || r() < 0.7).map((p) => ({ partner_id: p.id, bp: int(500, 5000) })); // someone may have none
  };
  const plans = [{ effective_from: '2026-01-01', items: shares() }];
  if (r() < 0.5) plans.push({ effective_from: '2026-06-01', items: shares() });
  const accounts = [{ id: 1, name: 'Bank', opening_balance: int(0, 1e7) }, { id: 2, name: 'Cash', opening_balance: 0 }];
  const t = [];
  let id = 1;
  const n = int(1, 40);
  for (let i = 0; i < n; i++) {
    const date = `2026-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`;
    const amount = pick([1, 2, 99, 100, 101, int(1, 1e5), int(1, 1e9)]);
    const status = r() < 0.85 ? 'approved' : pick(['pending', 'rejected']);
    const deleted_at = r() < 0.05 ? '2026-12-31' : null;
    const p = pick(partners).id;
    const q = pick(partners.filter((x) => x.id !== p)).id;
    const k = int(0, 6);
    const base = { id: id++, date, amount, status: k <= 1 ? status : 'approved', deleted_at, category_id: 1 };
    if (k === 0) t.push({ ...base, kind: 'expense', partner_id: p });
    else if (k === 1) t.push({ ...base, kind: 'expense', account_id: pick([1, 2]) });
    else if (k === 2) t.push({ ...base, kind: 'capital_in', partner_id: p, account_id: 1 });
    else if (k === 3) t.push({ ...base, kind: 'withdrawal', partner_id: p, account_id: 1 });
    else if (k === 4) t.push({ ...base, kind: 'settlement', partner_id: p, to_partner_id: q });
    else if (k === 5) { // split expense across 2-3 sources
      const g = `s${seed}-${i}`;
      for (let j = 0; j < int(2, 3); j++) t.push({ ...base, id: id++, kind: 'expense', group_id: g, ...(r() < 0.5 ? { partner_id: pick(partners).id } : { account_id: 1 }), amount: int(1, 1e6) });
    } else { // a grouped payout or deposit round
      const g = `r${seed}-${i}`;
      const kind = r() < 0.5 ? 'capital_in' : 'withdrawal';
      for (const pp of partners) if (r() < 0.7) t.push({ ...base, id: id++, kind, group_id: g, partner_id: pp.id, account_id: 1, amount: int(1, 1e6) });
    }
  }
  return { partners, plans, accounts, t, r };
}

test('stress: 3,000 random histories keep every rule exactly', () => {
  for (let s = 1; s <= 3000; s++) {
    const { partners, plans, accounts, t, r } = scenario(s);
    const msg = `scenario ${s}`;
    const bal = partnerBalances(t, plans, partners);
    const net = bal.map((b) => b.net);

    // 1. Balances always add up to exactly zero.
    assert.equal(sum(net), 0, msg);

    // 2. The same no matter the order the rows arrive in.
    const shuffled = [...t].sort(() => r() - 0.5);
    assert.deepEqual(partnerBalances(shuffled, plans, partners).map((b) => b.net), net, msg);

    // 3. Pending, rejected and deleted rows change nothing.
    const counted = t.filter((x) => !x.deleted_at && x.status === 'approved');
    assert.deepEqual(partnerBalances(counted, plans, partners).map((b) => b.net), net, msg);

    // 4. Each balance is exactly: what they did - their share, and statements end on it.
    const entries = partnerEntries(t, plans);
    for (const b of bal) {
      assert.equal(b.net, b.paid_expenses + b.capital_in - b.withdrawals + b.settlements_paid - b.settlements_received - b.share, msg);
      const st = partnerStatement(entries, b.partner_id);
      assert.equal(st.closing, b.net, msg);
      const mid = partnerStatement(entries, b.partner_id, { from: '2026-06-01' });
      assert.equal(mid.closing, b.net, msg);
      assert.equal(mid.opening + sum(mid.lines.map((l) => l.effect)), b.net, msg);
    }
    // Every shared movement's shares add up to what was contributed in it.
    for (const e of entries) {
      const parts = [...e.parts.values()];
      assert.equal(sum(parts.map((p) => p.share)), e.from_partner_id ? 0 : sum(parts.map((p) => p.paid)), msg);
      assert.equal(sum(parts.map((p) => p.effect)), 0, msg);
    }

    // 5. "Pay each other" brings everyone to exactly zero.
    const pay = settleUp(bal);
    const afterPay = [...t, ...pay.map((x, i) => ({ id: 1e6 + i, kind: 'settlement', status: 'approved', date: '2026-12-31', partner_id: x.from_partner_id, to_partner_id: x.to_partner_id, amount: x.amount }))];
    assert.ok(partnerBalances(afterPay, plans, partners).every((b) => b.net === 0), msg);
    assert.ok(pay.length <= Math.max(0, bal.filter((b) => b.net !== 0).length - 1), msg);

    // 6. "Put money in" and "the brand pays back" bring everyone to exactly zero.
    const plan = planAt(plans, '2026-12-31');
    for (const dir of ['in', 'out']) {
      const best = bestEvenUp(bal, plan, dir, [`a${s}`, `b${s}`, `c${s}`, `d${s}`, `e${s}`, `f${s}`]);
      if (!best.possible) continue;
      assert.ok(best.parts.every((p) => p.amount > 0), msg);
      const rows = best.parts.map((p, i) => ({ id: 2e6 + i, kind: dir === 'in' ? 'capital_in' : 'withdrawal', status: 'approved', date: '2026-12-31', partner_id: p.partner_id, account_id: 1, amount: p.amount, group_id: best.group_id }));
      assert.ok(partnerBalances([...t, ...rows], plans, partners).every((b) => b.net === 0), `${msg} ${dir}`);
      // The partner furthest ahead (for 'in') or behind (for 'out') moves no money, give or take rounding piastres.
      const items = plan.items.filter((i) => i.bp > 0);
      const sign = dir === 'in' ? 1 : -1;
      const lead = items.map((i) => ({ id: i.partner_id, v: (sign * bal.find((b) => b.partner_id === i.partner_id).net_exact) / i.bp })).sort((a, b) => b.v - a.v)[0];
      const moved = best.parts.find((p) => p.partner_id === lead.id)?.amount || 0;
      assert.ok(moved <= entries.length + partners.length + 2, `${msg} ${dir} leader moved ${moved}`);
    }
  }
  for (let s = 1; s <= 3000; s++) {
    const { partners, plans, accounts, t } = scenario(s);
    const msg = `scenario ${s}`;
    const counted = t.filter((x) => !x.deleted_at && x.status === 'approved');
    const entries = partnerEntries(t, plans);

    // 7. Every split is exact and fair to within one piastre.
    for (const e of entries) {
      if (e.from_partner_id) continue;
      const items = planAt(plans, e.date).items;
      const B = sum(items.map((i) => i.bp));
      const contributed = sum([...e.parts.values()].map((p) => p.paid));
      for (const i of items) {
        const share = e.parts.get(i.partner_id)?.share ?? 0;
        assert.ok(Math.abs(share - (contributed * i.bp) / B) < 1, msg);
      }
    }

    // 8. Accounts: opening + money in - money out, checked independently.
    const acc = accountBalances(accounts, t);
    for (const a of acc) {
      let expect = a.opening_balance;
      for (const x of counted) {
        if (x.kind === 'expense' && x.account_id === a.id) expect -= x.amount;
        if (x.kind === 'capital_in' && x.account_id === a.id) expect += x.amount;
        if (x.kind === 'withdrawal' && x.account_id === a.id) expect -= x.amount;
      }
      assert.equal(a.balance, expect, msg);
    }

    // 9. Profit counts every approved expense once, whoever paid it (split expenses included).
    const pnl = profitAndLoss({ orders: [], items: [], costs: [], transactions: t, categories: [{ id: 1, name: 'Ads', pnl_type: 'opex' }], from: '2026-01-01', to: '2026-12-31' });
    assert.equal(pnl.opex, sum(counted.filter((x) => x.kind === 'expense').map((x) => x.amount)), msg);

    // 10. The books check agrees.
    const checks = checkBooks({ transactions: t, accounts, plans, partners });
    for (const key of ['zero_sum', 'statements', 'sources', 'groups']) assert.equal(checks.find((c) => c.key === key).level, 'ok', `${msg} ${key}`);
  }
});
