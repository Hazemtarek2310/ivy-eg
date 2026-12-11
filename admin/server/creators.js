// Creators (influencers): what each one cost (gifts, courier fees, fees paid) and what their code brought back.
// Pure functions: callers load the rows. Product cost goes through the one cost helper (costs.js).
import { isGiftOrder } from './money.js';
import { costContext, lineCost } from './costs.js';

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
export function creatorTotals({ influencer, giftOrders = [], items = [], costs = [], shipments = [], expenses = [], codeSales = null, ctx = null }) {
  const cx = ctx ?? costContext({ costs });
  const mine = giftOrders.filter((o) => o.influencer_id === influencer.id && isGiftOrder(o));
  const valid = mine.filter((o) => !o.cancelled_at);
  const giftIds = new Set(mine.map((o) => o.id));

  const itemsBy = new Map();
  for (const it of items) { if (!itemsBy.has(it.order_id)) itemsBy.set(it.order_id, []); itemsBy.get(it.order_id).push(it); }

  let product_cost = 0;
  for (const o of valid) {
    for (const it of itemsBy.get(o.id) || []) {
      const lc = lineCost(it, o.local_date, cx);
      if (lc.units > 0) product_cost += lc.cost;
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
