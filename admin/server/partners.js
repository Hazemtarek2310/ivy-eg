// IVY partners (creators with a commission deal): the orders made with their discount code, where each order stands,
// and the commission they earned. Commission is only earned on orders that were delivered AND paid.
// See docs/MONEY_RULES.md section 9. Money is integer piastres, rates are basis points (1000 = 10%).
import { db } from './db.js';
import { shipmentGroup } from './shipments.js';

/** Where a partner order stands. Only 'earned' counts toward commission. */
export const PARTNER_STATUS = {
  placed: 'Placed',
  with_courier: 'With the courier',
  delivered_unpaid: 'Delivered, not paid yet',
  earned: 'Delivered & paid',
  returned: 'Returned',
  cancelled: 'Cancelled',
};
const PAID = ['paid', 'partially_refunded'];

/**
 * Pure: one order (with its latest courier statement row, if any) -> its partner status.
 * Cancelled before the courier had it = cancelled. Returned (by the shipments board rules) = returned.
 * Delivered and Shopify says paid = earned. Delivered but not paid = delivered_unpaid.
 */
export function partnerStatus(o, row = null) {
  const { group } = shipmentGroup(o, row);
  if (group === 'returned') return 'returned';
  if (o.cancelled_at) return 'cancelled';
  if (o.financial_status === 'refunded') return 'returned';
  if (group === 'delivered') return PAID.includes(o.financial_status) ? 'earned' : 'delivered_unpaid';
  return group === 'with_courier' ? 'with_courier' : 'placed';
}

/** Sales of one order for commission: products after discounts, minus refunds, without delivery. Never below 0. */
export const orderSales = (o) => Math.max(0, (o.subtotal || 0) - (o.discounts || 0) - (o.refunded || 0));

/** Commission on an amount, rounded half up to the piastre, with exact integer maths. */
export const commissionOf = (sales, bp) => Math.floor((sales * bp + 5000) / 10000);

/** "Sara Mohamed" -> "Sara M." (what a partner sees: no full names, phones or addresses). */
export function shortName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Customer';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${[...parts[parts.length - 1]][0]}.`;
}

const customerKey = (o) => (o.customer_id ? `c:${o.customer_id}` : o.customer_name ? `n:${String(o.customer_name).trim().toLowerCase()}` : `o:${o.id}`);

/**
 * Pure: a partner's orders (any dates) -> rows with status, sales and commission, and the totals.
 * rows: orders with { id, name, local_date, customer_id, customer_name, subtotal, discounts, refunded, financial_status, ...shipment fields, statement_date, statement_status }.
 * Commission is worked out per order and then added up, so the statement adds up line by line.
 */
export function partnerSummary(orders, bp) {
  const rows = orders.map((o) => {
    const status = partnerStatus(o, o.statement_date ? { statement_date: o.statement_date, status: o.statement_status } : null);
    const sales = orderSales(o);
    const live = !['returned', 'cancelled'].includes(status);
    return {
      id: o.id, name: o.name, local_date: o.local_date, customer: shortName(o.customer_name), customer_key: customerKey(o),
      status, status_label: PARTNER_STATUS[status], sales, commission: status === 'earned' ? commissionOf(sales, bp) : 0,
      possible_commission: live ? commissionOf(sales, bp) : 0,
    };
  });
  const sum = (list, k) => list.reduce((s, x) => s + x[k], 0);
  const block = (list) => ({ orders: list.length, customers: new Set(list.map((x) => x.customer_key)).size, sales: sum(list, 'sales') });
  const live = rows.filter((x) => !['returned', 'cancelled'].includes(x.status));
  const earned = rows.filter((x) => x.status === 'earned');
  return {
    rows,
    placed: { ...block(live), possible_commission: sum(live, 'possible_commission') },
    earned: { ...block(earned), commission: sum(earned, 'commission') },
    returned: block(rows.filter((x) => ['returned', 'cancelled'].includes(x.status))),
  };
}

// ---- Loading from the database ----

/** The category that commission payouts are recorded under. */
export const commissionCategory = () => db.one("select id, name from categories where key = 'partner_commission'");

/** Every sale order that used `code` (any letter case). Cancelled ones too, so they show as cancelled. Test and excluded orders never. */
export async function codeOrders(code, { from = null, to = null } = {}) {
  if (!code) return [];
  return db.rows(`select o.id, o.name, o.local_date, o.created_at, o.customer_id, o.customer_name, o.subtotal, o.discounts, o.refunded, o.total,
      o.financial_status, o.fulfillment_status, o.fulfilled_at, o.delivered_at, o.cancelled_at, o.shipment_status, o.shipment_status_at,
      ls.statement_date, ls.status as statement_status
    from orders o
    left join lateral (select st.statement_date, s.status from courier_shipments s join courier_statements st on st.id = s.statement_id
      where s.order_id = o.id order by st.statement_date desc, s.id desc limit 1) ls on true
    where not o.test and not o.excluded and o.purpose = 'sale'
      and exists (select 1 from unnest(o.discount_codes) c where upper(c) = upper($1))
      and ($2::date is null or o.local_date >= $2::date) and ($3::date is null or o.local_date <= $3::date)
    order by o.local_date, o.created_at`, [code, from, to]);
}

/** Commission payouts recorded for a partner (expenses in the Partner commission category linked to them), all dates. */
export async function payouts(influencerId) {
  const cat = await commissionCategory();
  if (!cat) return { paid: 0, waiting: 0, list: [] };
  const list = await db.rows(`select t.id, t.date, t.amount, t.status, t.group_id, t.description from transactions t
    where t.kind = 'expense' and t.deleted_at is null and t.influencer_id = $1 and t.category_id = $2 and t.status <> 'rejected'
    order by t.date, t.id`, [influencerId, cat.id]);
  return {
    paid: list.filter((x) => x.status === 'approved').reduce((s, x) => s + Number(x.amount), 0),
    waiting: list.filter((x) => x.status === 'pending').reduce((s, x) => s + Number(x.amount), 0),
    list,
  };
}

/**
 * One partner for a period: the period's orders and totals, plus the all-time balance
 * (earned on every delivered & paid order ever, minus approved payouts). owed < 0 means the partner was paid ahead (a credit).
 */
export async function partnerReport(inf, { from, to }) {
  const bp = inf.commission_bp || 0;
  const [period, all, pay] = await Promise.all([codeOrders(inf.discount_code, { from, to }), codeOrders(inf.discount_code), payouts(inf.id)]);
  const p = partnerSummary(period, bp);
  const a = partnerSummary(all, bp);
  return {
    partner: { id: inf.id, name: inf.name, handle: inf.handle, code: inf.discount_code, commission_bp: bp, discount_bp: inf.discount_bp },
    from, to, rows: p.rows, placed: p.placed, earned: p.earned, returned: p.returned,
    balance: { earned_all_time: a.earned.commission, paid: pay.paid, waiting_approval: pay.waiting, owed: a.earned.commission - pay.paid },
    payouts: pay.list,
  };
}
