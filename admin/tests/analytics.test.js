// Unit tests for the analytics rules (restock, breakdowns, cash flow, recurring due dates).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitVariant, restockPlan, salesBreakdown, cashFlow, recurringDue, cashEffect } from '../server/analytics.js';
import { accountBalances } from '../server/money.js';

test('variant titles split into size and colour; colour falls back to the product title', () => {
  assert.deepEqual(splitVariant('Black / M'), { size: 'M', colour: 'Black' });
  assert.deepEqual(splitVariant('xl'), { size: 'XL', colour: null });
  assert.deepEqual(splitVariant('L', 'Grey Essential Basics'), { size: 'L', colour: 'Grey' });
  assert.deepEqual(splitVariant('Default Title', 'Gray Hoodie'), { size: null, colour: 'Grey' });
  assert.deepEqual(splitVariant('Pink / 2XL'), { size: '2XL', colour: 'Pink' });
});

test('restock: 30 units in 30 days, 21 lead + 30 cover → target 51; stock and size-level incoming are subtracted', () => {
  const plan = restockPlan({
    products: [{ id: 'p', title: 'Tee', status: 'active' }],
    variants: [{ id: 'p:M', product_id: 'p', title: 'M', inventory: 10 }, { id: 'p:L', product_id: 'p', title: 'L', inventory: 0 }, { id: 'p:S', product_id: 'p', title: 'S', inventory: 40 }],
    sales: [{ variant_id: 'p:M', units: 30 }, { variant_id: 'p:L', units: 15 }],
    batches: [{ id: 1, product_id: 'p', quantity: 20, status: 'in_production' }, { id: 2, product_id: 'p', quantity: 12, status: 'ordered' }, { id: 3, product_id: 'p', quantity: 99, status: 'received' }],
    batchItems: [{ batch_id: 1, variant_id: 'p:M', quantity: 20 }],
    lead: 21, cover: 30, window: 30,
  });
  const [p] = plan;
  const M = p.sizes.find((x) => x.size === 'M'), L = p.sizes.find((x) => x.size === 'L'), S = p.sizes.find((x) => x.size === 'S');
  assert.equal(M.target, 51); assert.equal(M.incoming, 20); assert.equal(M.suggest, 51 - 10 - 20);
  assert.equal(M.days_left, 10); assert.equal(M.status, 'urgent');
  assert.equal(L.status, 'out'); assert.equal(L.suggest, Math.ceil(0.5 * 51));
  assert.equal(S.status, 'idle'); assert.equal(S.suggest, 0);
  assert.deepEqual(p.sizes.map((x) => x.size), ['S', 'M', 'L'], 'sizes in size order');
  assert.equal(p.incoming_unsplit, 12, 'only open batches without sizes, received batch ignored');
  assert.equal(p.suggest_total, M.suggest + L.suggest - 12);
  assert.equal(p.worst, 'out');
  assert.equal(M.mix, 30 / 45);
});

