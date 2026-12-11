// The profit and loss waterfall: its steps must add up to the net profit exactly (piastres), from the same payload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pnlSteps } from '../src/pnlSteps.js';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/reports-payloads.json', import.meta.url)));

test('waterfall reconciles to net profit for the recorded June to October payload', () => {
  const w = pnlSteps(fx.pnl_all.pnl);
  assert.equal(w.ok, true);
  const start = w.steps[0].value;
  const costs = w.steps.filter((s) => s.kind === 'step').reduce((s, x) => s + x.value, 0);
  assert.equal(start + costs, fx.pnl_all.pnl.net_profit, 'start minus every step is the net profit');
  assert.equal(w.steps.at(-1).value, fx.pnl_all.pnl.net_profit);
});

test('waterfall lists product cost, each direct category, then expenses', () => {
  // The split as the server writes it (tests/reports-payloads.test.js checks it against the same recorded totals).
  const split = [{ category_id: 6, name: 'Packaging', amount: 1250000 }, { category_id: 7, name: 'Courier & delivery', amount: 900000 }];
  assert.equal(split.reduce((s, x) => s + x.amount, 0), fx.pnl_all.pnl.direct_costs);
  const w = pnlSteps({ ...fx.pnl_all.pnl, direct_by_category: split });
  assert.deepEqual(w.steps.map((s) => s.label), ['Revenue', 'Product cost', 'Packaging', 'Courier & delivery', 'Expenses', 'Net profit']);
  assert.equal(w.steps[1].value, -fx.pnl_all.pnl.cogs);
  assert.equal(w.steps[4].value, -fx.pnl_all.pnl.opex);
  assert.equal(w.ok, true);
});

test('a split that does not add up falls back to the combined direct line, and still reconciles', () => {
  const p = { revenue: 1000, cogs: 300, direct_costs: 200, opex: 100, net_profit: 400, direct_by_category: [{ category_id: 1, name: 'Packaging', amount: 150 }] };
  const w = pnlSteps(p);
  assert.equal(w.steps.find((s) => s.key === 'direct').value, -200);
  assert.equal(w.ok, true);
  assert.equal(w.steps.at(-1).value, 400);
});

test('a loss month reconciles too (net profit below zero)', () => {
  const p = { revenue: 500, cogs: 300, direct_costs: 100, opex: 700, net_profit: -600, direct_by_category: [{ category_id: 6, name: 'Packaging', amount: 100 }] };
  const w = pnlSteps(p);
  assert.equal(w.ok, true);
  assert.equal(w.steps.at(-1).running, -600);
});
