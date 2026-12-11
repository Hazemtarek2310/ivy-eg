import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roundCosts, averageCost, costChain } from '../server/rounds.js';

test('A3 Restock Dec 2026', () => {
  const lines = [3800000, 900000, 1000000, 252000].map((amount) => ({ amount, product_id: null })).concat([{ amount: 148000, product_id: 'black' }]);
  const { byProduct, problems } = roundCosts(lines, [{ product_id: 'black', good: 296 }, { product_id: 'white', good: 200 }]);
  assert.deepEqual(problems, []);
  assert.equal(byProduct.get('black'), 12500); assert.equal(byProduct.get('white'), 12000);
  assert.equal(296 * 12500 + 200 * 12000, 6100000);
});

test('A4 average', () => {
  assert.equal(averageCost({ before: 40, old: 11000, received: 296, roundCost: 12500 }), 12321);
  assert.equal(averageCost({ before: 0, old: 11000, received: 200, roundCost: 12000 }), 12000);
  assert.equal(averageCost({ before: 10, old: null, received: 5, roundCost: 9000 }), 9000);
  assert.equal(averageCost({ before: -7, old: 11000, received: 5, roundCost: 9000 }), 9000);
});

test('averageCost with received 0 returns roundCost without dividing by zero', () => {
  assert.equal(averageCost({ before: 0, old: 11000, received: 0, roundCost: 12000 }), 12000);
});

test('own lines with good 0 is a problem', () => {
  const lines = [{ amount: 1000, product_id: null }, { amount: 5000, product_id: 'black' }];
  const { byProduct, problems } = roundCosts(lines, [{ product_id: 'black', good: 0 }, { product_id: 'white', good: 100 }]);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('black'));
  assert.equal(byProduct.has('black'), false);
  assert.equal(byProduct.get('white'), 10);
});

test('output with good 0 and no own lines is neither an entry nor a problem', () => {
  const { byProduct, problems } = roundCosts([{ amount: 1000, product_id: null }], [{ product_id: 'black', good: 0 }, { product_id: 'white', good: 10 }]);
  assert.deepEqual(problems, []);
  assert.equal(byProduct.has('black'), false);
  assert.equal(byProduct.get('white'), 100);
});

test('good total 0 is a problem', () => {
  const { byProduct, problems } = roundCosts([{ amount: 1000, product_id: null }], [{ product_id: 'black', good: 0 }]);
  assert.equal(problems.length, 1);
  assert.equal(byProduct.size, 0);
});

test('a line for a product that is not an output is a problem naming it', () => {
  const lines = [{ amount: 1000, product_id: null }, { amount: 700, product_id: 'ghost' }];
  const { byProduct, problems } = roundCosts(lines, [{ product_id: 'black', good: 10 }]);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('ghost'));
  assert.equal(byProduct.get('black'), 100);
});

test('roundCosts rounds half up once', () => {
  // shared 1 over G 2 = 0.5 piastres per piece -> 1
  const { byProduct } = roundCosts([{ amount: 1, product_id: null }], [{ product_id: 'a', good: 2 }]);
  assert.equal(byProduct.get('a'), 1);
});

test('same-day receipts merge', () => {
  const manual = [{ product_id: 'black', effective_from: '2026-12-01', unit_cost: 11000 }];
  const receipts = [
    { batch_id: 1, product_id: 'black', date: '2026-12-15', before: 40, received: 100, roundCost: 12000 },
    { batch_id: 2, product_id: 'black', date: '2026-12-15', before: 999, received: 50, roundCost: 13000 },
  ];
  const [step] = costChain({ manual, receipts });
  assert.equal(step.unit_cost, 12053);
  assert.equal(step.effective_from, '2026-12-15');
  assert.deepEqual(step.batch_ids, [1, 2]);
  assert.deepEqual(step.breakdown.batches, [1, 2]);
  assert.equal(step.breakdown.before, 40);
  assert.equal(step.breakdown.old, 11000);
  assert.equal(step.breakdown.received, 150);
});

test('later step averages from the earlier step', () => {
  const receipts = [
    { batch_id: 1, product_id: 'black', date: '2026-12-15', before: 40, received: 296, roundCost: 12500 },
    { batch_id: 2, product_id: 'black', date: '2026-12-20', before: 100, received: 100, roundCost: 13000 },
  ];
  const manual = [{ product_id: 'black', effective_from: '2026-12-01', unit_cost: 11000 }];
  const steps = costChain({ manual, receipts });
  assert.equal(steps[0].unit_cost, 12321);
  assert.equal(steps[1].unit_cost, 12661);
  assert.equal(steps[1].breakdown.old, 12321);
});

