import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate, partnerBalances, settleUp, cairoDate, costAt, profitAndLoss, accountBalances, toPiastres, planAt, monthRange } from '../server/money.js';

const P = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }];
const equal = [{ effective_from: '2026-01-01', items: [{ partner_id: 1, bp: 3334 }, { partner_id: 2, bp: 3333 }, { partner_id: 3, bp: 3333 }] }];
const tx = (o) => ({ status: 'approved', deleted_at: null, date: '2026-11-01', ...o });
const sum = (xs) => xs.reduce((s, x) => s + x, 0);

test('100 EGP split three ways sums exactly and gives 3334/3333/3333', () => {
  const m = allocate(10000, equal[0].items);
  assert.equal(sum([...m.values()]), 10000);
  assert.deepEqual([...m.values()].sort(), [3333, 3333, 3334].sort());
});

test('allocation of awkward amounts always sums exactly', () => {
  for (const amt of [1, 2, 7, 99, 101, 12345, 999999, -5000]) {
    assert.equal(sum([...allocate(amt, equal[0].items).values()]), amt);
  }
});

test('PLAN example: A pays 3000 EGP, B and C each owe A 1000', () => {
  const plan = [{ effective_from: '2026-01-01', items: [{ partner_id: 1, bp: 1 }, { partner_id: 2, bp: 1 }, { partner_id: 3, bp: 1 }] }];
  const b = partnerBalances([tx({ kind: 'expense', partner_id: 1, amount: 300000 })], plan, P);
  assert.deepEqual(b.map((x) => x.net), [200000, -100000, -100000]);
  const s = settleUp(b);
  assert.equal(s.length, 2);
  assert.ok(s.every((t) => t.to_partner_id === 1 && t.amount === 100000));
});

test('balances always sum to zero, whatever happens', () => {
  const t = [
    tx({ kind: 'expense', partner_id: 1, amount: 123457 }),
    tx({ kind: 'expense', partner_id: 2, amount: 9999 }),
    tx({ kind: 'capital_in', partner_id: 3, account_id: 1, amount: 5000001 }),
    tx({ kind: 'withdrawal', partner_id: 1, account_id: 1, amount: 77777 }),
    tx({ kind: 'settlement', partner_id: 2, to_partner_id: 1, amount: 33333 }),
    tx({ kind: 'expense', account_id: 1, amount: 50000 }),
  ];
  assert.equal(sum(partnerBalances(t, equal, P).map((b) => b.net)), 0);
});

test('settling up with the suggested transfers brings everyone to zero', () => {
  const t = [
    tx({ kind: 'expense', partner_id: 1, amount: 450000 }),
    tx({ kind: 'expense', partner_id: 2, amount: 120000 }),
    tx({ kind: 'capital_in', partner_id: 3, account_id: 1, amount: 30000 }),
  ];
  const s = settleUp(partnerBalances(t, equal, P));
  const after = [...t, ...s.map((x) => tx({ kind: 'settlement', partner_id: x.from_partner_id, to_partner_id: x.to_partner_id, amount: x.amount }))];
  assert.ok(partnerBalances(after, equal, P).every((b) => b.net === 0));
});

test('reimbursing a partner from the business clears their claim', () => {
  const plan = [{ effective_from: '2026-01-01', items: [{ partner_id: 1, bp: 1 }, { partner_id: 2, bp: 1 }, { partner_id: 3, bp: 1 }] }];
  const t = [tx({ kind: 'expense', partner_id: 1, amount: 300000 }), tx({ kind: 'withdrawal', subtype: 'reimbursement', partner_id: 1, account_id: 9, amount: 300000 })];
  assert.ok(partnerBalances(t, plan, P).every((b) => b.net === 0));
});

test('profit paid out by share does not change balances', () => {
  const t = [tx({ kind: 'expense', partner_id: 1, amount: 60000 })];
  const before = partnerBalances(t, equal, P).map((b) => b.net);
  const payout = [...allocate(900000, equal[0].items)].map(([pid, amt]) => tx({ kind: 'withdrawal', subtype: 'profit', partner_id: pid, account_id: 9, amount: amt }));
  assert.deepEqual(partnerBalances([...t, ...payout], equal, P).map((b) => b.net), before);
});

test('share change: expenses before the effective date use the old split', () => {
  const plans = [
    { effective_from: '2026-01-01', items: [{ partner_id: 1, bp: 5000 }, { partner_id: 2, bp: 5000 }] },
    { effective_from: '2026-11-15', items: [{ partner_id: 1, bp: 1 }, { partner_id: 2, bp: 1 }, { partner_id: 3, bp: 1 }] },
  ];
  assert.equal(planAt(plans, '2026-11-14').effective_from, '2026-01-01');
  assert.equal(planAt(plans, '2026-11-15').effective_from, '2026-11-15');
  const t = [tx({ kind: 'expense', partner_id: 1, amount: 100000, date: '2026-11-10' }), tx({ kind: 'expense', partner_id: 1, amount: 90000, date: '2026-11-20' })];
  const b = partnerBalances(t, plans, P);
  // old: A pays 1000, B owes 500. new: A pays 900, B owes 300, C owes 300.
  assert.deepEqual(b.map((x) => x.net), [50000 + 60000, -50000 - 30000, -30000]);
});

