// Couriers: who carries an order, what they charge per governorate and day, and the one fee function used everywhere
// (docs/superpowers/specs/2026-12-11-production-rounds-and-couriers-design.md, C1-C2). Pure except where a name says db or q.
import { db, withLock } from './db.js';
import { cairoDate } from './money.js';
import { GOVERNORATES, OTHER, govOf, norm } from './governorates.js';
import { getSetting } from './settings.js';
import { sqlSale, sqlValid } from './purpose.js';
import { LATEST_COURIER_JOIN, courierRow, defaultWindow, shipmentGroup } from './shipments.js';

export const ACCURATE = 'Accurate';
export const BOSTA = 'Bosta';
/** Prepaid (InstaPay) orders: the customer paid online, so no cash-collection fee (spec C2.2, ruling R25). */
export const isInstaPay = (o) => /insta\s*pay/i.test(o.payment_method || '');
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
  // Cash-on-delivery only: a prepaid (InstaPay) order has no cash to collect, so only the delivery fee applies.
  const cash = isInstaPay(order) ? 0 : (order.amount ?? Math.max(0, (order.total || 0) - (order.refunded || 0)));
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

/**
 * Pure: the shipping profit of one order (spec C3). feeResult is orderFee's result; outcome 'delivered', or 'returned' for
 * a returned parcel and for a lost one (lost is treated as returned: the customer paid nothing, the courier's return fee is
 * the cost). paid = shipping_paid, else shipping. A missing paid or fee is unknown, never 0: { unknown: true }.
 */
export function shippingProfit(order, feeResult, outcome) {
  const paidRaw = order.shipping_paid ?? order.shipping;
  if (paidRaw == null || feeResult?.fee == null) return { unknown: true };
  const cost = Number(feeResult.fee);
  if (outcome === 'delivered') {
    const paid = Number(paidRaw);
    return { paid, cost, profit: paid - cost };
  }
  return { paid: 0, cost, profit: -cost };
}

/**
 * Pure: what customers pay for shipping per governorate key: the most common shipping_paid (else shipping) over the sales
 * of the last 60 days ending at `today` (see defaultWindow). A tie goes to the higher value. Governorates that do not
 * match are left out. rows: { governorate, province_code, local_date, shipping_paid, shipping }.
 */
export function customersPay(rows, aliases, today) {
  const { from, to } = defaultWindow(today);
  const counts = new Map();
  for (const o of rows) {
    const date = String(o.local_date).slice(0, 10);
    const paid = o.shipping_paid ?? o.shipping;
    const gov = govOf(o.governorate, o.province_code, aliases);
    if (!gov || paid == null || date < from || date > to) continue;
    if (!counts.has(gov)) counts.set(gov, new Map());
    const m = counts.get(gov);
    m.set(Number(paid), (m.get(Number(paid)) || 0) + 1);
  }
  const out = {};
  for (const [gov, m] of counts) {
    let best = null; let bestN = -1;
    for (const [value, n] of m) if (n > bestN || (n === bestN && value > best)) { best = value; bestN = n; }
    out[gov] = best;
  }
  return out;
}

/** The latest courier statement row of an order: its fee and return fee (courier_shipments). Shared by the P&L shipping profit and automatic order money. */
export const LATEST_STATEMENT_FEE_JOIN = `left join lateral (select cs.fee as sf_fee, cs.return_fee as sf_return_fee from courier_shipments cs join courier_statements st on st.id = cs.statement_id
      where cs.order_id = o.id order by st.statement_date desc, cs.id desc limit 1) sf on true`;

/**
 * Pure: the statement fee of an order (spec C2, statement first). row: sf_fee / sf_return_fee from LATEST_STATEMENT_FEE_JOIN.
 * Delivered: the fee. Returned or lost: fee + return fee (C2.1). null when the statement does not say (a blank cell is
 * unknown, never 0): the rate decides then.
 */
export function statementFeeFor(row, outcome) {
  if (row.sf_fee == null) return null;
  if (outcome === 'delivered') return Number(row.sf_fee);
  return row.sf_return_fee != null ? Number(row.sf_fee) + Number(row.sf_return_fee) : null;
}

const OVERCHARGE = 100; // piastres: a statement fee more than the rate by over 1.00 EGP is listed
const GOV_NAME = Object.fromEntries(GOVERNORATES.map((g) => [g.key, g]));

