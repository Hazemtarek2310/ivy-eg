// Shipments board: every order that is not shipped yet, with the courier (Accurate Logistics, through its Shopify app),
// delivered, or returned. The newest source decides: a courier statement or the Shopify fulfilment status, whichever is later.
import { db } from './db.js';
import { cairoDate } from './money.js';
import { EXCEPTIONS } from './integrations/bosta.js';

export const GROUPS = ['not_shipped', 'with_courier', 'delivered', 'returned'];
/** Shopify fulfilment displayStatus -> group. Unknown future statuses fall back to with the courier (see shipmentGroup). */
export const STATUS_GROUP = {
  delivered: 'delivered', picked_up: 'delivered',
  failure: 'returned', not_delivered: 'returned', canceled: 'returned',
  in_transit: 'with_courier', out_for_delivery: 'with_courier', attempted_delivery: 'with_courier', confirmed: 'with_courier',
  label_printed: 'with_courier', label_purchased: 'with_courier', label_voided: 'with_courier', ready_for_pickup: 'with_courier',
  fulfilled: 'with_courier', submitted: 'with_courier', marked_as_fulfilled: 'with_courier',
};
// Stuck thresholds. Not shipped: 3 days or more (the same count as the Overview's unfulfilled alert).
// With the courier: more than 5 days.
export const STUCK_DAYS = { not_shipped: 3, with_courier: 5 };
const isStuck = (group, days) => (group === 'not_shipped' ? days >= STUCK_DAYS.not_shipped : days > STUCK_DAYS.with_courier);
const FULFILLED = ['fulfilled', 'partially_fulfilled'];

export const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
const iso = (x) => (x ? new Date(x).toISOString() : null);
const first = (...xs) => xs.find((x) => x != null) ?? null;

/** Fully refunded: Shopify says refunded, or the refunds reach the total. A partial refund is not a return. */
const fullyRefunded = (o) => o.financial_status === 'refunded' || (o.total > 0 && o.refunded >= o.total);

/**
 * Pure: one order (and its latest courier statement row, if any) -> { group, since, source }.
 * row = { statement_date: 'YYYY-MM-DD', status, at? } from the order's latest courier row: a statement row or a live parcel
 *   event (LATEST_COURIER_JOIN). A live event carries its exact time in `at`.
 * - A statement row decides when there is no Shopify status (shipment_status null), when the Shopify status has no
 *   timestamp (a judgement call: the courier's statement is then the only dated source), or when its date is on or
 *   after the Cairo date of shipment_status_at (on the same date the statement wins).
 * - Otherwise, in order: Shopify delivered (delivered_at, or a status that maps to delivered); handed over and then
 *   cancelled or fully refunded means returned (a partial refund keeps the status it has); the Shopify status via
 *   STATUS_GROUP; fulfilled means with the courier;
 *   nothing fulfilled means not shipped.
 * since: not shipped = order created; with the courier = handover (fulfilled_at); delivered and returned = when that happened.
 */
export function shipmentGroup(o, row = null) {
  const fulfilled = !!o.fulfilled_at || FULFILLED.includes(o.fulfillment_status);
  const shopifyAt = o.shipment_status_at || null;
  const statementWins = !!row && (!o.shipment_status || !shopifyAt || String(row.statement_date).slice(0, 10) >= cairoDate(shopifyAt));
  const statementAt = row ? (row.at ? iso(row.at) : `${String(row.statement_date).slice(0, 10)}T00:00:00Z`) : null;
  let group, source, at;
  if (statementWins) {
    group = row.status === 'delivered' ? 'delivered' : row.status === 'returned' ? 'returned' : 'with_courier';
    source = 'statement'; at = statementAt;
  } else if (o.delivered_at || STATUS_GROUP[o.shipment_status] === 'delivered') {
    group = 'delivered'; source = 'shopify'; at = o.delivered_at || o.shipment_status_at;
  } else if (fulfilled && (o.cancelled_at || fullyRefunded(o))) {
    // Handed over, then cancelled or fully refunded: returned, whatever the Shopify status still says. No refund time is stored, so cancel time is used.
    group = 'returned'; source = 'order'; at = o.cancelled_at || o.fulfilled_at;
  } else if (o.shipment_status) {
    group = STATUS_GROUP[o.shipment_status] ?? 'with_courier'; source = 'shopify'; at = o.shipment_status_at;
  } else if (fulfilled) {
    group = 'with_courier'; source = 'order'; at = o.fulfilled_at;
  } else {
    group = 'not_shipped'; source = 'order'; at = o.created_at;
  }
  let since;
  if (group === 'not_shipped') since = first(o.created_at);
  else if (group === 'with_courier') since = first(o.fulfilled_at, at, o.created_at);
  else since = first(at, o.created_at);
  return { group, since: iso(since), source };
}

