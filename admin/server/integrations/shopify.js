// Shopify Admin GraphQL adapter.
// Auth: either an Admin API access token (shpat_...) or a Dev Dashboard app's client id + secret
// (client-credentials grant, token valid ~24h, refreshed automatically).
import { db } from '../db.js';
import { getSecret } from '../settings.js';
import { cairoDate } from '../money.js';
import { classifyOrders } from '../purpose.js';

// Shopify supports each quarterly version for about 12 months. Override with SHOPIFY_API_VERSION when needed.
export const API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-10';
const money = (set) => Math.round(Number(set?.shopMoney?.amount ?? 0) * 100);
const gid = (x) => (x ? String(x) : null);

let cached = null; // { token, exp }

export async function credentials() {
  const c = await getSecret('shopify');
  if (!c?.shop) return null;
  return c;
}

async function accessToken(c, fetchImpl = fetch) {
  if (c.access_token) return c.access_token;
  if (cached && cached.shop === c.shop && cached.exp > Date.now() + 60_000) return cached.token;
  const res = await fetchImpl(`https://${c.shop}/admin/oauth/access_token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.client_id, client_secret: c.client_secret }),
  });
  if (!res.ok) throw new Error(`Shopify auth failed (${res.status}). Check the client id and secret.`);
  const j = await res.json();
  cached = { shop: c.shop, token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

export async function gql(c, query, variables = {}, fetchImpl = fetch) {
  const token = await accessToken(c, fetchImpl);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetchImpl(`https://${c.shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    if (res.status === 401 || res.status === 403) throw new Error(`Shopify refused access (${res.status}). Check the token and that the app has read_orders, read_products, read_inventory and read_customers.`);
    if (!res.ok) throw new Error(`Shopify error ${res.status}`);
    const j = await res.json();
    if (j.errors?.length) {
      if (j.errors.some((e) => e.extensions?.code === 'THROTTLED')) { await new Promise((r) => setTimeout(r, 2000)); continue; }
      // Field-level ACCESS_DENIED (e.g. protected customer data) still returns the rest of the data: keep it.
      const denied = j.errors.every((e) => e.extensions?.code === 'ACCESS_DENIED');
      if (!(denied && j.data)) throw new Error(`Shopify: ${j.errors.map((e) => e.message).join('; ')}`);
      console.warn(`Shopify: some fields were not shared (${j.errors.map((e) => e.path?.join('.')).join(', ')}). Customer details may be missing.`);
    }
    return j.data;
  }
  throw new Error('Shopify is rate limiting. Try again in a minute.');
}

export const ORDERS_QUERY = `query Orders($cursor: String, $q: String) {
  orders(first: 50, after: $cursor, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt test cancelledAt cancelReason
      displayFinancialStatus displayFulfillmentStatus tags discountCodes paymentGatewayNames
      totalDiscountsSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      currentShippingPriceSet { shopMoney { amount } }
      totalTaxSet { shopMoney { amount } }
      totalPriceSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
      customer { id displayName email phone }
      shippingAddress { province provinceCode city }
      lineItems(first: 50) { nodes {
        id title variantTitle sku quantity currentQuantity
        originalUnitPriceSet { shopMoney { amount } }
        totalDiscountSet { shopMoney { amount } }
        product { id } variant { id }
        customAttributes { key value }
      } }
    }
  }
}`;

export const PRODUCTS_QUERY = `query Products($cursor: String) {
  products(first: 50, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id title handle status productType tags
      featuredMedia { preview { image { url } } }
      variants(first: 100) { nodes { id title sku price inventoryQuantity } }
    }
  }
}`;

