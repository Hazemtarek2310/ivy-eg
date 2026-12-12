// Automatic order money: records what orders do to the brand's accounts, so balances follow the orders by themselves.
// - InstaPay orders (payment method "InstaPay", paid): a sale into the InstaPay account on the order date.
// - Cash-on-delivery orders, once delivered: the cash is held by the courier (sale into the courier account), the
//   courier's delivery fee (expense from the courier account), and N working days later the courier's transfer of
//   the rest into the InstaPay account.
// Rows are reconciled with the orders on every run (refunds lower them, cancellations remove them), never twice
// (reference 'auto:<order>:<part>'), and nothing dated in a closed month is touched. See docs/MONEY_RULES.md 8c.
import { db } from './db.js';
import { getSetting, setSetting } from './settings.js';
import { cairoDate, monthOf } from './money.js';
import { lockedMonths } from './locks.js';
import { shipmentGroup, courierRow, LATEST_COURIER_JOIN } from './shipments.js';
import { loadCourierData, orderFee, isInstaPay, LATEST_STATEMENT_FEE_JOIN, statementFeeFor } from './couriers.js';
import { legacyGovKey } from './governorates.js';

export const DEFAULT_SETTINGS = {
  on: false, from: null, instapay_account_id: null, courier_account_id: null,
  // Accurate's delivery fee per governorate, in piastres (75 EGP Cairo/Giza, 120 EGP Alexandria/Damietta).
  fees: { cairo: 7500, giza: 7500, alexandria: 12000, damietta: 12000 }, other_fee: null,
  working_days: 3, weekend: [5, 6], // Friday and Saturday (getUTCDay numbers)
  // Moving to Bosta: orders handed to the courier on or after `from` (a Cairo date) use Bosta's prices instead of the
  // fees above, plus Bosta's cash-collection fee (basis points of the cash collected). No date: nothing changes.
  bosta: { from: null, fees: {}, other_fee: null, cod_fee_bp: 0 },
};

export async function orderMoneySettings(q = db) {
  const s = await getSetting('order_money', null, q);
  return { ...DEFAULT_SETTINGS, ...(s || {}), fees: { ...DEFAULT_SETTINGS.fees, ...(s?.fees || {}) }, bosta: { ...DEFAULT_SETTINGS.bosta, ...(s?.bosta || {}) } };
}
export const saveOrderMoneySettings = (s) => setSetting('order_money', s);

const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
/** Pure: the date `n` working days after `date` (the weekend days do not count). Thursday + 3 (Fri/Sat off) = Tuesday. */
export function addWorkingDays(date, n, weekend = [5, 6]) {
  let d = date;
  for (let k = 0; k < n;) { d = addDays(d, 1); if (!weekend.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) k++; }
  return d;
}

/** Pure: governorate text from Shopify -> 'cairo' | 'giza' | 'alexandria' | 'damietta' | null (the old substring table). */
export const govKey = legacyGovKey;
/** Pure: the courier's fee for an order's governorate; null when it is not known (the order is flagged). */
export function feeFor(governorate, s) {
  const k = govKey(governorate);
  if (k && s.fees[k] != null) return Number(s.fees[k]);
  return s.other_fee != null ? Number(s.other_fee) : null;
}

/**
 * Pure: the courier's whole fee for a delivered COD order. `handover` is the Cairo date the parcel went to the courier.
 * On or after the Bosta switch date: Bosta's area price + its cash-collection fee on `amount`; before it: the fees above.
 * null when the price is not known (the order is flagged, never guessed).
 */
export function courierFee(governorate, s, amount, handover) {
  const b = s.bosta || {};
  if (b.from && handover && handover >= b.from) {
    const area = feeFor(governorate, { fees: b.fees || {}, other_fee: b.other_fee ?? null });
    if (area == null) return null;
    return area + Math.round(((amount || 0) * (Number(b.cod_fee_bp) || 0)) / 10000);
  }
  return feeFor(governorate, s);
}

export { isInstaPay };
const PAID = ['paid', 'partially_refunded'];
const at = (x) => (x ? Date.parse(x) : NaN);

/**
 * Pure: the automatic rows one order should have now. Returns { rows: [{ part, kind, subtype, date, amount, account_id,
 * to_account_id?, category? }], holding?: { delivered, expected, amount, fee }, flag?: 'no_fee' }.
 * o: an order row with shipment fields, plus statement_date / statement_status of its latest courier statement row.
 */
