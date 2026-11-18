import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packLine, catalogIndex, resolvePiece, planOrder, buildRequest, commit } from '../src/plan.js';
import { makeCatalog, packAttrs, item } from './fake.js';

const products = makeCatalog();
const cat = catalogIndex(products);
const BM = 'Black Essential Basics (Black / M)';
const WL = 'White Essential Basics (White / L)';
const PS = 'Pink Cotton Candy (Pink / S)';
const empty = () => ({ lines: {}, applied: {} });
const order = (lines, extra = {}) => ({ id: 'O1', name: '#1001', cancelledAt: null, refunds: [], lineItems: { nodes: lines.map((l, i) => ({ id: `L${i + 1}`, quantity: 1, currentQuantity: l.quantity ?? 1, ...l })) }, ...extra });

test('reads the boxers from the pack line, in order, and ignores normal lines', () => {
  assert.deepEqual(packLine({ customAttributes: packAttrs(BM, WL, PS) }).map((p) => p.text), [BM, WL, PS]);
  assert.equal(packLine({ customAttributes: [] }), null);
  assert.equal(packLine({ customAttributes: [{ key: 'Gift note', value: 'hi' }] }), null);
  const withIds = packLine({ customAttributes: [{ key: '_pack', value: 'Pack of 1' }, { key: 'Item 1', value: 'x' }, { key: '_vid 1', value: '5' }] });
  assert.deepEqual(withIds, [{ text: 'x', vid: '5' }]);
});

test('matches "Product (Color / Size)" to the right variant; a hidden variant id wins over the text', () => {
  assert.equal(resolvePiece({ text: BM }, cat).inventoryItemId, item(products, 'Black Essential Basics', 'M'));
  assert.equal(resolvePiece({ text: '  black essential basics (black / m) ' }, cat).inventoryItemId, item(products, 'Black Essential Basics', 'M'));
  assert.equal(resolvePiece({ text: 'Nope (X / M)' }, cat), null);
  assert.equal(resolvePiece({ text: BM, vid: '6' }, cat).label, 'White Essential Basics (White / L)'); // id 6 = White L
});

test('a new 3-pack takes one of each chosen boxer off; the same boxer twice takes two', () => {
  const p = planOrder({ order: order([{ customAttributes: packAttrs(BM, BM, WL) }]), ledger: empty(), cat });
  const by = Object.fromEntries(p.changes.map((c) => [c.label, c.delta]));
  assert.deepEqual(by, { [BM]: -2, [WL]: -1 });
  assert.deepEqual(p.problems, []);
});

test('quantity 2 of the same pack doubles it; fixed packs and singles are left alone', () => {
  const p = planOrder({ order: order([{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }, { customAttributes: [] }]), ledger: empty(), cat });
  assert.deepEqual(p.changes.map((c) => c.delta), [-2, -2, -2]);
});

test('running again after it was applied changes nothing', () => {
  const o = order([{ customAttributes: packAttrs(BM, WL, PS) }]);
  const p1 = planOrder({ order: o, ledger: empty(), cat });
  const L = commit({ lines: p1.lines, applied: {} }, p1.changes);
  assert.deepEqual(planOrder({ order: o, ledger: L, cat: null }).changes, []);
});

test('cancelled puts every boxer back, whatever the refund records say', () => {
  const o = order([{ customAttributes: packAttrs(BM, WL, PS) }]);
  const p1 = planOrder({ order: o, ledger: empty(), cat });
  const L = commit({ lines: p1.lines, applied: {} }, p1.changes);
  const p2 = planOrder({ order: { ...o, cancelledAt: '2026-11-10T12:00:00Z' }, ledger: L, cat: null });
  assert.deepEqual(p2.changes.map((c) => c.delta), [1, 1, 1]);
});

test('refunds: restocked units come back, NO_RESTOCK units do not (unless REFUND_RESTOCK=always)', () => {
  const base = order([{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }]);
  const p1 = planOrder({ order: base, ledger: empty(), cat });
  const L = commit({ lines: p1.lines, applied: {} }, p1.changes);
  const refunded = (type) => ({ ...base, refunds: [{ refundLineItems: { nodes: [{ quantity: 1, restockType: type, restocked: type !== 'NO_RESTOCK', lineItem: { id: 'L1' } }] } }], lineItems: { nodes: [{ ...base.lineItems.nodes[0], currentQuantity: 1 }] } });
  assert.deepEqual(planOrder({ order: refunded('RETURN'), ledger: L, cat: null }).changes.map((c) => c.delta), [1, 1, 1]);
  assert.deepEqual(planOrder({ order: refunded('NO_RESTOCK'), ledger: L, cat: null }).changes, []);
  assert.deepEqual(planOrder({ order: refunded('NO_RESTOCK'), ledger: L, cat: null, refundMode: 'always' }).changes.map((c) => c.delta), [1, 1, 1]);
});