/** Map one Shopify order node to our rows. Pure, tested against fixtures. */
export function mapOrder(n) {
  const items = (n.lineItems?.nodes || []).map((li) => ({
    id: gid(li.id), order_id: gid(n.id), product_id: gid(li.product?.id), variant_id: gid(li.variant?.id),
    title: li.title, variant_title: li.variantTitle || null, sku: li.sku || null, quantity: li.quantity,
    price: money(li.originalUnitPriceSet), discount: money(li.totalDiscountSet),
    refunded_quantity: Math.max(0, li.quantity - (li.currentQuantity ?? li.quantity)),
    properties: (li.customAttributes || []).length ? Object.fromEntries(li.customAttributes.map((a) => [a.key, a.value])) : null,
  }));
  const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);
  const order = {
    id: gid(n.id), name: n.name, created_at: n.createdAt, local_date: cairoDate(n.createdAt),
    financial_status: n.displayFinancialStatus?.toLowerCase() || null, fulfillment_status: n.displayFulfillmentStatus?.toLowerCase() || null,
    cancelled_at: n.cancelledAt || null, cancel_reason: n.cancelReason || null, test: !!n.test,
    subtotal, discounts: money(n.totalDiscountsSet), shipping: money(n.totalShippingPriceSet), tax: money(n.totalTaxSet),
    shipping_paid: n.currentShippingPriceSet?.shopMoney?.amount != null && n.currentShippingPriceSet.shopMoney.amount !== '' ? money(n.currentShippingPriceSet) : null, // after shipping discounts and refunds; null when Shopify sends no amount
    province_code: n.shippingAddress?.provinceCode || null,
    total: money(n.totalPriceSet), refunded: money(n.totalRefundedSet), discount_codes: n.discountCodes || [],
    customer_id: gid(n.customer?.id), customer_name: n.customer?.displayName || null,
    governorate: n.shippingAddress?.province || null, city: n.shippingAddress?.city || null,
    payment_method: (n.paymentGatewayNames || []).join(', ') || null, tags: n.tags || [],
  };
  const customer = n.customer ? { id: gid(n.customer.id), name: n.customer.displayName, email: n.customer.email, phone: n.customer.phone, governorate: order.governorate, city: order.city } : null;
  return { order, items, customer };
}

export function mapProduct(n) {
  return {
    product: { id: gid(n.id), title: n.title, handle: n.handle, status: n.status?.toLowerCase(), product_type: n.productType || null, tags: n.tags || [], image: n.featuredMedia?.preview?.image?.url || null },
    variants: (n.variants?.nodes || []).map((x) => ({ id: gid(x.id), product_id: gid(n.id), title: x.title, sku: x.sku || null, price: Math.round(Number(x.price) * 100), inventory: x.inventoryQuantity ?? null })),
  };
}

export async function saveOrder({ order, items, customer }, source = 'shopify', t = db) {
  if (customer) await t.query(`insert into customers(id, name, email, phone, governorate, city, source) values ($1,$2,$3,$4,$5,$6,$7)
    on conflict (id) do update set name=excluded.name, email=excluded.email, phone=excluded.phone, governorate=excluded.governorate, city=excluded.city`,
  [customer.id, customer.name, customer.email, customer.phone, customer.governorate, customer.city, source]);
  const o = order;
  await t.query(`insert into orders(id, name, created_at, local_date, financial_status, fulfillment_status, cancelled_at, cancel_reason, test, subtotal, discounts, shipping, tax, total, refunded,
      discount_codes, customer_id, customer_name, governorate, city, payment_method, tags, source, shipping_paid, province_code, updated_at)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25, now())
    on conflict (id) do update set name=excluded.name, financial_status=excluded.financial_status, fulfillment_status=excluded.fulfillment_status,
      cancelled_at=excluded.cancelled_at, cancel_reason=excluded.cancel_reason, test=excluded.test, subtotal=excluded.subtotal, discounts=excluded.discounts,
      shipping=excluded.shipping, tax=excluded.tax, total=excluded.total, refunded=excluded.refunded, discount_codes=excluded.discount_codes,
      customer_id=excluded.customer_id, customer_name=excluded.customer_name, governorate=excluded.governorate, city=excluded.city,
      payment_method=excluded.payment_method, tags=excluded.tags, shipping_paid=excluded.shipping_paid, province_code=excluded.province_code, updated_at=now()`,
  [o.id, o.name, o.created_at, o.local_date, o.financial_status, o.fulfillment_status, o.cancelled_at, o.cancel_reason, o.test, o.subtotal, o.discounts, o.shipping, o.tax, o.total, o.refunded,
    o.discount_codes, o.customer_id, o.customer_name, o.governorate, o.city, o.payment_method, o.tags, source, o.shipping_paid ?? null, o.province_code ?? null]);
  // Keep what the refunds read said about restocking, unless the refund itself changed (then it is unknown until read again).
  const prev = new Map((await t.query('select id, refunded_quantity, restocked_quantity from order_items where order_id = $1', [o.id])).rows.map((r) => [r.id, r]));
  await t.query('delete from order_items where order_id = $1', [o.id]);
  for (const i of items) {
    await t.query(`insert into order_items(id, order_id, product_id, variant_id, title, variant_title, sku, quantity, price, discount, refunded_quantity, properties)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      on conflict (id) do update set order_id=excluded.order_id, product_id=excluded.product_id, variant_id=excluded.variant_id, title=excluded.title, variant_title=excluded.variant_title, sku=excluded.sku, quantity=excluded.quantity, price=excluded.price, discount=excluded.discount, refunded_quantity=excluded.refunded_quantity, properties=excluded.properties`, [i.id, i.order_id, i.product_id, i.variant_id, i.title, i.variant_title, i.sku, i.quantity, i.price, i.discount, i.refunded_quantity, i.properties ? JSON.stringify(i.properties) : null]);
    const before = prev.get(i.id);
    const restocked = !i.refunded_quantity ? 0 : before && before.refunded_quantity === i.refunded_quantity ? before.restocked_quantity : null;
    await t.query('update order_items set restocked_quantity = $2 where id = $1', [i.id, restocked]);
  }
}