export function plannedRows(o, s, today) {
  const out = { rows: [] };
  const fromAt = at(s.from);
  if (!s.on || !Number.isFinite(fromAt) || o.test || o.excluded) return out;
  if (!['sale', 'friends_family'].includes(o.purpose || 'sale')) return out; // gifts bring no money in
  const amount = Math.max(0, (o.total || 0) - (o.refunded || 0));
  if (isInstaPay(o)) {
    if (o.cancelled_at || !PAID.includes(o.financial_status) || !amount || !(at(o.created_at) >= fromAt)) return out;
    out.rows.push({ part: 'instapay', kind: 'sale', subtype: 'instapay', date: o.local_date, amount, account_id: s.instapay_account_id });
    return out;
  }
  // Cash on delivery: only once delivered, and only deliveries from the switch-on moment. A cancelled order brings no money.
  if (o.cancelled_at || o.financial_status === 'refunded') return out;
  const ship = shipmentGroup(o, courierRow(o));
  if (ship.group !== 'delivered' || !ship.since || !(at(ship.since) >= fromAt) || !amount) return out;
  const delivered = cairoDate(ship.since);
  const handover = o.fulfilled_at ? cairoDate(o.fulfilled_at) : delivered;
  // The courier price tables when loaded for this run (syncOrderMoney); otherwise the settings fees (pure callers).
  // The courier statement fee first (spec C2): a blank statement cell is unknown, so the rate decides.
  const statementFee = statementFeeFor(o, 'delivered');
  const fee = s._courierData ? orderFee({ ...o, amount, handover, statement_fee: statementFee }, s._courierData, { outcome: 'delivered' }).fee
    : statementFee ?? courierFee(o.governorate, s, amount, handover);
  out.rows.push({ part: 'cod', kind: 'sale', subtype: 'cod', date: delivered, amount, account_id: s.courier_account_id });
  if (fee) out.rows.push({ part: 'cod_fee', kind: 'expense', subtype: 'courier_fees', date: delivered, amount: Math.min(fee, amount), account_id: s.courier_account_id, category: 'courier' });
  const expected = addWorkingDays(delivered, Number(s.working_days) || 0, s.weekend || []);
  const payout = amount - Math.min(fee || 0, amount);
  if (expected <= today && payout > 0) out.rows.push({ part: 'cod_payout', kind: 'transfer', subtype: 'courier_payout', date: expected, amount: payout, account_id: s.courier_account_id, to_account_id: s.instapay_account_id });
  else if (expected > today) out.holding = { delivered, expected, amount, fee };
  if (fee == null) out.flag = 'no_fee';
  return out;
}

/** Orders that can have automatic rows: placed or delivered after (switch-on − 60 days), with their latest statement row. */
async function candidateOrders(s, q) {
  const since = new Date(at(s.from) - 60 * 86400_000).toISOString();
  return (await q.query(`select o.id, o.name, o.local_date, o.created_at, o.customer_name, o.governorate, o.total, o.refunded, o.financial_status, o.payment_method,
      o.purpose, o.test, o.excluded, o.cancelled_at, o.fulfillment_status, o.fulfilled_at, o.delivered_at, o.shipment_status, o.shipment_status_at,
      ls.statement_date, ls.status as statement_status, ls.courier_at, o.province_code, pc.parcel_courier, sc.statement_courier, sf.sf_fee, sf.sf_return_fee
    from orders o
    ${LATEST_COURIER_JOIN}
    ${LATEST_STATEMENT_FEE_JOIN}
    left join lateral (select p.courier as parcel_courier from courier_parcels p where p.order_id = o.id and p.forward
      order by p.event_at desc, p.id desc limit 1) pc on true
    left join lateral (select st.courier as statement_courier from courier_shipments cs join courier_statements st on st.id = cs.statement_id
      where cs.order_id = o.id order by st.statement_date desc, cs.id desc limit 1) sc on true
    where o.created_at >= $1 or o.delivered_at >= $1 or o.shipment_status_at >= $1
      or exists (select 1 from transactions t where t.order_id = o.id and t.reference like 'auto:%' and t.deleted_at is null)`, [since])).rows;
}

/**
 * Bring the automatic rows in line with the orders. Returns counts, what the courier holds, and flagged orders.
 * dry: work out what would change (and what the courier holds) without writing anything, and without a sync_runs row.
 * A real run while on is logged in sync_runs (integration 'order_money'); the dashboard shows the last one that worked.
 */
export async function syncOrderMoney({ today = cairoDate(), dry = false } = {}) {
  if (dry || !(await orderMoneySettings()).on) return runOrderMoney({ today, dry });
  const run = await db.one("insert into sync_runs(integration) values ('order_money') returning id");
  try {
    const res = await runOrderMoney({ today, dry });
    await db.query('update sync_runs set finished_at = now(), ok = true, stats = $1 where id = $2', [JSON.stringify({ added: res.added, changed: res.changed, removed: res.removed }), run.id]);
    return res;
  } catch (e) {
    await db.query('update sync_runs set finished_at = now(), ok = false, error = $1 where id = $2', [e.message, run.id]);
    throw e;
  }
}