/**
 * The shipping profit for sales orders placed in [from, to] (Cairo dates). Each order's outcome comes from shipmentGroup
 * with LATEST_COURIER_JOIN. Its statement fee is the latest courier statement row's fee (courier_shipments.fee; for a
 * returned or lost parcel fee + return_fee, spec C2.1), passed to orderFee as order.statement_fee. An order whose fee is
 * unknown is left out of every total and counted in unknown_orders / unknown_paid. Lost parcels (a Bosta 'lost' statement
 * row that decides the group) count as returned for the money and are listed apart as `lost`.
 */
export async function shippingProfitReport({ from, to }) {
  const data = await loadCourierData();
  const rows = await db.rows(`select o.id, o.name, o.local_date, o.governorate, o.province_code, o.payment_method, o.shipping, o.shipping_paid, o.total, o.refunded,
      o.fulfilled_at, o.fulfillment_status, o.delivered_at, o.cancelled_at, o.financial_status, o.shipment_status, o.shipment_status_at, o.created_at,
      ls.statement_date, ls.status as statement_status, ls.courier_at, pc.parcel_courier, sc.statement_courier, sf.sf_fee, sf.sf_return_fee
    from orders o
    ${LATEST_COURIER_JOIN}
    left join lateral (select p.courier as parcel_courier from courier_parcels p where p.order_id = o.id and p.forward
      order by p.event_at desc, p.id desc limit 1) pc on true
    left join lateral (select st.courier as statement_courier from courier_shipments cs join courier_statements st on st.id = cs.statement_id
      where cs.order_id = o.id order by st.statement_date desc, cs.id desc limit 1) sc on true
    ${LATEST_STATEMENT_FEE_JOIN}
    where ${sqlSale('o')} and o.local_date between $1 and $2`, [from, to]);
  const totals = { delivered: 0, returned: 0, paid: 0, cost: 0, profit: 0, unknown_orders: 0, unknown_paid: 0 };
  const byGov = new Map(); const orders = []; const overcharged = [];
  let lost = 0; let withCourier = 0;
  const waiting = []; // still with the courier: listed, no profit counted yet (spec C3)
  for (const o of rows) {
    const ship = shipmentGroup(o, courierRow(o));
    const isLost = ship.group === 'with_courier' && ship.source === 'statement' && o.statement_status === 'lost';
    let outcome;
    if (ship.group === 'delivered') outcome = 'delivered';
    else if (ship.group === 'returned' || isLost) outcome = 'returned';
    else {
      if (ship.group === 'with_courier') {
        withCourier++;
        const fw = orderFee({ ...o, statement_fee: null }, data, { outcome: 'delivered' }); // only the governorate and courier are needed here
        waiting.push({ id: o.id, name: o.name, handed_over: handoverOf(o), gov: fw.gov, courier: data.couriers.find((c) => c.id === fw.courier_id)?.name ?? null });
      }
      continue;
    }
    if (isLost) lost++;
    const statementFee = statementFeeFor(o, outcome);
    const fr = orderFee({ ...o, statement_fee: statementFee }, data, { outcome });
    const sp = shippingProfit(o, fr, outcome);
    const courier = data.couriers.find((c) => c.id === fr.courier_id)?.name ?? null;
    const local_date = String(o.local_date).slice(0, 10);
    const base = { id: o.id, name: o.name, local_date, gov: fr.gov, courier, outcome: isLost ? 'lost' : outcome };
    if (sp.unknown) {
      // Listed for the owners to fix, never summed: no paid, cost or profit.
      totals.unknown_orders++;
      totals.unknown_paid += Number(o.shipping_paid ?? o.shipping ?? 0);
      orders.push({ ...base, paid: null, cost: null, profit: null, unknown: true, reason: fr.fee == null ? fr.reason : 'no_shipping_paid' });
      continue;
    }
    if (outcome === 'delivered') totals.delivered++;
    else if (!isLost) totals.returned++;
    totals.paid += sp.paid; totals.cost += sp.cost; totals.profit += sp.profit;
    const key = fr.gov ?? '';
    const g = byGov.get(key) || { gov: fr.gov, en: GOV_NAME[fr.gov]?.en ?? null, ar: GOV_NAME[fr.gov]?.ar ?? null, orders: 0, paid: 0, cost: 0, profit: 0 };
    g.orders++; g.paid += sp.paid; g.cost += sp.cost; g.profit += sp.profit;
    byGov.set(key, g);
    orders.push({ ...base, paid: sp.paid, cost: sp.cost, profit: sp.profit, unknown: false, reason: null });
    if (statementFee != null) {
      const agreed = orderFee({ ...o, statement_fee: null }, data, { outcome }).fee;
      if (agreed != null && statementFee - agreed > OVERCHARGE) overcharged.push({ order: { id: o.id, name: o.name, local_date, gov: fr.gov }, charged: statementFee, agreed });
    }
  }
  // Known orders worst first; unknown ones after them.
  orders.sort((a, b) => (a.unknown - b.unknown) || ((a.profit ?? 0) - (b.profit ?? 0)) || String(a.id).localeCompare(String(b.id)));
  overcharged.sort((a, b) => b.charged - b.agreed - (a.charged - a.agreed));
  return {
    from, to, totals, with_courier: withCourier, waiting: waiting.sort((a, b) => String(a.handed_over).localeCompare(String(b.handed_over)) || String(a.id).localeCompare(String(b.id))), lost, overcharged,
    // avg_paid / avg_cost: over the known orders of the governorate, rounded half up (null with no known order).
    by_gov: [...byGov.values()].map((g) => ({ ...g, avg_paid: g.orders ? Math.round(g.paid / g.orders) : null, avg_cost: g.orders ? Math.round(g.cost / g.orders) : null }))
      .sort((a, b) => a.profit - b.profit),
    orders,
  };
}