export async function saveProduct({ product: p, variants }, source = 'shopify', t = db) {
  await t.query(`insert into products(id, title, handle, status, product_type, tags, image, source, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now())
    on conflict (id) do update set title=excluded.title, handle=excluded.handle, status=excluded.status, product_type=excluded.product_type, tags=excluded.tags, image=excluded.image, updated_at=now()`,
  [p.id, p.title, p.handle, p.status, p.product_type, p.tags, p.image, source]);
  for (const x of variants) {
    await t.query(`insert into variants(id, product_id, title, sku, price, inventory, source) values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (id) do update set title=excluded.title, sku=excluded.sku, price=excluded.price, inventory=excluded.inventory`, [x.id, x.product_id, x.title, x.sku, x.price, x.inventory, source]);
  }
}

/** Pull products and orders (all, or updated since the last successful sync). */
export async function syncShopify({ full = false, fetchImpl = fetch, creds } = {}) {
  const c = creds || await credentials();
  if (!c) throw new Error('Shopify is not connected. Add it in Settings → Integrations.');
  const run = await db.one("insert into sync_runs(integration) values ('shopify') returning id");
  const stats = { products: 0, orders: 0 };
  try {
    let cursor = null;
    do {
      const d = await gql(c, PRODUCTS_QUERY, { cursor }, fetchImpl);
      for (const n of d.products.nodes) { await saveProduct(mapProduct(n)); stats.products++; }
      cursor = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
    } while (cursor);
    const last = full ? null : await db.one("select max(started_at) as at from sync_runs where integration = 'shopify' and ok");
    const q = last?.at ? `updated_at:>='${new Date(new Date(last.at).getTime() - 3600_000).toISOString()}'` : null;
    cursor = null;
    const savedIds = [];
    do {
      const d = await gql(c, ORDERS_QUERY, { cursor, q }, fetchImpl);
      for (const n of d.orders.nodes) { const mapped = mapOrder(n); await saveOrder(mapped); savedIds.push(mapped.order.id); stats.orders++; }
      cursor = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
    } while (cursor);
    await classifyOrders(savedIds);
    // Optional extras. Each needs its own scope; a missing scope or field never fails the main sync.
    stats.extras = await syncExtras({ c, q, fetchImpl });
    // Option 3: keep Shopify's stock right for pieces sold in packs (only when the owners switched it to automatic).
    try {
      const { packStockSettings, applyPackStock } = await import('../packstock.js');
      const ps = await packStockSettings();
      const unread = ['items', 'refunds'].filter((k) => stats.extras?.[k]?.skipped);
      if (ps.mode === 'auto' && ps.manual_ok && unread.length) stats.pack_stock = { skipped: `Not run: Shopify's ${unread.join(' and ')} data could not be read in this sync` };
      else if (ps.mode === 'auto' && ps.manual_ok) { const r = await applyPackStock({ fetchImpl, creds: c }); stats.pack_stock = { sent: r.sent, failed: r.failed, to_check: r.to_check }; }
    } catch (e) { stats.pack_stock = { skipped: e.message }; }
    // Courier parcels that arrived before their order: match them now. Never fails the sync.
    try { const { matchParcels } = await import('./bosta.js'); const n = await matchParcels(); if (n) stats.parcels_matched = n; } catch (e) { stats.parcels_matched = { skipped: e.message }; }
    // Automatic order money (Cash & accounts), when the owners switched it on. Never fails the sync.
    try {
      const { syncOrderMoney } = await import('../ordermoney.js');
      const m = await syncOrderMoney();
      if (!m.off) stats.order_money = { added: m.added, changed: m.changed, removed: m.removed, skipped_closed: m.skipped_closed };
    } catch (e) { stats.order_money = { skipped: e.message }; }
    await db.query('update sync_runs set finished_at = now(), ok = true, stats = $1 where id = $2', [JSON.stringify(stats), run.id]);
    return stats;
  } catch (e) {
    await db.query('update sync_runs set finished_at = now(), ok = false, error = $1, stats = $2 where id = $3', [e.message, JSON.stringify(stats), run.id]);
    throw e;
  }
}