test('sales breakdown: sizes, packs, returns, cancellations, Cairo weekday and hour, new vs returning', () => {
  const orders = [
    { id: 'a', name: '#1', local_date: '2026-11-06', created_at: '2026-11-06T20:30:00Z', subtotal: 70000, discounts: 0, refunded: 35000, shipping: 10500, total: 80500, customer_id: 'c1', governorate: 'Cairo', discount_codes: [] },
    { id: 'b', name: '#2', local_date: '2026-11-07', created_at: '2026-11-06T22:30:00Z', subtotal: 80000, discounts: 8000, refunded: 0, shipping: 0, total: 72000, customer_id: 'c2', governorate: 'Giza', discount_codes: ['OMAR10'] },
    { id: 'c', name: '#3', local_date: '2026-11-07', created_at: '2026-11-07T10:00:00Z', subtotal: 35000, discounts: 0, refunded: 0, shipping: 10500, total: 45500, cancelled_at: '2026-11-07T11:00:00Z', cancel_reason: 'customer', customer_id: 'c3', governorate: 'Cairo', discount_codes: [] },
  ];
  const items = [
    { order_id: 'a', product_id: 'tee', title: 'Black Tee', variant_title: 'M', quantity: 2, refunded_quantity: 1, price: 35000, discount: 0 },
    { order_id: 'b', product_id: 'pack', title: '3 Pack', variant_title: 'L', quantity: 1, refunded_quantity: 0, price: 80000, discount: 8000 },
    { order_id: 'c', product_id: 'tee', title: 'Black Tee', variant_title: 'S', quantity: 1, refunded_quantity: 0, price: 35000, discount: 0 },
  ];
  const products = [{ id: 'tee', title: 'Black Tee', product_type: 'Tee' }, { id: 'pack', title: 'Build Your Own Pack (3 Pack)', product_type: 'Pack' }];
  const b = salesBreakdown({ orders, items, products, shipments: [{ status: 'returned', fee: 4000, return_fee: 2000, date: '2026-11-07' }], firstOrder: new Map([['c1', '2026-10-01'], ['c2', '2026-11-07']]), from: '2026-11-01', to: '2026-11-30' });
  assert.equal(b.orders, 2, 'cancelled order not counted');
  assert.deepEqual(b.by_size.map((x) => [x.key, x.units, x.returned]), [['M', 1, 1], ['L', 1, 0]]);
  assert.equal(b.by_size[0].return_rate, 0.5);
  assert.deepEqual(b.by_type.map((x) => x.key).sort(), ['Packs', 'Single items']);
  assert.equal(b.by_colour.find((x) => x.key === 'Black').units, 1);
  assert.equal(b.returns.refunded_orders, 1); assert.equal(b.returns.shipping_lost, 6000);
  assert.equal(b.cancellations.count, 1); assert.equal(b.cancellations.rate, 1 / 3); assert.equal(b.cancellations.reasons[0].key, 'customer');
  // 20:30 UTC on 6 Nov = 22:30 Cairo (Friday); 22:30 UTC on 6 Nov = 00:30 Cairo on Saturday 7 Nov.
  assert.equal(b.by_hour[22].orders, 1); assert.equal(b.by_hour[0].orders, 1);
  assert.equal(b.by_weekday.find((x) => x.key === 'Fri').orders, 1); assert.equal(b.by_weekday.find((x) => x.key === 'Sat').orders, 1);
  assert.deepEqual([b.customers.new, b.customers.returning], [1, 1]);
  assert.equal(b.discounts.with_code.orders, 1);
});

test('cash flow: the last month closes at the sum of account balances; transfers and partner-paid expenses move no business cash', () => {
  const accounts = [{ id: 1, opening_balance: 100000 }, { id: 2, opening_balance: -5000 }];
  const transactions = [
    { kind: 'capital_in', date: '2025-12-20', amount: 50000, account_id: 1, status: 'approved' },
    { kind: 'sale', date: '2026-01-10', amount: 30000, account_id: 2, status: 'approved' },
    { kind: 'expense', date: '2026-01-11', amount: 7000, account_id: 1, category_id: 9, status: 'approved' },
    { kind: 'expense', date: '2026-01-12', amount: 9000, partner_id: 3, category_id: 9, status: 'approved' },
    { kind: 'expense', date: '2026-02-01', amount: 20000, account_id: 1, category_id: 4, status: 'approved' },
    { kind: 'expense', date: '2026-02-02', amount: 999, account_id: 1, category_id: 9, status: 'pending' },
    { kind: 'transfer', date: '2026-02-03', amount: 10000, account_id: 2, to_account_id: 1, status: 'approved' },
    { kind: 'withdrawal', date: '2026-03-01', amount: 4000, account_id: 1, partner_id: 3, status: 'approved' },
  ];
  const months = cashFlow({ accounts, transactions, categories: [{ id: 9, pnl_type: 'opex' }, { id: 4, pnl_type: 'inventory' }], year: 2026 });
  assert.equal(months[0].opening, 145000);
  assert.deepEqual([months[0].sales, months[0].expenses, months[0].net], [30000, 7000, 23000]);
  assert.equal(months[1].stock_purchases, 20000);
  assert.equal(months[2].withdrawals, 4000);
  const total = accountBalances(accounts, transactions).reduce((s, a) => s + a.balance, 0);
  assert.equal(months[11].closing, total);
  assert.equal(cashEffect({ kind: 'transfer', amount: 5, status: 'approved' }), 0);
});