/**
 * SQL (for `from orders o`): the order's latest courier row as ls.statement_date, ls.status, ls.courier_at, ls.attempts,
 * ls.exception_code, ls.exception_reason. Two sources, newest date first: the latest statement row, and the latest
 * live event of the order's forward parcel (courier_parcels; customer returns and never-shipped parcels don't count).
 * On the same date the live event wins (it has an exact time). Readers that sum statement fees stay on statements.
 */
export const LATEST_COURIER_JOIN = `left join lateral (select * from (
    (select st.statement_date, s.status, null::timestamptz as courier_at, null::int as attempts, null::int as exception_code, null::text as exception_reason, 0 as pri
      from courier_shipments s join courier_statements st on st.id = s.statement_id
      where s.order_id = o.id order by st.statement_date desc, s.id desc limit 1)
    union all
    (select p.event_date, p.grp, p.event_at, p.attempts, p.exception_code, p.exception_reason, 1
      from courier_parcels p where p.order_id = o.id and p.forward and p.grp in ('with_courier', 'delivered', 'returned', 'lost')
      order by p.event_at desc, p.id desc limit 1)
  ) x order by statement_date desc, pri desc limit 1) ls on true`;
/** The courier row for shipmentGroup from a row selected with LATEST_COURIER_JOIN (statement_date, statement_status, courier_at). */
export const courierRow = (o) => (o.statement_date ? { statement_date: o.statement_date, status: o.statement_status, at: o.courier_at || null } : null);

/** Pure: one order -> the board row, with days since `since` (Cairo dates) and the stuck flag. */
export function shipmentRow(o, row, today) {
  const { group, since, source } = shipmentGroup(o, row);
  const days = since ? daysBetween(cairoDate(since), today) : null;
  const stuck = group in STUCK_DAYS && days != null && isStuck(group, days);
  return {
    id: o.id, name: o.name, local_date: o.local_date, customer_name: o.customer_name ?? null, governorate: o.governorate ?? null,
    total: o.total, purpose: o.purpose ?? 'sale', group, days, stuck,
    tracking_company: o.tracking_company ?? null, tracking_number: o.tracking_number ?? null, source,
    attempts: o.attempts ?? null, problem: o.exception_code != null ? (EXCEPTIONS[o.exception_code] || o.exception_reason || 'Delivery problem') : null,
    courier_status: row?.status === 'lost' ? 'lost' : null,
  };
}

/** The board for a date range of order dates: counts over the whole range, rows optionally limited to one group. */
export async function shipmentBoard({ from, to, group = null, today = cairoDate() }) {
  // Orders that really happened, plus cancelled orders that had been handed to the courier first (they land in returned).
  const orders = await db.rows(`select o.id, o.name, o.local_date, o.created_at, o.customer_name, o.governorate, o.total, o.purpose,
      o.fulfillment_status, o.fulfilled_at, o.delivered_at, o.refunded, o.financial_status, o.cancelled_at, o.shipment_status, o.shipment_status_at,
      o.tracking_company, o.tracking_number, ls.statement_date, ls.status as statement_status, ls.courier_at, ls.attempts, ls.exception_code, ls.exception_reason
    from orders o
    ${LATEST_COURIER_JOIN}
    where not o.test and not o.excluded and o.local_date between $1 and $2
      and (o.cancelled_at is null or o.fulfilled_at is not null or o.fulfillment_status in ('fulfilled', 'partially_fulfilled'))`, [from, to]);
  const all = orders.map((o) => shipmentRow(o, courierRow(o), today));
  const counts = { not_shipped: 0, with_courier: 0, delivered: 0, returned: 0, stuck: 0 };
  for (const r of all) { counts[r.group]++; if (r.stuck) counts.stuck++; }
  const rows = (group ? all.filter((r) => r.group === group) : all).sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || String(a.id).localeCompare(String(b.id)));
  return { counts, rows };
}

/** The default window: the last 60 days up to today (Cairo). */
export const defaultWindow = (today = cairoDate()) => ({ from: addDays(today, -60), to: today });

/** Orders with the courier for more than STUCK_DAYS.with_courier days, in the default window (what Overview shows). */
export async function stuckWithCourier(today = cairoDate()) {
  const { from, to } = defaultWindow(today);
  const { rows } = await shipmentBoard({ from, to, group: 'with_courier', today });
  return rows.filter((r) => r.stuck).length;
}