export async function testConnection(c, fetchImpl = fetch) {
  const d = await gql(c, '{ shop { name currencyCode myshopifyDomain } }', {}, fetchImpl);
  return d.shop;
}


// ---------------------------------------------------------------------------------------------
// Deeper data. Field names checked against the Admin GraphQL reference (2026-10). Kept out of
// ORDERS_QUERY on purpose: if one of these fields is not available to the app, only it is skipped.
// ---------------------------------------------------------------------------------------------
const VISIT = (utm) => `source sourceType referrerUrl landingPage occurredAt${utm ? ' utmParameters { source medium campaign content term }' : ''}`;
/** Ordered from richest to simplest; the first that Shopify accepts is used. */
export const DETAIL_LEVELS = [
  { name: 'full', journey: true, utm: true, risk: true },
  { name: 'no-utm', journey: true, utm: false, risk: true },
  { name: 'no-journey', journey: false, utm: false, risk: true },
  { name: 'basic', journey: false, utm: false, risk: false },
];
export const detailsQuery = (lv) => `query OrderDetails($cursor: String, $q: String) {
  orders(first: 50, after: $cursor, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id note
      customAttributes { key value }
      ${lv.journey ? `customerJourneySummary { ready daysToConversion customerOrderIndex firstVisit { ${VISIT(lv.utm)} } lastVisit { ${VISIT(lv.utm)} } }` : ''}
      fulfillments(first: 5) { createdAt updatedAt deliveredAt displayStatus trackingInfo(first: 1) { company number } }
      ${lv.risk ? 'risk { recommendation }' : ''}
    }
  }
}`;

const visit = (v) => (v ? { source: v.source || null, type: v.sourceType || null, referrer: v.referrerUrl || null, landing: v.landingPage || null, at: v.occurredAt || null, utm: v.utmParameters || null } : null);
/** Pure: one detail node -> the extra order columns. */
export function mapDetails(n) {
  const f = (n.fulfillments || []);
  const created = f.map((x) => x.createdAt).filter(Boolean).sort();
  const delivered = f.map((x) => x.deliveredAt).filter(Boolean).sort();
  const tr = f.flatMap((x) => x.trackingInfo || [])[0] || null;
  // The newest fulfilment by createdAt gives the shipment status (displayStatus, lowercased) and when it changed.
  const latest = f.filter((x) => x.createdAt).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))[0] || null;
  const j = n.customerJourneySummary;
  return {
    id: gid(n.id), note: n.note || null,
    attributes: (n.customAttributes || []).length ? Object.fromEntries(n.customAttributes.map((a) => [a.key, a.value])) : null,
    journey: j ? { ready: !!j.ready, days: j.daysToConversion ?? null, index: j.customerOrderIndex ?? null, first: visit(j.firstVisit), last: visit(j.lastVisit) } : null,
    fulfilled_at: created[0] || null, delivered_at: delivered.at(-1) || null,
    tracking_company: tr?.company || null, tracking_number: tr?.number || null,
    shipment_status: latest?.displayStatus ? String(latest.displayStatus).toLowerCase() : null, shipment_status_at: latest?.updatedAt || null,
    risk: n.risk?.recommendation ? String(n.risk.recommendation).toLowerCase() : null,
  };
}
export async function saveDetails(d, t = db) {
  await t.query(`update orders set note=$2, attributes=$3, journey=coalesce($4, journey), fulfilled_at=$5, delivered_at=$6, tracking_company=$7, tracking_number=$8, risk=coalesce($9, risk), shipment_status=$10, shipment_status_at=$11, details_synced_at=now() where id=$1`,
    [d.id, d.note, d.attributes ? JSON.stringify(d.attributes) : null, d.journey ? JSON.stringify(d.journey) : null, d.fulfilled_at, d.delivered_at, d.tracking_company, d.tracking_number, d.risk, d.shipment_status ?? null, d.shipment_status_at ?? null]);
}