/** The Postgres advisory lock that serialises order-money runs (manual, courier rate save, Shopify sync, cron). */
export const ORDER_MONEY_LOCK = 7310006;

async function runOrderMoney({ today, dry }) {
  if (dry) return runOrderMoneyIn(db, { today, dry });
  // A real run takes the lock first, then reads everything it decides from and writes, all in one transaction. Two runs
  // can never interleave, so the second one sees the rows the first one wrote and records nothing twice.
  return db.tx(async (q) => {
    await q.query('select pg_advisory_xact_lock($1)', [ORDER_MONEY_LOCK]);
    return runOrderMoneyIn(q, { today, dry });
  });
}

/** One pass through q (the database or the transaction holding the lock). */
async function runOrderMoneyIn(q, { today, dry }) {
  const s = await orderMoneySettings(q);
  const res = { added: 0, changed: 0, removed: 0, skipped_closed: 0, holding: [], flagged: [] };
  if (!s.on) return { ...res, off: true };
  const accounts = new Set((await q.query('select id from accounts')).rows.map((a) => a.id));
  if (!accounts.has(Number(s.instapay_account_id)) || !accounts.has(Number(s.courier_account_id))) throw new Error('Choose the InstaPay and courier accounts in Cash & accounts → Automatic order money');
  const courierCat = (await q.query("select id from categories where name = 'Courier & delivery'")).rows[0]?.id ?? null;
  const locked = await lockedMonths(q);
  const open = (d) => !locked.has(monthOf(String(d).slice(0, 10)));
  const orders = await candidateOrders(s, q);
  const sd = { ...s, _courierData: await loadCourierData(q) }; // the courier prices, read once for the whole run
  const existing = new Map((await q.query("select * from transactions where reference like 'auto:%' and deleted_at is null")).rows.map((t) => [t.reference, t]));
  const same = (t, r) => t.kind === r.kind && String(t.date).slice(0, 10) === r.date && Number(t.amount) === r.amount && t.account_id === Number(r.account_id) && (t.to_account_id ?? null) === (r.to_account_id ? Number(r.to_account_id) : null);
  for (const o of orders) {
    const plan = plannedRows(o, sd, today);
    if (plan.holding) res.holding.push({ order_id: o.id, name: o.name, customer_name: o.customer_name, governorate: o.governorate, ...plan.holding });
    if (plan.flag) res.flagged.push({ order_id: o.id, name: o.name, governorate: o.governorate, reason: plan.flag });
    const want = new Map(plan.rows.map((r) => [`auto:${o.id}:${r.part}`, r]));
    for (const [ref, r] of want) {
      const t = existing.get(ref);
      if (t && same(t, r)) continue;
      if (!open(r.date) || (t && !open(t.date))) { res.skipped_closed++; continue; }
      const category = r.category === 'courier' ? courierCat : null;
      if (t) {
        if (!dry) await q.query('update transactions set kind=$1, subtype=$2, date=$3, amount=$4, account_id=$5, to_account_id=$6, category_id=$7, updated_at=now() where id=$8',
          [r.kind, r.subtype, r.date, r.amount, r.account_id, r.to_account_id ?? null, category, t.id]);
        res.changed++;
      } else {
        if (!dry) await q.query(`insert into transactions(kind, subtype, date, amount, account_id, to_account_id, category_id, description, reference, order_id, status, approved_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'approved',now())`,
        [r.kind, r.subtype, r.date, r.amount, r.account_id, r.to_account_id ?? null, category, describe(r, o), ref, o.id]);
        res.added++;
      }
    }
    for (const [ref, t] of existing) {
      if (!ref.startsWith(`auto:${o.id}:`) || want.has(ref)) continue;
      if (!open(t.date)) { res.skipped_closed++; continue; }
      if (!dry) await q.query('update transactions set deleted_at = now() where id = $1', [t.id]);
      res.removed++;
    }
  }
  res.holding.sort((a, b) => a.expected.localeCompare(b.expected));
  return res;
}

function describe(r, o) {
  if (r.part === 'instapay') return `InstaPay order ${o.name}`;
  if (r.part === 'cod') return `COD collected by the courier: ${o.name}`;
  if (r.part === 'cod_fee') return `Courier delivery fee: ${o.name}`;
  return `Courier transfer for ${o.name}`;
}
