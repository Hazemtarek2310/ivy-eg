// Creators (influencers): what each one cost (gifts, courier fees, fees paid) and what their code brought back,
// and the products that were sold or gifted with no cost on the order date. Pure functions: callers load the rows.
import { costAt, isGiftOrder } from './money.js';

/**
 * Totals for one creator. Gift costs follow the P&L rules (see profitAndLoss):
 * - product cost: cost at the order date × (quantity − refunded), valid (not cancelled) gift orders only;
 * - courier fees: fee + return fee of the gift's shipments, cancelled gifts included;
 * - shipping income: shipping the recipient paid on valid gift orders (it reduces the cost, never revenue);
 * - fees_paid: approved, non-deleted expenses linked to the creator, all dates.
 * gift_orders counts the valid gifts, as gifts_orders does in the P&L.
 * sales: revenue of the sales made with the creator's code (codeSales, already filtered to sales).
 * total_cost = product_cost + shipping_fees − shipping_income + fees_paid.
 * roi = sales / total cost (null when there is no positive cost).
 */
export function creatorTotals({ influencer, giftOrders = [], items = [], costs = [], shipments = [], expenses = [], codeSales = null }) {
  const mine = giftOrders.filter((o) => o.influencer_id === influencer.id && isGiftOrder(o));
  const valid = mine.filter((o) => !o.cancelled_at);
  const giftIds = new Set(mine.map((o) => o.id));

  const costsBy = new Map();
  for (const c of costs) { if (!costsBy.has(c.product_id)) costsBy.set(c.product_id, []); costsBy.get(c.product_id).push(c); }
  const itemsBy = new Map();
  for (const it of items) { if (!itemsBy.has(it.order_id)) itemsBy.set(it.order_id, []); itemsBy.get(it.order_id).push(it); }

  let product_cost = 0;
  for (const o of valid) {
    for (const it of itemsBy.get(o.id) || []) {
      const units = it.quantity - (it.refunded_quantity || 0);
      const unit = it.product_id ? costAt(costsBy.get(it.product_id), o.local_date) : null;
      if (units > 0 && unit != null) product_cost += unit * units;
    }
  }
  const shipping_fees = shipments.filter((s) => giftIds.has(s.order_id)).reduce((n, s) => n + (s.fee || 0) + (s.return_fee || 0), 0);
  const shipping_income = valid.reduce((n, o) => n + (o.shipping || 0), 0);
  const fees_paid = expenses.filter((e) => e.influencer_id === influencer.id && e.status === 'approved' && !e.deleted_at).reduce((n, e) => n + e.amount, 0);
  const total_cost = product_cost + shipping_fees - shipping_income + fees_paid;
  const sales = codeSales ? codeSales.revenue : 0;
  return {
    gift_orders: valid.length,
    product_cost,
    shipping_fees,
    shipping_income,
    fees_paid,
    total_cost,
    sales,
    orders: codeSales ? codeSales.orders : 0,
    roi: total_cost > 0 ? sales / total_cost : null,
  };
}

/**
 * Products with order units that have no cost on the order date.
 * lines: [{ product_id, title, local_date, units, gift }] (units already net of refunds; gift = a gift purpose).
 * Returns [{ product_id, title, units_sold, units_gifted }], most units first. Lines without a product are ignored.
 */
export function missingCostProducts(lines, costs) {
  const costsBy = new Map();
  for (const c of costs) { if (!costsBy.has(c.product_id)) costsBy.set(c.product_id, []); costsBy.get(c.product_id).push(c); }
  const byProduct = new Map();
  for (const l of lines) {
    if (!l.product_id || !(l.units > 0)) continue;
    if (costAt(costsBy.get(l.product_id), l.local_date) != null) continue;
    if (!byProduct.has(l.product_id)) byProduct.set(l.product_id, { product_id: l.product_id, title: l.title, units_sold: 0, units_gifted: 0 });
    const p = byProduct.get(l.product_id);
    if (l.gift) p.units_gifted += l.units; else p.units_sold += l.units;
  }
  const total = (p) => p.units_sold + p.units_gifted;
  return [...byProduct.values()].sort((a, b) => total(b) - total(a) || String(a.title).localeCompare(String(b.title)));
}