export const VARIANT_COSTS_QUERY = `query VariantCosts($cursor: String) {
  productVariants(first: 100, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { id inventoryItem { id unitCost { amount } } }
  }
}`;

export const ABANDONED_QUERY = `query Abandoned($cursor: String, $q: String) {
  abandonedCheckouts(first: 50, after: $cursor, query: $q) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt completedAt abandonedCheckoutUrl discountCodes
      totalPriceSet { shopMoney { amount } }
      subtotalPriceSet { shopMoney { amount } }
      customer { displayName email phone }
      shippingAddress { firstName lastName phone province city }
      lineItems(first: 20) { nodes { title variantTitle quantity originalUnitPriceSet { shopMoney { amount } } customAttributes { key value } } }
    }
  }
}`;
/** Pure: one abandoned checkout node -> row. */
export function mapAbandoned(n) {
  const a = n.shippingAddress || {};
  return {
    id: gid(n.id), name: n.name, created_at: n.createdAt, updated_at: n.updatedAt || null, completed_at: n.completedAt || null, url: n.abandonedCheckoutUrl || null,
    subtotal: money(n.subtotalPriceSet), total: money(n.totalPriceSet),
    customer_name: n.customer?.displayName || [a.firstName, a.lastName].filter(Boolean).join(' ') || null,
    email: n.customer?.email || null, phone: a.phone || n.customer?.phone || null, governorate: a.province || null, city: a.city || null,
    items: (n.lineItems?.nodes || []).map((li) => ({ title: li.title, variant_title: li.variantTitle || null, quantity: li.quantity, price: money(li.originalUnitPriceSet),
      properties: (li.customAttributes || []).length ? Object.fromEntries(li.customAttributes.map((x) => [x.key, x.value])) : null })),
    discount_codes: n.discountCodes || [],
  };
}
export async function saveAbandoned(r, source = 'shopify', t = db) {
  await t.query(`insert into abandoned_checkouts(id, name, created_at, updated_at, completed_at, url, subtotal, total, customer_name, email, phone, governorate, city, items, discount_codes, source)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
    on conflict (id) do update set updated_at=excluded.updated_at, completed_at=excluded.completed_at, url=excluded.url, subtotal=excluded.subtotal, total=excluded.total,
      customer_name=excluded.customer_name, email=excluded.email, phone=excluded.phone, governorate=excluded.governorate, city=excluded.city, items=excluded.items, discount_codes=excluded.discount_codes`,
  [r.id, r.name, r.created_at, r.updated_at, r.completed_at, r.url, r.subtotal, r.total, r.customer_name, r.email, r.phone, r.governorate, r.city, JSON.stringify(r.items), r.discount_codes, source]);
}

async function pages(c, query, vars, key, fetchImpl, each) {
  let cursor = null, n = 0;
  do {
    const d = await gql(c, query, { ...vars, cursor }, fetchImpl);
    for (const node of d[key].nodes) { await each(node); n++; }
    cursor = d[key].pageInfo.hasNextPage ? d[key].pageInfo.endCursor : null;
  } while (cursor);
  return n;
}