/**
 * The Couriers page data: couriers, their in-use dates, the rates grid (every governorate and the 'other' row, per courier:
 * the price in force on `today`, and its history, newest first), what customers pay, and the governorate texts that
 * match nothing (with their order counts).
 */
export async function couriersOverview(today = cairoDate()) {
  const data = await loadCourierData();
  const name = (id) => data.couriers.find((c) => c.id === id)?.name ?? null;
  const couriers = data.couriers.map((c) => ({ id: c.id, name: c.name, active: c.active, cod_fee_pct: Number(c.cod_fee_bp) / 100, cod_fee_bp: Number(c.cod_fee_bp), notes: c.notes ?? null }));
  const in_use = data.inUse.map((u) => ({ courier_id: u.courier_id, name: name(u.courier_id), from_date: String(u.from_date).slice(0, 10) }));
  const perCourier = (courierId, gov) => {
    const history = data.rates.filter((r) => r.courier_id === courierId && r.gov === gov)
      .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))
      .map((r) => ({ delivery_fee: r.delivery_fee == null ? null : Number(r.delivery_fee), return_fee: r.return_fee == null ? null : Number(r.return_fee), effective_from: String(r.effective_from).slice(0, 10) }));
    const now = history.find((h) => h.effective_from <= today) ?? null;
    return { delivery_fee: now?.delivery_fee ?? null, return_fee: now?.return_fee ?? null, effective_from: now?.effective_from ?? null, history };
  };
  const govRows = [...GOVERNORATES.map((g) => ({ gov: g.key, en: g.en, ar: g.ar })), { gov: OTHER, en: 'Other governorates', ar: null }];
  const rates = govRows.map((row) => ({ ...row, per_courier: Object.fromEntries(data.couriers.map((c) => [String(c.id), perCourier(c.id, row.gov)])) }));
  const sales = await db.rows(`select o.governorate, o.province_code, o.local_date, o.shipping, o.shipping_paid from orders o
    where ${sqlSale('o')} and o.local_date >= $1`, [defaultWindow(today).from]);
  const customers_pay = customersPay(sales, data.aliases, today);
  const texts = await db.rows(`select o.governorate, o.province_code, count(*)::int as orders from orders o
    where ${sqlValid('o')} and nullif(trim(o.governorate), '') is not null group by o.governorate, o.province_code`);
  const unmatchedCounts = new Map();
  for (const t of texts) {
    if (govOf(t.governorate, t.province_code, data.aliases)) continue;
    unmatchedCounts.set(t.governorate, (unmatchedCounts.get(t.governorate) || 0) + t.orders);
  }
  const unmatched = [...unmatchedCounts].map(([governorate, orders]) => ({ governorate, orders })).sort((a, b) => b.orders - a.orders);
  return { couriers, in_use, rates, customers_pay, unmatched };
}
