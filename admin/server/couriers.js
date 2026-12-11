// Couriers: who carries an order, what they charge per governorate and day, and the one fee function used everywhere
// (docs/superpowers/specs/2026-12-11-production-rounds-and-couriers-design.md, C1-C2). Pure except where a name says db or q.
import { db, withLock } from './db.js';
import { cairoDate } from './money.js';
import { OTHER, govOf, norm } from './governorates.js';
import { getSetting } from './settings.js';

export const ACCURATE = 'Accurate';
export const BOSTA = 'Bosta';
export const COURIERS_FLAG = 'couriers_migrated';
const SEED_FROM = '2000-01-01';
const FEE_KEYS = ['cairo', 'giza', 'alexandria', 'damietta'];

/** The couriers, their in-use dates, their dated rates and the governorate aliases, for one pass. q: db or a transaction. */
export async function loadCourierData(q = db) {
  const rows = async (sql) => (await q.query(sql)).rows;
  const couriers = await rows('select id, name, active, cod_fee_bp, notes from couriers order by id');
  const inUse = await rows('select courier_id, from_date from courier_in_use order by from_date');
  const rates = await rows('select courier_id, gov, delivery_fee, return_fee, effective_from from courier_rates order by effective_from');
  const aliases = new Map((await rows('select text, gov from governorate_aliases')).map((r) => [norm(r.text), r.gov]));
  return { couriers, inUse, rates, aliases };
}

const byName = (data, name) => {
  const n = String(name ?? '').trim().toLowerCase();
  return n ? data.couriers.find((c) => c.name.toLowerCase() === n) ?? null : null;
};

/** The handover date (a Cairo date): the Shopify fulfilment date, given as `handover` or from fulfilled_at. */
export const handoverOf = (o) => o.handover ?? (o.fulfilled_at ? cairoDate(o.fulfilled_at) : null);

/**
 * Pure: the courier id that carried an order. A forward Bosta parcel matched to it (`parcel_courier`), else the courier
 * of its latest statement row (`statement_courier`), else the courier in use on the handover date (the order date when
 * there is none). null when no courier was in use.
 */
export function courierFor(order, data) {
  const parcel = byName(data, order.parcel_courier);
  if (parcel) return parcel.id;
  const statement = byName(data, order.statement_courier);
  if (statement) return statement.id;
  const date = handoverOf(order) ?? order.local_date;
  const use = data.inUse.filter((u) => String(u.from_date) <= date).sort((a, b) => String(a.from_date).localeCompare(String(b.from_date))).at(-1);
  return use ? use.courier_id : null;
}

/** The rate row in force: the latest for (courier, governorate) on or before the date, else the courier's 'other' row. */
function rateFor(data, courierId, gov, date) {
  const latest = (g) => data.rates
    .filter((r) => r.courier_id === courierId && r.gov === g && String(r.effective_from) <= date)
    .sort((a, b) => String(a.effective_from).localeCompare(String(b.effective_from))).at(-1) ?? null;
  return gov ? latest(gov) ?? latest(OTHER) : latest(OTHER);
}

/**
 * Pure: what one order's courier costs. outcome 'delivered' (cash-on-delivery) or 'returned'. The cash is order.amount
 * (or total less refunds), and the courier's cash-collection fee (basis points) is added to a delivered order's fee.
 * Order: a statement fee for the order (order.statement_fee) wins; else the rate for the courier, governorate and handover.
 * fee is null when unknown (reason: no_courier | no_gov | no_rate); it is never 0 for an unknown price.
 */