/** Order details, Shopify product costs and abandoned checkouts. Each part reports ok/skipped with the reason. */
export async function syncExtras({ c, q = null, fetchImpl = fetch } = {}) {
  const out = {};
  // order details: try the richest query Shopify accepts
  for (const lv of DETAIL_LEVELS) {
    try {
      out.details = { level: lv.name, orders: await pages(c, detailsQuery(lv), { q }, 'orders', fetchImpl, (n) => saveDetails(mapDetails(n))) };
      break;
    } catch (e) { out.details = { skipped: e.message }; }
  }
  try {
    out.costs = { variants: await pages(c, VARIANT_COSTS_QUERY, {}, 'productVariants', fetchImpl, async (n) => {
      const cost = n.inventoryItem?.unitCost?.amount;
      await db.query('update variants set inventory_item_id = $2, shopify_cost = $3 where id = $1', [gid(n.id), gid(n.inventoryItem?.id), cost == null ? null : Math.round(Number(cost) * 100)]);
    }) };
  } catch (e) { out.costs = { skipped: e.message }; }
  try {
    out.items = { variants: await pages(c, VARIANT_ITEMS_QUERY, {}, 'productVariants', fetchImpl, async (n) => {
      await db.query('update variants set inventory_item_id = $2, tracked = $3 where id = $1', [gid(n.id), gid(n.inventoryItem?.id), n.inventoryItem ? !!n.inventoryItem.tracked : null]);
    }) };
  } catch (e) { out.items = { skipped: e.message }; }
  try {
    out.refunds = { orders: await pages(c, REFUNDS_QUERY, { q }, 'orders', fetchImpl, (n) => saveRestocked(mapRestocked(n))) };
  } catch (e) { out.refunds = { skipped: e.message }; }
  try {
    const since = new Date(Date.now() - 30 * 86400_000).toISOString();
    out.abandoned = { checkouts: await pages(c, ABANDONED_QUERY, { q: `created_at:>='${since}'` }, 'abandonedCheckouts', fetchImpl, (n) => saveAbandoned(mapAbandoned(n))) };
  } catch (e) { out.abandoned = { skipped: e.message }; }
  return out;
}

// ---- Connection check: what the store and the app token can actually do ----
export const PROBE_QUERY = `{
  shop { name currencyCode ianaTimezone myshopifyDomain plan { publicDisplayName partnerDevelopment shopifyPlus } }
  currentAppInstallation { accessScopes { handle } }
}`;
export const LOCATIONS_QUERY = '{ locations(first: 20) { nodes { id name isActive fulfillsOnlineOrders } } }';
export async function probe(c, fetchImpl = fetch) {
  const d = await gql(c, PROBE_QUERY, {}, fetchImpl);
  const scopes = d.currentAppInstallation.accessScopes.map((x) => x.handle).sort();
  let locations = null;
  try { locations = (await gql(c, LOCATIONS_QUERY, {}, fetchImpl)).locations.nodes; } catch { locations = null; }
  return { shop: d.shop, scopes, locations, checked_at: new Date().toISOString() };
}

/** What each optional feature needs. `has` = scope handles granted. */
export const FEATURE_SCOPES = {
  orders: ['read_orders'], all_orders: ['read_all_orders'], products: ['read_products'], inventory: ['read_inventory'], customers: ['read_customers'],
  abandoned: ['read_orders'], costs: ['read_inventory'],
  mark_paid: ['write_orders'], discount_codes: ['write_discounts'], discounts_list: ['read_discounts'],
  pack_stock: ['read_products', 'write_inventory'],
};
export const hasScopes = (granted, feature) => (FEATURE_SCOPES[feature] || []).every((s) => granted.includes(s) || granted.includes(s.replace('read_', 'write_')));

// ---- Changes written back to Shopify (each call is one mutation) ----
export async function markOrderPaid(c, orderId, fetchImpl = fetch) {
  const d = await gql(c, `mutation Paid($input: OrderMarkAsPaidInput!) { orderMarkAsPaid(input: $input) { order { id displayFinancialStatus } userErrors { field message } } }`, { input: { id: orderId } }, fetchImpl);
  const r = d.orderMarkAsPaid;
  if (r.userErrors?.length) throw new Error(r.userErrors.map((e) => e.message).join('; '));
  return r.order;
}
export function discountInput({ code, title, percent, startsAt }) {
  return { title, code, startsAt, context: { all: 'ALL' }, customerGets: { value: { percentage: percent / 100 }, items: { all: true } }, appliesOncePerCustomer: false };
}
// Every discount code in the store (needs read_discounts). One discount can carry several codes.
// codeDiscountNodes is marked deprecated in favour of discountNodes but still served; switch when it is removed.
export const DISCOUNTS_QUERY = `query Codes($cursor: String) {
  codeDiscountNodes(first: 100, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { id codeDiscount {
      __typename
      ... on DiscountCodeBasic { title status startsAt endsAt asyncUsageCount usageLimit codes(first: 20) { nodes { code asyncUsageCount } }
        customerGets { value { __typename ... on DiscountPercentage { percentage } ... on DiscountAmount { amount { amount } } } } }
      ... on DiscountCodeFreeShipping { title status startsAt endsAt asyncUsageCount usageLimit codes(first: 20) { nodes { code asyncUsageCount } } }
      ... on DiscountCodeBxgy { title status codes(first: 20) { nodes { code asyncUsageCount } } }
      ... on DiscountCodeApp { title status codes(first: 20) { nodes { code asyncUsageCount } } }
    } }
  }
}`;