test('return one pack, then cancel: each boxer comes back exactly once', () => {
  const base = order([{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }]);
  const p1 = planOrder({ order: base, ledger: empty(), cat });
  let L = commit({ lines: p1.lines, applied: {} }, p1.changes);
  const ret = { ...base, refunds: [{ refundLineItems: { nodes: [{ quantity: 1, restockType: 'RETURN', restocked: true, lineItem: { id: 'L1' } }] } }], lineItems: { nodes: [{ ...base.lineItems.nodes[0], currentQuantity: 1 }] } };
  const p2 = planOrder({ order: ret, ledger: L, cat: null });
  L = commit(L, p2.changes);
  const cancelled = { ...ret, cancelledAt: 'x', refunds: [...ret.refunds, { refundLineItems: { nodes: [{ quantity: 1, restockType: 'CANCEL', restocked: true, lineItem: { id: 'L1' } }] } }], lineItems: { nodes: [{ ...ret.lineItems.nodes[0], currentQuantity: 0 }] } };
  const p3 = planOrder({ order: cancelled, ledger: L, cat: null });
  L = commit(L, p3.changes);
  assert.deepEqual(Object.values(L.applied).map((a) => a.n), [0, 0, 0]);
});

test('an order edit that removes a pack puts its boxers back', () => {
  const base = order([{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }]);
  const p1 = planOrder({ order: base, ledger: empty(), cat });
  const L = commit({ lines: p1.lines, applied: {} }, p1.changes);
  const edited = { ...base, lineItems: { nodes: [{ ...base.lineItems.nodes[0], currentQuantity: 1 }] } };
  assert.deepEqual(planOrder({ order: edited, ledger: L, cat: null }).changes.map((c) => c.delta), [1, 1, 1]);
});

test('a pack with an unknown or untracked boxer is reported and not touched at all', () => {
  const p = planOrder({ order: order([{ customAttributes: packAttrs(BM, 'Mystery (X / M)', PS) }]), ledger: empty(), cat });
  assert.deepEqual(p.changes, []);
  assert.equal(p.problems[0].type, 'unmatched');
  const untrackedCat = catalogIndex(makeCatalog().map((x) => (x.title === 'Pink Cotton Candy' ? { ...x, variants: { nodes: x.variants.nodes.map((v) => ({ ...v, inventoryItem: { ...v.inventoryItem, tracked: false } })) } } : x)));
  const p2 = planOrder({ order: order([{ customAttributes: packAttrs(BM, WL, PS) }]), ledger: empty(), cat: untrackedCat });
  assert.deepEqual(p2.changes, []);
  assert.equal(p2.problems[0].type, 'untracked');
});

test('once matched, a line is frozen: renaming a product later moves nothing', () => {
  const o = order([{ customAttributes: packAttrs(BM, WL, PS) }]);
  const p1 = planOrder({ order: o, ledger: empty(), cat });
  const L = commit({ lines: p1.lines, applied: {} }, p1.changes);
  const renamed = catalogIndex(makeCatalog().map((x) => ({ ...x, title: `${x.title} NEW` })));
  assert.deepEqual(planOrder({ order: o, ledger: L, cat: renamed }).changes, []);
});

test('two identical names in the store are never guessed between', () => {
  const dup = makeCatalog();
  dup.push({ title: 'Black Essential Basics', variants: { nodes: [{ id: 'gid://shopify/ProductVariant/77', title: 'Black / M', inventoryItem: { id: 'gid://shopify/InventoryItem/77', tracked: true } }] } });
  assert.equal(resolvePiece({ text: BM }, catalogIndex(dup)), null);
});

test('the Shopify request is grouped per boxer, sorted, and always sends changeFromQuantity', () => {
  const a = buildRequest([{ inventoryItemId: 'b', delta: -1 }, { inventoryItemId: 'a', delta: -1 }, { inventoryItemId: 'b', delta: -1 }], 'LOC');
  assert.deepEqual(a, { name: 'available', reason: 'correction', changes: [{ delta: -1, inventoryItemId: 'a', locationId: 'LOC', changeFromQuantity: null }, { delta: -2, inventoryItemId: 'b', locationId: 'LOC', changeFromQuantity: null }] });
  assert.equal(buildRequest([{ inventoryItemId: 'a', delta: 1 }, { inventoryItemId: 'a', delta: -1 }], 'LOC'), null);
});