test('pending, rejected and deleted transactions are ignored', () => {
  const t = [tx({ kind: 'expense', partner_id: 1, amount: 1000, status: 'pending' }), tx({ kind: 'expense', partner_id: 1, amount: 1000, status: 'rejected' }), tx({ kind: 'expense', partner_id: 1, amount: 1000, deleted_at: '2026-11-02' })];
  assert.ok(partnerBalances(t, equal, P).every((b) => b.net === 0));
});

test('Cairo date: 23:30 Cairo on 31 Oct belongs to October; summer offset handled', () => {
  assert.equal(cairoDate('2026-10-31T21:30:00Z'), '2026-10-31');
  assert.equal(cairoDate('2026-10-31T22:30:00Z'), '2026-11-01');
  assert.equal(cairoDate('2026-07-31T21:30:00Z'), '2026-08-01'); // UTC+3 in summer
  assert.deepEqual(monthRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
});

test('cost snapshot: old orders use the cost that applied on their date', () => {
  const h = [{ effective_from: '2026-01-01', unit_cost: 15000 }, { effective_from: '2026-11-01', unit_cost: 18000 }];
  assert.equal(costAt(h, '2026-10-31'), 15000);
  assert.equal(costAt(h, '2026-11-01'), 18000);
  assert.equal(costAt([], '2026-11-01'), null);
  // An order before the first cost uses that first cost (it was entered after the first sales).
  assert.equal(costAt(h, '2025-12-15'), 15000);
  assert.equal(costAt([{ effective_from: '2026-11-21', unit_cost: 9000 }], '2026-10-04'), 9000);
});

test('P&L by hand: excluded orders, refunds, inventory purchases and COGS', () => {
  const orders = [
    { id: 'o1', local_date: '2026-11-02', subtotal: 70000, discounts: 0, shipping: 10500, refunded: 0, test: false, excluded: false, cancelled_at: null },
    { id: 'o2', local_date: '2026-11-03', subtotal: 35000, discounts: 5000, shipping: 13500, refunded: 0, test: false, excluded: false, cancelled_at: null },
    { id: 'o3', local_date: '2026-11-03', subtotal: 35000, discounts: 0, shipping: 10500, refunded: 0, test: true, excluded: false, cancelled_at: null }, // test
    { id: 'o4', local_date: '2026-11-04', subtotal: 35000, discounts: 0, shipping: 10500, refunded: 0, test: false, excluded: false, cancelled_at: '2026-11-04T10:00:00Z' }, // cancelled
    { id: 'o5', local_date: '2026-10-31', subtotal: 35000, discounts: 0, shipping: 10500, refunded: 0, test: false, excluded: false, cancelled_at: null }, // out of range
  ];
  const items = [
    { order_id: 'o1', product_id: 'p1', quantity: 2, refunded_quantity: 0 },
    { order_id: 'o2', product_id: 'p2', quantity: 1, refunded_quantity: 0 },
    { order_id: 'o3', product_id: 'p1', quantity: 1, refunded_quantity: 0 },
  ];
  const costs = [{ product_id: 'p1', effective_from: '2026-01-01', unit_cost: 12000 }];
  const categories = [{ id: 1, name: 'Ads', pnl_type: 'opex' }, { id: 2, name: 'Production', pnl_type: 'inventory' }, { id: 3, name: 'Courier', pnl_type: 'cogs' }];
  const transactions = [
    tx({ kind: 'expense', category_id: 1, amount: 20000, date: '2026-11-05', account_id: 1 }),
    tx({ kind: 'expense', category_id: 2, amount: 500000, date: '2026-11-05', account_id: 1 }),
    tx({ kind: 'expense', category_id: 3, amount: 15000, date: '2026-11-05', account_id: 1 }),
    tx({ kind: 'expense', category_id: 1, amount: 99999, date: '2026-12-01', account_id: 1 }),
  ];
  const r = profitAndLoss({ orders, items, costs, transactions, categories, from: '2026-11-01', to: '2026-11-30' });
  assert.equal(r.orders, 2);
  assert.equal(r.gross_sales, 105000);
  assert.equal(r.net_sales, 100000);
  assert.equal(r.revenue, 124000);
  assert.equal(r.cogs, 24000);
  assert.equal(r.cogs_missing_units, 1);
  assert.equal(r.direct_costs, 15000);
  assert.equal(r.gross_profit, 85000);
  assert.equal(r.opex, 20000);
  assert.equal(r.net_profit, 65000);
});

test('account balances follow every kind of movement', () => {
  const acc = [{ id: 1, name: 'Bank', opening_balance: 100000 }, { id: 2, name: 'Courier', opening_balance: 0 }];
  const t = [
    tx({ kind: 'sale', account_id: 2, amount: 50000 }),
    tx({ kind: 'transfer', account_id: 2, to_account_id: 1, amount: 40000 }),
    tx({ kind: 'expense', account_id: 1, amount: 10000 }),
    tx({ kind: 'expense', partner_id: 1, amount: 99999 }),
    tx({ kind: 'capital_in', partner_id: 1, account_id: 1, amount: 5000 }),
    tx({ kind: 'withdrawal', partner_id: 2, account_id: 1, amount: 2000 }),
  ];
  const b = accountBalances(acc, t);
  assert.equal(b[0].balance, 100000 + 40000 - 10000 + 5000 - 2000);
  assert.equal(b[1].balance, 10000);
});

test('amount parsing', () => {
  assert.equal(toPiastres('1,234.5'), 123450);
  assert.equal(toPiastres('105'), 10500);
  assert.equal(toPiastres(0.1 + 0.2), 30);
  assert.throws(() => toPiastres('12.345'));
  assert.throws(() => toPiastres('abc'));
});