test('manual row newer than the last step is the old cost', () => {
  const manual = [
    { product_id: 'black', effective_from: '2026-12-10', unit_cost: 11000 },
    { product_id: 'black', effective_from: '2026-12-18', unit_cost: 11500 },
  ];
  const receipts = [
    { batch_id: 1, product_id: 'black', date: '2026-12-15', before: 40, received: 296, roundCost: 12500 },
    { batch_id: 2, product_id: 'black', date: '2026-12-20', before: 100, received: 100, roundCost: 13000 },
  ];
  const steps = costChain({ manual, receipts });
  assert.equal(steps[1].breakdown.old, 11500);
  assert.equal(steps[1].unit_cost, 12250);
});

test('manual row on the same day as a step is before it', () => {
  const manual = [{ product_id: 'black', effective_from: '2026-12-15', unit_cost: 11000 }];
  const receipts = [{ batch_id: 1, product_id: 'black', date: '2026-12-15', before: 40, received: 296, roundCost: 12500 }];
  const [step] = costChain({ manual, receipts });
  assert.equal(step.breakdown.old, 11000);
  assert.equal(step.unit_cost, 12321);
});

test('batch step beats a manual row on the same day as the previous step', () => {
  const manual = [{ product_id: 'black', effective_from: '2026-12-15', unit_cost: 99999 }];
  const receipts = [
    { batch_id: 1, product_id: 'black', date: '2026-12-15', before: 0, received: 100, roundCost: 12000 },
    { batch_id: 2, product_id: 'black', date: '2026-12-20', before: 100, received: 100, roundCost: 13000 },
  ];
  const steps = costChain({ manual, receipts });
  assert.equal(steps[1].breakdown.old, 12000);
  assert.equal(steps[1].unit_cost, 12500);
});

test('receipts are ordered by date then numeric batch_id', () => {
  const receipts = [
    { batch_id: 10, product_id: 'black', date: '2026-12-15', before: 0, received: 1, roundCost: 2000 },
    { batch_id: 9, product_id: 'black', date: '2026-12-15', before: 5, received: 1, roundCost: 1000 },
  ];
  const [step] = costChain({ manual: [], receipts });
  assert.deepEqual(step.batch_ids, [9, 10]);
  assert.equal(step.breakdown.before, 5);
  assert.equal(step.unit_cost, 1500);
});

test('a zero-good receipt that is the lowest batch on its date is ignored: before comes from the next batch', () => {
  const manual = [{ product_id: 'black', effective_from: '2026-12-01', unit_cost: 11000 }];
  const receipts = [
    { batch_id: 1, product_id: 'black', date: '2026-12-15', before: 5, received: 0, roundCost: 9999 },
    { batch_id: 2, product_id: 'black', date: '2026-12-15', before: 40, received: 100, roundCost: 12000 },
  ];
  const steps = costChain({ manual, receipts });
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].batch_ids, [2]);
  assert.equal(steps[0].breakdown.before, 40);
  assert.equal(steps[0].breakdown.old, 11000);
  assert.equal(steps[0].unit_cost, 11714); // (40*11000 + 100*12000) / 140 = 11714.29
});

test('a zero-good receipt between two real steps gets no row and does not change the chain', () => {
  const receipts = [
    { batch_id: 1, product_id: 'black', date: '2026-12-15', before: 40, received: 296, roundCost: 12500 },
    { batch_id: 2, product_id: 'black', date: '2026-12-18', before: 0, received: 0 }, // roundCost absent
    { batch_id: 3, product_id: 'black', date: '2026-12-20', before: 100, received: 100, roundCost: 13000 },
  ];
  const steps = costChain({ manual: [], receipts });
  assert.deepEqual(steps.map((s) => s.effective_from), ['2026-12-15', '2026-12-20']);
  assert.equal(steps[0].unit_cost, 12500);
  assert.equal(steps[1].breakdown.old, 12500);
  assert.equal(steps[1].unit_cost, 12750);
  assert.ok(steps.every((s) => s.unit_cost > 0));
});

test('output rows are batch steps only and per product', () => {
  const manual = [{ product_id: 'white', effective_from: '2026-12-01', unit_cost: 9000 }];
  const receipts = [{ batch_id: 3, product_id: 'black', date: '2026-12-15', before: 0, received: 10, roundCost: 12500 }];
  const steps = costChain({ manual, receipts });
  assert.equal(steps.length, 1);
  assert.equal(steps[0].product_id, 'black');
  assert.deepEqual(Object.keys(steps[0]).sort(), ['batch_ids', 'breakdown', 'effective_from', 'product_id', 'unit_cost']);
});
