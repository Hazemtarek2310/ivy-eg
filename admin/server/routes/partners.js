// IVY partner deals: commission per creator code, and the statement shared with the partner.
import { Router } from 'express';
import { db } from '../db.js';
import { h, need, notFound, range } from '../http.js';
import { cairoDate } from '../money.js';
import { partnerReport, commissionCategory } from '../partners.js';
import { getSetting } from '../settings.js';
import { sqlSale, purposeFromCode } from '../purpose.js';
import * as shopify from '../integrations/shopify.js';

const r = Router();

/** Every creator with a discount code: period totals (placed / delivered & paid) and the all-time balance. */
r.get('/partner-deals', need('marketing:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  // Creators whose code is a gift code (GIFT-…, FF-…) are not partners: those orders are gifts, never sales.
  const list = (await db.rows("select * from influencers where coalesce(discount_code, '') <> '' order by name")).filter((i) => !purposeFromCode(i.discount_code));
  const partners = [];
  for (const inf of list) {
    const rep = await partnerReport(inf, { from, to });
    partners.push({ ...rep.partner, placed: rep.placed, earned: rep.earned, returned: rep.returned, balance: rep.balance });
  }
  const cat = await commissionCategory();
  return { from, to, partners, commission_category_id: cat?.id ?? null };
}));

/** One partner's statement for a period. ?only=earned keeps only delivered & paid orders (what the exported statement shows). */
r.get('/partner-deals/:id', need('marketing:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const inf = await db.one('select * from influencers where id = $1', [req.params.id]);
  if (!inf) throw notFound('Partner not found');
  const rep = await partnerReport(inf, { from, to });
  if (req.query.only === 'earned') rep.rows = rep.rows.filter((x) => x.status === 'earned');
  for (const x of rep.rows) delete x.customer_key;
  const cat = await commissionCategory();
  return { ...rep, commission_category_id: cat?.id ?? null };
}));

// The store's codes change rarely: keep the Shopify list for 5 minutes per server instance.
let codeCache = null; // { at, codes }
async function shopifyCodes(fresh) {
  const c = await shopify.credentials();
  if (!c) return { ok: false, error: 'Shopify is not connected, so only codes used in orders are listed.' };
  const probe = await getSetting('shopify_probe', null);
  if (probe && !shopify.hasScopes(probe.scopes, 'discounts_list')) {
    return { ok: false, error: 'To list every code, the Shopify app needs the read_discounts permission. Add it to the app, then run the connection check in Settings → Integrations. Until then only codes used in orders are listed.' };
  }
  if (!fresh && codeCache && Date.now() - codeCache.at < 5 * 60_000) return { ok: true, codes: codeCache.codes };
  try {
    const codes = await shopify.listDiscountCodes(c);
    codeCache = { at: Date.now(), codes };
    return { ok: true, codes };
  } catch (e) {
    return { ok: false, error: `Could not load the codes from Shopify (${e.message}). Only codes used in orders are listed.` };
  }
}

/**
 * Discount codes: every code in Shopify (used or not) plus any code seen on orders, with this period's use.
 * Sales codes count sale orders (same revenue as the partner pages: products after discounts, minus refunds).
 * Gift codes (GIFT-…, FF-…) count gift orders and never revenue.
 */
r.get('/marketing/codes', need('marketing:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const [sales, gifts, ever, partners, store] = await Promise.all([
    db.rows(`select upper(code) code, count(*)::int orders, count(distinct coalesce(o.customer_id, o.customer_name, o.id))::int customers,
        sum(o.subtotal - o.discounts - o.refunded)::bigint revenue, sum(o.discounts)::bigint discount
      from orders o, unnest(o.discount_codes) code where o.local_date between $1 and $2 and ${sqlSale('o')} group by upper(code)`, [from, to]),
    db.rows(`select upper(code) code, count(*)::int orders from orders o, unnest(o.discount_codes) code
      where o.local_date between $1 and $2 and not o.test and not o.excluded and o.cancelled_at is null and o.purpose <> 'sale' group by upper(code)`, [from, to]), // gifts and friends & family
    db.rows(`select upper(code) code, count(*)::int orders, max(o.local_date) last_used from orders o, unnest(o.discount_codes) code
      where not o.test and not o.excluded and o.cancelled_at is null group by upper(code)`),
    db.rows("select id, name, upper(discount_code) code from influencers where coalesce(discount_code, '') <> ''"),
    shopifyCodes(req.query.fresh === '1'),
  ]);
  const by = new Map();
  const row = (code) => {
    if (!by.has(code)) by.set(code, { code, in_shopify: false, title: null, status: null, value: null, starts_at: null, ends_at: null, usage_limit: null,
      orders: 0, customers: 0, revenue: 0, discount: 0, gift_orders: 0, orders_all_time: 0, last_used: null, partner: null });
    return by.get(code);
  };
  for (const c of store.codes || []) Object.assign(row(c.code), { in_shopify: true, title: c.title, status: c.status, value: c.value, starts_at: c.starts_at, ends_at: c.ends_at, usage_limit: c.usage_limit });
  for (const s of sales) Object.assign(row(s.code), { orders: s.orders, customers: s.customers, revenue: Number(s.revenue), discount: Number(s.discount) });
  for (const g of gifts) row(g.code).gift_orders = g.orders;
  for (const e of ever) Object.assign(row(e.code), { orders_all_time: e.orders, last_used: e.last_used });
  for (const p of partners) { const x = by.get(p.code); if (x) x.partner = { id: p.id, name: p.name }; }
  const list = [...by.values()].map((x) => ({ ...x, group: purposeFromCode(x.code) ? 'gift' : 'sale' }))
    .sort((a, b) => (b.orders + b.gift_orders) - (a.orders + a.gift_orders) || (a.status === 'active' ? -1 : 0) - (b.status === 'active' ? -1 : 0) || a.code.localeCompare(b.code));
  return { from, to, shopify: { ok: store.ok, error: store.error || null }, codes: list };
}));

export default r;
