// What an order was for: a sale, a gift (creator, UGC, giveaway, other) or friends & family.
// Gifts leave the sales numbers; the SQL helpers below are the filters the sales, revenue and gift queries use.
// A manual purpose is never overwritten. Automatic passes never touch an order dated in a closed month.
import { db } from './db.js';
import { lockedMonths } from './locks.js';

export const PURPOSES = ['sale', 'influencer', 'ugc', 'giveaway', 'friends_family', 'other_gift'];
export const GIFT_PURPOSES = ['influencer', 'ugc', 'giveaway', 'other_gift'];
/** The labels the screens and exports show. */
export const PURPOSE_LABELS = { sale: 'Sale', influencer: 'Influencer', ugc: 'UGC', giveaway: 'Giveaway', friends_family: 'Friends & family', other_gift: 'Other gift' };
export const TAG_PURPOSE = { 'gift-influencer': 'influencer', 'gift-ugc': 'ugc', 'gift-giveaway': 'giveaway', 'friends-family': 'friends_family', 'gift-other': 'other_gift' };

/**
 * Discount codes that set the purpose, matched on the start of the code (case-insensitive), first match wins.
 * GIFT-UGC…, GIFT-INF…, GIFT-GIVE…, FF-… / FRIENDS…, and any other GIFT-… code is an other gift.
 * A code with SHIP in it (a free-shipping code) never makes an order a gift on its own.
 */
export const CODE_PURPOSE = [
  ['GIFT-UGC', 'ugc'],
  ['GIFT-INF', 'influencer'],
  ['GIFT-GIVE', 'giveaway'],
  ['FF-', 'friends_family'],
  ['FRIENDS', 'friends_family'],
  ['GIFT-', 'other_gift'],
];
export function purposeFromCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c || c.includes('SHIP')) return null;
  for (const [prefix, purpose] of CODE_PURPOSE) if (c.startsWith(prefix)) return purpose;
  return null;
}

/**
 * A Shopify tag decides first, then a discount code (GIFT-UGC…, FF-…). Otherwise an order whose items are all fully
 * discounted (nothing left to pay) is suggested as an other gift. Anything else is a sale.
 */
export function classifyOrder({ tags = [], discount_codes = [], subtotal = 0, discounts = 0 }) {
  for (const t of tags || []) {
    const key = String(t).toLowerCase();
    if (Object.hasOwn(TAG_PURPOSE, key)) return { purpose: TAG_PURPOSE[key], source: 'tag' };
  }
  for (const code of discount_codes || []) {
    const purpose = purposeFromCode(code);
    if (purpose) return { purpose, source: 'code' };
  }
  if (subtotal > 0 && subtotal - discounts <= 0) return { purpose: 'other_gift', source: 'auto' };
  return { purpose: 'sale', source: 'default' };
}

/**
 * Sets purposes from tags and the automatic rule. Rules:
 * - a tag or a gift discount code always applies (also over an earlier automatic suggestion);
 * - the automatic suggestion applies only to an order never classified before (classified_at is null), so a
 *   later price change or refund never changes it by itself;
 * - manual purposes and orders in closed months are skipped.
 * classified_at is set the first time an order is looked at. Re-running changes nothing.
 * orderIds: only these orders; omitted: all orders. Returns { changed } (rows whose purpose or source changed).
 */
export async function classifyOrders(orderIds) {
  const params = [[...(await lockedMonths())]];
  const where = ["purpose_source <> 'manual'", "to_char(local_date, 'YYYY-MM') <> all($1::text[])"];
  if (orderIds) { params.push(orderIds); where.push(`id = any($${params.length}::text[])`); }
  const rows = await db.rows(`select id, tags, discount_codes, subtotal, discounts, purpose, purpose_source, classified_at from orders where ${where.join(' and ')}`, params);
  let changed = 0;
  for (const o of rows) {
    const c = classifyOrder(o);
    const applies = c.source === 'tag' || c.source === 'code' || (c.source === 'auto' && o.classified_at == null);
    const next = applies ? c : { purpose: o.purpose, source: o.purpose_source };
    const same = next.purpose === o.purpose && next.source === o.purpose_source;
    if (same && o.classified_at != null) continue;
    // The guard matters: an owner may set a manual purpose after the rows were read, and a stale write must not undo it.
    const hit = await db.rows("update orders set purpose = $2, purpose_source = $3, classified_at = coalesce(classified_at, now()) where id = $1 and purpose_source <> 'manual' returning id", [o.id, next.purpose, next.source]);
    if (hit.length && !same) changed++;
  }
  return { changed };
}

// SQL filters. `a` is the orders table alias. Keep every query on these, so the rules live in one place.
// sqlValid: an order that really happened (not a test, not excluded, not cancelled).
// sqlSale: a normal sale. sqlRevenue: money in (sales and friends & family).
// sqlGift: a gift purpose. Cancellation is ignored on purpose: courier fees of a cancelled gift still count.
const gifts = GIFT_PURPOSES.map((p) => `'${p}'`).join(', ');
export const sqlValid = (a = 'o') => `not ${a}.test and not ${a}.excluded and ${a}.cancelled_at is null`;
export const sqlSale = (a = 'o') => `${sqlValid(a)} and ${a}.purpose = 'sale'`;
export const sqlRevenue = (a = 'o') => `${sqlValid(a)} and ${a}.purpose in ('sale', 'friends_family')`;
export const sqlGift = (a = 'o') => `not ${a}.test and not ${a}.excluded and ${a}.purpose in (${gifts})`;