test('recurring due: only future, not already generated, inside start/end months, account-paid only', () => {
  const rec = [
    { id: 1, active: true, account_id: 1, day_of_month: 5, amount: 100, start_month: '2026-01', last_generated: '2026-11', description: 'A' },
    { id: 2, active: true, account_id: 1, day_of_month: 20, amount: 200, start_month: '2026-01', end_month: '2026-12', last_generated: '2026-10', description: 'B' },
    { id: 3, active: true, account_id: null, day_of_month: 10, amount: 300, start_month: '2026-01', description: 'partner pays' },
    { id: 4, active: false, account_id: 1, day_of_month: 10, amount: 400, start_month: '2026-01', description: 'off' },
  ];
  const due = recurringDue(rec, '2026-11-08', '2027-01-07');
  assert.deepEqual(due.map((d) => [d.recurring_id, d.date]), [[2, '2026-11-20'], [1, '2026-12-05'], [2, '2026-12-20'], [1, '2027-01-05']]);
});

// ---------------- Packs (wave 3) ----------------
import { parsePiece, matchPiece, catalogIndex, expandPieces, packMix } from '../server/analytics.js';
import { mapDetails, mapAbandoned, discountInput, hasScopes } from '../server/integrations/shopify.js';

const CAT = {
  products: [{ id: 'blk', title: 'Black Essential Basics' }, { id: 'wht', title: 'White Essential Basics' }, { id: 'byo3', title: 'Build Your Own Pack (3 Pack)' }, { id: 'ess2', title: 'Essential Basics - Pack of 2' }],
  variants: [
    { id: 'blk:S', product_id: 'blk', title: 'Black / S' }, { id: 'blk:M', product_id: 'blk', title: 'Black / M' }, { id: 'blk:L', product_id: 'blk', title: 'Black / L' },
    { id: 'wht:S', product_id: 'wht', title: 'White / S' }, { id: 'wht:M', product_id: 'wht', title: 'White / M' }, { id: 'wht:L', product_id: 'wht', title: 'White / L' },
    { id: 'byo3:d', product_id: 'byo3', title: 'Default Title' }, { id: 'ess2:M', product_id: 'ess2', title: 'M' },
  ],
};

test('pack pieces: the theme\'s "Item N" text is matched to the real variant by product title and options', () => {
  const idx = catalogIndex(CAT.products, CAT.variants);
  assert.deepEqual(parsePiece('Black Essential Basics (Black / M)'), { title: 'Black Essential Basics', options: 'Black / M' });
  assert.equal(matchPiece('Black Essential Basics (Black / M)', idx), 'blk:M');
  assert.equal(matchPiece('  black essential basics (black / m) ', idx), 'blk:M', 'case and spaces do not matter');
  assert.equal(matchPiece('White Essential Basics (M)', idx), 'wht:M', 'size only still matches');
  assert.equal(matchPiece('Old Name Boxer (Black / M)', idx), null, 'a renamed product is reported, never guessed');
  assert.equal(matchPiece('Old Name Boxer (Black / M)', idx, new Map([['old name boxer (black / m)', 'blk:M']])), 'blk:M', 'an alias fixes it');
});

test('expandPieces: build-your-own and fixed packs open into real pieces; revenue splits exactly; refunds follow', () => {
  const items = [
    { id: 'l1', order_id: 'o1', product_id: 'byo3', variant_id: 'byo3:d', title: 'Build Your Own Pack (3 Pack)', variant_title: null, quantity: 1, refunded_quantity: 0, price: 80000, discount: 1, properties: { _pack: 'Pack of 3', 'Item 1': 'Black Essential Basics (Black / M)', 'Item 2': 'White Essential Basics (White / L)', 'Item 3': 'Mystery (X)', _Img1: 'x' } },
    { id: 'l2', order_id: 'o1', product_id: 'ess2', variant_id: 'ess2:M', title: 'Essential Basics - Pack of 2', variant_title: 'M', quantity: 2, refunded_quantity: 1, price: 60000, discount: 0, properties: null },
    { id: 'l3', order_id: 'o1', product_id: 'blk', variant_id: 'blk:S', title: 'Black Essential Basics', variant_title: 'Black / S', quantity: 1, refunded_quantity: 0, price: 35000, discount: 0, properties: null },
  ];
  const pieces = expandPieces({ items, ...CAT, components: [{ pack_product_id: 'ess2', component_product_id: 'blk', quantity: 1 }, { pack_product_id: 'ess2', component_product_id: 'wht', quantity: 1 }] });
  const byo = pieces.filter((p) => p.item_id === 'l1');
  assert.equal(byo.length, 3);
  assert.deepEqual(byo.map((p) => p.variant_id), ['blk:M', 'wht:L', null]);
  assert.equal(byo[2].raw, 'Mystery (X)');
  assert.equal(byo.reduce((s, p) => s + p.revenue, 0), 80000 - 1, 'pieces add up to the line exactly');
  const fixed = pieces.filter((p) => p.item_id === 'l2');
  assert.deepEqual(fixed.map((p) => [p.variant_id, p.sold, p.returned, p.units]), [['blk:M', 2, 1, 1], ['wht:M', 2, 1, 1]], 'size comes from the pack variant; refunds apply to each piece');
  assert.equal(fixed.reduce((s, p) => s + p.revenue, 0), 60000, '1 pack kept = 60000');
  const single = pieces.find((p) => p.item_id === 'l3');
  assert.deepEqual([single.variant_id, single.source, single.size, single.colour], ['blk:S', 'item', 'S', 'Black']);
  const mix = packMix(pieces);
  assert.equal(mix.packs, 2);
  assert.equal(mix.unmatched.length, 1);
  assert.equal(mix.combos[0].key, 'Black Essential Basics + Mystery + White Essential Basics');
  assert.equal(mix.by_product[0].title, 'Black Essential Basics');
});

