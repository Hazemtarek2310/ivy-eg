// Couriers: governorates, dated prices per courier, the one fee function (spec C1-C2), and the Shopify fields it reads.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-couriers-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { setSetting } = await import('../server/settings.js');
const { bootstrap } = await import('../server/app.js');
const { govOf } = await import('../server/governorates.js');
const { loadCourierData, courierFor, orderFee, migrateCouriersOnce } = await import('../server/couriers.js');
const { govKey } = await import('../server/ordermoney.js');
const { copyOrderMoneyToCouriers } = await import('../server/couriers.js');
const { mapOrder } = await import('../server/integrations/shopify.js');

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/shopify.json', import.meta.url)));

// The live settings as they are before this version: Cairo at 80 EGP (a non-default value, so the copy is visible).
before(async () => {
  await connect({ memory: true });
  await setSetting('order_money', { on: false, fees: { cairo: 8000 } });
  await bootstrap({ log: () => {} });
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('govOf: names in English and Arabic, codes, and aliases; unknown text is null', () => {
  assert.equal(govOf('Cairo', null, new Map()), 'cairo');
  assert.equal(govOf('Cairo Governorate', null, new Map()), 'cairo');
  assert.equal(govOf('القاهرة', null, new Map()), 'cairo');
  assert.equal(govOf('محافظة القاهرة', null, new Map()), 'cairo');
  assert.equal(govOf('Giza', null, new Map()), 'giza');
  assert.equal(govOf('Al Jizah', null, new Map()), 'giza');
  assert.equal(govOf('الجيزة', null, new Map()), 'giza');
  assert.equal(govOf('Alexandria', null, new Map()), 'alexandria');
  assert.equal(govOf('الاسكندرية', null, new Map()), 'alexandria', 'plain alef spelling');
  assert.equal(govOf('الإسكندرية', null, new Map()), 'alexandria', 'hamza alef spelling');
  assert.equal(govOf('Kafr el-Sheikh', null, new Map()), 'kafr_el_sheikh');
  assert.equal(govOf('Aswan', null, new Map()), 'aswan');
  assert.equal(govOf('Narnia', null, new Map()), null);
  assert.equal(govOf('', null, new Map()), null);
  assert.equal(govOf('Cairo', 'EG-C', new Map()), 'cairo', 'code first');
  assert.equal(govOf('Something else', 'EG-GZ', new Map()), 'giza', 'the code wins over the text');
  assert.equal(govOf('Something else', 'GZ', new Map()), 'giza', 'Shopify codes without the EG- prefix');
  assert.equal(govOf('Masr el gedida', null, new Map([['masr gedida', 'cairo']])), 'cairo', 'alias');
  assert.equal(govOf('6th of October', null, new Map()), 'giza', 'Shopify extra province');
  assert.equal(govOf('Helwan', null, new Map()), 'cairo', 'Shopify extra province');
});

test('govOf covers every text the old govKey matched (same key)', () => {
  const old = ['Cairo', 'Giza', 'Al Jizah', 'Alexandria', 'دمياط', 'القاهرة', 'الجيزة', 'الإسكندرية', 'New Cairo', 'Cairo, Egypt',
    'Alexandria City', 'Alex', 'Giza Governorate', 'Jiza', 'الاسكندرية', 'دمياط الجديدة', 'القاهرة الجديدة', 'Damiet', 'Alexandria Governorate'];
  for (const t of old) {
    assert.ok(govKey(t), `the old regex matches ${t}`);
    assert.equal(govOf(t, null, new Map()), govKey(t), t);
  }
});

test('govOf: the old substring forms still map (last resort), ambiguity never falls back', () => {
  assert.equal(govOf('بالقاهرة', null, new Map()), 'cairo');
  assert.equal(govOf('بالاسكندرية', null, new Map()), 'alexandria');
  assert.equal(govOf('Alexandrian', null, new Map()), 'alexandria');
  assert.equal(govOf('Cairotown', null, new Map()), 'cairo');
  assert.equal(govOf('Cairo Giza', null, new Map()), null, 'two named: null, the fallback does not run');
});

test('govOf: a text naming two governorates is ambiguous and maps to null', () => {
  assert.equal(govOf('Cairo Giza', null, new Map()), null);
  assert.equal(govOf('Alexandria, Damietta', null, new Map()), null);
  assert.equal(govOf('Narnia', null, new Map()), null, 'nothing named');
});

const ACC = 1, BOS = 2;
const data = {
  couriers: [{ id: ACC, name: 'Accurate', active: true, cod_fee_bp: 0 }, { id: BOS, name: 'Bosta', active: true, cod_fee_bp: 100 }],
  inUse: [{ courier_id: ACC, from_date: '2000-01-01' }, { courier_id: BOS, from_date: '2026-12-05' }],
  rates: [
    { courier_id: ACC, gov: 'cairo', delivery_fee: 7500, return_fee: null, effective_from: '2000-01-01' },
    { courier_id: ACC, gov: 'alexandria', delivery_fee: 12000, return_fee: null, effective_from: '2000-01-01' },
    { courier_id: BOS, gov: 'cairo', delivery_fee: 6500, return_fee: null, effective_from: '2026-12-05' },
    { courier_id: BOS, gov: 'cairo', delivery_fee: 7000, return_fee: null, effective_from: '2026-12-20' },
    { courier_id: ACC, gov: 'other', delivery_fee: null, return_fee: null, effective_from: '2000-01-01' },
  ],
  aliases: new Map(),
};
const cairo = (o = {}) => ({ id: 'o1', name: '#1', local_date: '2026-12-09', governorate: 'Cairo', total: 110500, refunded: 0, fulfilled_at: '2026-12-09T15:00:00Z', ...o });

test('orderFee: Accurate Cairo delivered = 7500; no courier fee rows are invented', () => {
  const r = orderFee(cairo({ fulfilled_at: '2026-11-18T12:00:00Z', local_date: '2026-11-18' }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 7500, 'before the Bosta switch date');
  assert.equal(r.courier_id, ACC);
  assert.equal(r.gov, 'cairo');
  assert.equal(r.reason, 'rate');
});

test('orderFee: Bosta Cairo 6500 at 100 bp on 110500 = 7605 (cash-collection fee rounded half up)', () => {
  const r = orderFee(cairo({ parcel_courier: 'Bosta', handover: '2026-12-09' }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 6500 + 1105);
  assert.equal(r.delivery, 6500);
  assert.equal(r.cod, 1105);
  assert.equal(r.courier_id, BOS);
});

test('orderFee: a rate change on 2026-12-20 applies only to handover on or after that day', () => {
  const before = orderFee(cairo({ parcel_courier: 'Bosta', fulfilled_at: '2026-12-19T10:00:00Z' }), data, { outcome: 'delivered' });
  const on = orderFee(cairo({ parcel_courier: 'Bosta', fulfilled_at: '2026-12-20T10:00:00Z' }), data, { outcome: 'delivered' });
  assert.equal(before.delivery, 6500);
  assert.equal(on.delivery, 7000);
});

test('orderFee: returned with no return fee is unknown, never 0', () => {
  const r = orderFee(cairo(), data, { outcome: 'returned' });
  assert.equal(r.fee, null);
  assert.equal(r.reason, 'no_rate');
});

test('orderFee: a statement fee for the order wins over the rate', () => {
  const r = orderFee(cairo({ statement_fee: 9000 }), data, { outcome: 'delivered' });
  assert.equal(r.fee, 9000);
  assert.equal(r.reason, 'statement');
});

test('orderFee: unknown governorate, unknown courier and no rate are reported, not guessed', () => {
  assert.equal(orderFee(cairo({ governorate: 'Narnia' }), data, { outcome: 'delivered' }).reason, 'no_gov', 'text that matches nothing');
  assert.equal(orderFee(cairo({ governorate: 'Aswan' }), data, { outcome: 'delivered' }).reason, 'no_rate', 'known governorate, no rate, no other row');
  assert.equal(orderFee(cairo({ governorate: null }), data, { outcome: 'delivered' }).reason, 'no_gov');
  const none = { ...data, inUse: [] };
  assert.deepEqual([orderFee(cairo(), none, { outcome: 'delivered' }).fee, orderFee(cairo(), none, { outcome: 'delivered' }).reason], [null, 'no_courier']);
});

test('courierFor: parcel, then statement courier, then the courier in use on the handover date', () => {
  assert.equal(courierFor(cairo({ parcel_courier: 'bosta' }), data), BOS, 'a Bosta parcel, name matched case-insensitively');
  assert.equal(courierFor(cairo({ statement_courier: 'Accurate' }), data), ACC, 'the statement courier');
  assert.equal(courierFor(cairo({ fulfilled_at: '2026-12-04T10:00:00Z' }), data), ACC, 'in use on the handover date: before the switch');
  assert.equal(courierFor(cairo({ fulfilled_at: '2026-12-05T10:00:00Z' }), data), BOS, 'in use from the switch date');
  assert.equal(courierFor(cairo({ fulfilled_at: null, local_date: '2026-12-06' }), data), BOS, 'no handover date: the order date decides');
});

test('migration copies the settings into the courier tables (Cairo at 80 EGP here)', async () => {
  const d = await loadCourierData(db);
  const acc = d.couriers.find((c) => c.name === 'Accurate');
  const bos = d.couriers.find((c) => c.name === 'Bosta');
  assert.ok(acc && bos);
  const rate = d.rates.find((r) => r.courier_id === acc.id && r.gov === 'cairo');
  assert.equal(Number(rate.delivery_fee), 8000);
  assert.equal(rate.effective_from, '2000-01-01');
  assert.equal(d.rates.find((r) => r.courier_id === acc.id && r.gov === 'alexandria').delivery_fee, 12000, 'the default is copied too');
  assert.equal(d.inUse.find((u) => u.courier_id === acc.id).from_date, '2000-01-01');
  assert.equal(d.inUse.some((u) => u.courier_id === bos.id), false, 'Bosta is not in use (no switch date)');
  assert.equal(bos.cod_fee_bp, 0);
  assert.equal(await migrateCouriersOnce(async () => ({})), false, 'runs once: the flag is set');
  // two instances at once: both calls finish, and the in-use row for a date is not duplicated
  const ss = { fees: { cairo: 8000 }, bosta: { from: '2026-12-05', fees: { cairo: 6500 }, cod_fee_bp: 100 } };
  await copyOrderMoneyToCouriers(ss, db);
  await copyOrderMoneyToCouriers(ss, db);
  const inUse = await db.rows("select from_date::text d from courier_in_use where from_date = '2026-12-05'");
  assert.equal(inUse.length, 1, 'copying again changes nothing duplicated');
  assert.equal(Number((await db.one("select delivery_fee from courier_rates r join couriers c on c.id = r.courier_id where c.name = 'Bosta' and r.gov = 'cairo' and r.effective_from = '2026-12-05'")).delivery_fee), 6500);
});

test('Shopify mapping reads the shipping paid after discounts and the province code', () => {
  const node = fixtures.orders.data.orders.nodes[0];
  const { order } = mapOrder(node);
  assert.equal(order.shipping, 10500, 'revenue keeps the shipping before discounts');
  assert.equal(order.shipping_paid, 9500, 'what the customer paid after shipping discounts');
  assert.equal(order.province_code, 'C');
  assert.equal(govOf(order.governorate, order.province_code, new Map()), 'cairo');
  const noField = mapOrder(fixtures.orders.data.orders.nodes[1]).order;
  assert.equal(noField.shipping_paid, null, 'no value from Shopify: null, not 0');
});