export function orderFee(order, data, { outcome = 'delivered' } = {}) {
  const date = handoverOf(order) ?? order.local_date;
  const courier_id = courierFor(order, data);
  const gov = govOf(order.governorate, order.province_code, data.aliases);
  const base = { fee: null, delivery: null, cod: null, ret: null, courier_id, gov, reason: null };
  if (order.statement_fee != null) return { ...base, fee: Number(order.statement_fee), reason: 'statement' };
  if (courier_id == null) return { ...base, reason: 'no_courier' };
  const rate = rateFor(data, courier_id, gov, date);
  if (!rate) return { ...base, reason: gov ? 'no_rate' : 'no_gov' };
  if (outcome === 'returned') {
    if (rate.return_fee == null) return { ...base, reason: 'no_rate' };
    return { ...base, fee: Number(rate.return_fee), ret: Number(rate.return_fee), reason: 'rate' };
  }
  if (rate.delivery_fee == null) return { ...base, reason: 'no_rate' };
  const cash = order.amount ?? Math.max(0, (order.total || 0) - (order.refunded || 0));
  const bp = Number(data.couriers.find((c) => c.id === courier_id)?.cod_fee_bp) || 0;
  const cod = Math.round((cash * bp) / 10000);
  return { ...base, fee: Number(rate.delivery_fee) + cod, delivery: Number(rate.delivery_fee), cod, reason: 'rate' };
}

/**
 * Writes order-money settings (the shape of orderMoneySettings()) into the courier tables. Idempotent.
 * accurate: the fees and other_fee become Accurate's rates from 2000-01-01. bosta: cod_fee_bp, the in-use date and the
 * rates from bosta.from (no switch date: no Bosta prices). A null price removes that rate row (unless it has a return fee).
 */
export async function copyOrderMoneyToCouriers(s, q = db, { accurate = true, bosta = true } = {}) {
  const ids = Object.fromEntries((await q.query('select id, name from couriers')).rows.map((c) => [c.name, c.id]));
  const put = async (courierId, gov, fee, from) => {
    if (fee == null) {
      await q.query('delete from courier_rates where courier_id = $1 and gov = $2 and effective_from = $3 and return_fee is null', [courierId, gov, from]);
      await q.query('update courier_rates set delivery_fee = null where courier_id = $1 and gov = $2 and effective_from = $3', [courierId, gov, from]);
      return;
    }
    await q.query(`insert into courier_rates(courier_id, gov, delivery_fee, return_fee, effective_from) values ($1,$2,$3,null,$4)
      on conflict (courier_id, gov, effective_from) do update set delivery_fee = excluded.delivery_fee`, [courierId, gov, Number(fee), from]);
  };
  if (accurate && ids[ACCURATE]) {
    for (const k of FEE_KEYS) await put(ids[ACCURATE], k, s.fees?.[k], SEED_FROM);
    await put(ids[ACCURATE], OTHER, s.other_fee, SEED_FROM);
  }
  if (bosta && ids[BOSTA]) {
    const b = s.bosta || {};
    await q.query('update couriers set cod_fee_bp = $2 where id = $1', [ids[BOSTA], Number(b.cod_fee_bp) || 0]);
    await q.query('delete from courier_in_use where courier_id = $1', [ids[BOSTA]]);
    if (b.from) {
      const from = String(b.from).slice(0, 10);
      await q.query('insert into courier_in_use(courier_id, from_date) values ($1,$2) on conflict (from_date) do update set courier_id = excluded.courier_id', [ids[BOSTA], from]);
      for (const k of FEE_KEYS) await put(ids[BOSTA], k, b.fees?.[k], from);
      await put(ids[BOSTA], OTHER, b.other_fee, from);
    }
  }
}

/** The one-time copy of the live order money settings into the courier tables. Runs under the bootstrap lock (so two
 *  instances never copy at once) and re-reads the couriers_migrated flag inside it. loadSettings: orderMoneySettings. */
export async function migrateCouriersOnce(loadSettings) {
  const r = await withLock('bootstrap', async () => {
    if (await getSetting(COURIERS_FLAG, null)) return false;
    const s = await loadSettings();
    await db.tx(async (q) => {
      await copyOrderMoneyToCouriers(s, q);
      await q.query(`insert into settings(key, value, updated_at) values ($1, $2, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()`, [COURIERS_FLAG, JSON.stringify(true)]);
    });
    return true;
  });
  return r === true;
}