test('Shopify detail mapping: journey, first fulfilment, last delivery, tracking and risk', () => {
  const d = mapDetails({
    id: 'gid://shopify/Order/1', note: 'Call before', customAttributes: [{ key: 'gift', value: 'yes' }],
    customerJourneySummary: { ready: true, daysToConversion: 2, customerOrderIndex: 1, firstVisit: { source: 'instagram', sourceType: 'SOCIAL', referrerUrl: 'https://l.instagram.com/', landingPage: 'https://ivy-wear.com/', occurredAt: '2026-11-01T10:00:00Z', utmParameters: { source: 'ig', medium: 'social', campaign: 'drop01' } }, lastVisit: null },
    fulfillments: [{ createdAt: '2026-11-03T10:00:00Z', deliveredAt: '2026-11-05T12:00:00Z', trackingInfo: [{ company: 'Accurate', number: 'A1' }] }, { createdAt: '2026-11-02T09:00:00Z', deliveredAt: null, trackingInfo: [] }],
    risk: { recommendation: 'ACCEPT' },
  });
  assert.equal(d.fulfilled_at, '2026-11-02T09:00:00Z'); assert.equal(d.delivered_at, '2026-11-05T12:00:00Z');
  assert.deepEqual([d.tracking_company, d.tracking_number, d.risk, d.note], ['Accurate', 'A1', 'accept', 'Call before']);
  assert.equal(d.journey.first.utm.campaign, 'drop01'); assert.equal(d.journey.days, 2); assert.equal(d.attributes.gift, 'yes');
  const a = mapAbandoned({ id: 'gid://shopify/AbandonedCheckout/9', name: '#C9', createdAt: '2026-11-01T00:00:00Z', abandonedCheckoutUrl: 'https://x/recover', discountCodes: [],
    totalPriceSet: { shopMoney: { amount: '455.00' } }, subtotalPriceSet: { shopMoney: { amount: '350.00' } }, customer: null,
    shippingAddress: { firstName: 'Omar', lastName: 'H', phone: '01012345678', province: 'Cairo', city: 'Nasr City' },
    lineItems: { nodes: [{ title: 'Black Essential Basics', variantTitle: 'Black / M', quantity: 1, originalUnitPriceSet: { shopMoney: { amount: '350' } }, customAttributes: [] }] } });
  assert.deepEqual([a.customer_name, a.phone, a.total, a.items[0].price], ['Omar H', '01012345678', 45500, 35000]);
  const di = discountInput({ code: 'OMAR10', title: 'Omar', percent: 10, startsAt: '2026-11-08T00:00:00Z' });
  assert.equal(di.customerGets.value.percentage, 0.1); assert.deepEqual(di.customerGets.items, { all: true }); assert.ok(!('customerSelection' in di), 'deprecated field not used');
  assert.equal(hasScopes(['read_orders', 'write_orders'], 'mark_paid'), true);
  assert.equal(hasScopes(['read_orders'], 'mark_paid'), false);
  assert.equal(hasScopes(['write_inventory'], 'costs'), true, 'write implies read');
});