/** Pure: one codeDiscountNodes node -> one row per code. value: { type: 'percent' | 'amount' | 'free_shipping' | 'buy_x_get_y' | 'app' | 'other', percent?, amount? }. */
export function mapDiscountNode(n) {
  const d = n.codeDiscount || {};
  const v = d.customerGets?.value;
  let value;
  if (d.__typename === 'DiscountCodeFreeShipping') value = { type: 'free_shipping' };
  else if (d.__typename === 'DiscountCodeBxgy') value = { type: 'buy_x_get_y' };
  else if (d.__typename === 'DiscountCodeApp') value = { type: 'app' };
  else if (v?.__typename === 'DiscountPercentage') value = { type: 'percent', percent: Math.round(Number(v.percentage) * 10000) / 100 };
  else if (v?.__typename === 'DiscountAmount') value = { type: 'amount', amount: Math.round(Number(v.amount?.amount || 0) * 100) };
  else value = { type: 'other' };
  return (d.codes?.nodes || []).map((c) => ({
    code: String(c.code).toUpperCase(), title: d.title || null, status: String(d.status || '').toLowerCase() || null,
    starts_at: d.startsAt || null, ends_at: d.endsAt || null, usage_limit: d.usageLimit ?? null,
    shopify_uses: c.asyncUsageCount ?? null, value, discount_id: n.id,
  }));
}

export async function listDiscountCodes(c, fetchImpl = fetch) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const d = await gql(c, DISCOUNTS_QUERY, { cursor }, fetchImpl);
    const conn = d.codeDiscountNodes;
    for (const n of conn.nodes) out.push(...mapDiscountNode(n));
    if (!conn.pageInfo.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  return out;
}

export async function createDiscountCode(c, input, fetchImpl = fetch) {
  const d = await gql(c, `mutation Code($basicCodeDiscount: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) { codeDiscountNode { id } userErrors { field message } } }`, { basicCodeDiscount: input }, fetchImpl);
  const r = d.discountCodeBasicCreate;
  if (r.userErrors?.length) throw new Error(r.userErrors.map((e) => e.message).join('; '));
  return r.codeDiscountNode;
}


// ---- Pack stock (option 3) ----
export const VARIANT_ITEMS_QUERY = `query VariantItems($cursor: String) {
  productVariants(first: 100, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { id inventoryItem { id tracked } }
  }
}`;
export const REFUNDS_QUERY = `query Refunds($cursor: String, $q: String) {
  orders(first: 50, after: $cursor, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { id lineItems(first: 50) { nodes { id } } refunds(first: 20) { refundLineItems(first: 50) { nodes { quantity restocked restockType lineItem { id } } } } }
  }
}`;
/** Pure: restocked units per line item (0 for lines with no restocked refund). */
export function mapRestocked(n) {
  const out = new Map((n.lineItems?.nodes || []).map((li) => [gid(li.id), 0]));
  for (const r of n.refunds || []) {
    for (const rl of r.refundLineItems?.nodes || []) {
      const back = rl.restocked || ['RETURN', 'CANCEL', 'LEGACY_RESTOCK'].includes(rl.restockType);
      if (back && rl.lineItem?.id) out.set(gid(rl.lineItem.id), (out.get(gid(rl.lineItem.id)) || 0) + rl.quantity);
    }
  }
  return out;
}
export async function saveRestocked(map) {
  for (const [id, q] of map) await db.query('update order_items set restocked_quantity = $2 where id = $1', [id, q]);
}

export const ADJUST_MUTATION = `mutation AdjustPackStock($input: InventoryAdjustQuantitiesInput!, $key: String!) {
  inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
    inventoryAdjustmentGroup { id createdAt reason changes { name delta } }
    userErrors { field message }
  }
}`;
/** One idempotent stock change. Throws with `definitive = true` when Shopify answered and refused. */
export async function adjustInventory(c, input, key, fetchImpl = fetch) {
  let d;
  try { d = await gql(c, ADJUST_MUTATION, { input, key }, fetchImpl); } catch (e) {
    if (/^Shopify refused|^Shopify: /.test(e.message)) e.definitive = true;
    throw e;
  }
  const r = d.inventoryAdjustQuantities;
  if (r.userErrors?.length) { const e = new Error(r.userErrors.map((x) => x.message).join('; ')); e.definitive = true; throw e; }
  return r.inventoryAdjustmentGroup;
}

const FULFILLMENT_ORDERS_Q = `query ($id: ID!) {
  order(id: $id) {
    id
    fulfillmentOrders(first: 20) {
      nodes {
        id
        status
        lineItems(first: 50) { nodes { id remainingQuantity } }
      }
    }
  }
}`;
const FULFILL_M = `mutation ($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment { id status }
    userErrors { field message }
  }
}`;

/** Mark remaining items fulfilled on Shopify. Used when a customer confirms on WhatsApp. */
export async function fulfillOrder(orderId, { trackingCompany, trackingNumber, notifyCustomer = false } = {}, fetchImpl = fetch) {
  const c = await credentials();
  if (!c) throw new Error('Shopify is not connected');
  const data = await gql(c, FULFILLMENT_ORDERS_Q, { id: orderId }, fetchImpl);
  const open = (data.order?.fulfillmentOrders?.nodes || []).filter((fo) => {
    const st = String(fo.status || '').toUpperCase();
    return ['OPEN', 'IN_PROGRESS', 'SCHEDULED'].includes(st);
  });
  const lineItemsByFulfillmentOrder = open.map((fo) => ({
    fulfillmentOrderId: fo.id,
    fulfillmentOrderLineItems: (fo.lineItems?.nodes || [])
      .filter((li) => (li.remainingQuantity || 0) > 0)
      .map((li) => ({ id: li.id, quantity: li.remainingQuantity })),
  })).filter((x) => x.fulfillmentOrderLineItems.length);
  if (!lineItemsByFulfillmentOrder.length) {
    throw new Error('Nothing left to fulfill (already fulfilled, or the Shopify app needs write_fulfillments and read_merchant_managed_fulfillment_orders).');
  }
  const trackingInfo = (trackingNumber || trackingCompany)
    ? { company: trackingCompany || 'Courier', ...(trackingNumber ? { number: String(trackingNumber) } : {}) }
    : undefined;
  const out = await gql(c, FULFILL_M, { fulfillment: { lineItemsByFulfillmentOrder, notifyCustomer, trackingInfo } }, fetchImpl);
  const err = out.fulfillmentCreate?.userErrors;
  if (err?.length) throw new Error(err.map((e) => e.message).join('; '));
  await db.query(
    `update orders set fulfillment_status = 'fulfilled', fulfilled_at = coalesce(fulfilled_at, now()),
       tracking_company = coalesce($2, tracking_company), tracking_number = coalesce($3, tracking_number), updated_at = now()
     where id = $1`,
    [orderId, trackingCompany || null, trackingNumber || null],
  );
  return out.fulfillmentCreate.fulfillment;
}

const CANCEL_M = `mutation ($orderId: ID!) {
  orderCancel(orderId: $orderId, reason: CUSTOMER, refund: true, restock: true, notifyCustomer: false) {
    job { id }
    orderCancelUserErrors { field message }
  }
}`;

/** Cancel a Shopify order when the customer refuses confirmation on WhatsApp. */
export async function cancelOrder(orderId, fetchImpl = fetch) {
  const c = await credentials();
  if (!c) throw new Error('Shopify is not connected');
  const out = await gql(c, CANCEL_M, { orderId }, fetchImpl);
  const r = out.orderCancel || {};
  const err = r.orderCancelUserErrors || [];
  if (err.length) throw new Error(err.map((e) => e.message).join('; '));
  await db.query(
    `update orders set cancelled_at = coalesce(cancelled_at, now()), cancel_reason = coalesce(cancel_reason, 'customer'), updated_at = now() where id = $1`,
    [orderId],
  );
  return r.job || { ok: true };
}
