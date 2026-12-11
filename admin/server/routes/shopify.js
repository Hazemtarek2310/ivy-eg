// Deeper Shopify connection: packs opened into pieces, the store connection check, abandoned checkouts,
// delivery times, sales channels, costs from Shopify, and opt-in changes written back to Shopify.
import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, range } from '../http.js';
import { cairoDate, costAt } from '../money.js';
import { setSetting, getSetting } from '../settings.js';
import { costContext, displayCost, SWITCH_KEY } from '../costs.js';
import { recomputeProductCosts } from '../roundcost.js';
import { packMix } from '../analytics.js';
import { catalog, piecesBetween } from '../pieces.js';
import { sqlSale, sqlValid } from '../purpose.js';
import { assertNotBeforeClose } from '../locks.js';
import * as shopify from '../integrations/shopify.js';
import { packStockSettings, savePackStockSettings, previewPackStock, applyPackStock } from '../packstock.js';

const r = Router();
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const PACK_RE = /pack|bundle|set of|duo|trio/i;
// The IVY pack stock helper (pack-stock-worker, on Cloudflare) takes build-your-own pack boxers off Shopify stock
// for orders placed from this moment (its START_AT: 8 Nov 2026, 15:00 Cairo). Override with PACK_HELPER_FROM; 'off' = none.
export const PACK_HELPER_FROM = process.env.PACK_HELPER_FROM === 'off' ? null : (process.env.PACK_HELPER_FROM || '2026-11-08T13:00:00Z');

// ---------------- Packs ----------------
/**
 * Pack products: build-your-own (one Default Title variant; pieces arrive as "Item N" properties)
 * and fixed packs (sold by size; contents set here by the owners).
 */
r.get('/packs', need('products:read'), h(async (req) => {
  const today = cairoDate();
  const { from, to } = req.query.from ? range(req, today) : { from: addDays(today, -89), to: today };
  const { products, variants, components } = await catalog();
  const byoIds = new Set((await db.rows(`select distinct product_id from order_items where product_id is not null and properties is not null
    and exists (select 1 from jsonb_object_keys(properties) k where k ~* '^item\\s*[0-9]+$')`)).map((x) => x.product_id));
  const costs = await db.rows('select product_id, effective_from, unit_cost, source, created_at from product_costs');
  const costBy = new Map(); for (const c of costs) { if (!costBy.has(c.product_id)) costBy.set(c.product_id, []); costBy.get(c.product_id).push(c); }
  const cx = costContext({ costs, switchDate: await getSetting(SWITCH_KEY, null) });
  const pieces = await piecesBetween(from, to, { purpose: 'sale' });
  const mix = packMix(pieces);
  const packs = products.filter((p) => byoIds.has(p.id) || PACK_RE.test(p.title)).map((p) => {
    const vs = variants.filter((x) => x.product_id === p.id);
    const kind = byoIds.has(p.id) || (vs.length === 1 && /default/i.test(vs[0].title || '') && PACK_RE.test(p.title)) ? 'byo' : 'fixed';
    const comps = components.filter((c) => c.pack_product_id === p.id).map((c) => ({ ...c, title: products.find((x) => x.id === c.component_product_id)?.title || c.component_product_id }));
    // Suggested cost: fixed = sum of the parts' current costs; build-your-own = average cost of the pieces actually chosen.
    let suggested = null;
    if (kind === 'fixed' && comps.length) {
      const parts = comps.map((c) => { const u = costAt(costBy.get(c.component_product_id), today); return u == null ? null : u * c.quantity; });
      suggested = parts.every((x) => x != null) ? parts.reduce((s, x) => s + x, 0) : null;
    } else if (kind === 'byo') {
      const mine = pieces.filter((x) => x.pack_product_id === p.id && x.product_id);
      const lines = new Set(mine.map((x) => x.item_id));
      const known = mine.map((x) => costAt(costBy.get(x.product_id), today)).filter((x) => x != null);
      if (lines.size && known.length === mine.length) suggested = Math.round(known.reduce((s, x) => s + x, 0) / lines.size);
    }
    const sold = pieces.filter((x) => x.pack_product_id === p.id);
    const current = displayCost({ productId: p.id, pack: kind, components: comps, ctx: cx, date: today });
    return { id: p.id, title: p.title, kind, variants: vs.map((x) => ({ id: x.id, title: x.title })), components: comps, current_cost: current.unit_cost, ...(current.cost_note ? { cost_note: current.cost_note } : {}),
      suggested_cost: suggested, packs_sold: new Set(sold.map((x) => x.item_id)).size, pieces_sold: sold.reduce((s, x) => s + Math.max(0, x.units), 0) };
  });
  // Stock that Shopify still shows for pieces that already left inside packs (Shopify never deducted them).
  const ps = await packStockSettings();
  const handledFrom = ps.mode !== 'off' && ps.from ? ps.from : null;
  const createdBy = new Map((await db.rows('select id, created_at from orders where local_date between $1 and $2', [from, to])).map((o) => [o.id, Date.parse(o.created_at)]));
  const helperAt = PACK_HELPER_FROM ? Date.parse(PACK_HELPER_FROM) : null;
  const dashAt = handledFrom ? Date.parse(handledFrom) : null;
  const gap = new Map();
  for (const pc of pieces) {
    if (pc.source === 'item' || !pc.variant_id || pc.units <= 0) continue;
    const at = createdBy.get(pc.order_id) ?? 0;
    if (helperAt != null && pc.source === 'byo' && at >= helperAt) continue; // the pack stock helper already took these off
    if (dashAt != null && at >= dashAt && (pc.source === 'byo' || ps.include_fixed)) continue; // the dashboard already corrects these in Shopify
    const g = gap.get(pc.variant_id) || { variant_id: pc.variant_id, title: pc.title, variant_title: pc.variant_title, size: pc.size, units: 0, shopify_stock: variants.find((x) => x.id === pc.variant_id)?.inventory ?? null };
    g.units += pc.units; gap.set(pc.variant_id, g);
  }
  const aliases = await db.rows('select a.text, a.variant_id, v.title as variant_title, p.title as product_title from piece_aliases a join variants v on v.id = a.variant_id join products p on p.id = v.product_id order by a.text');
  return { from, to, packs, mix, stock_gap: [...gap.values()].sort((a, b) => b.units - a.units), stock_handled_from: handledFrom, stock_helper_from: PACK_HELPER_FROM, aliases,
    products: products.filter((p) => !PACK_RE.test(p.title)).map((p) => ({ id: p.id, title: p.title, variants: variants.filter((x) => x.product_id === p.id).map((x) => ({ id: x.id, title: x.title })) })) };
}));

r.put('/packs/:id/components', need('products:write'), h(async (req) => {
  const pack = await db.one('select id, title from products where id = $1', [req.params.id]);
  if (!pack) throw notFound('Pack not found');
  const list = Array.isArray(req.body.components) ? req.body.components : null;
  if (!list) throw bad('Send the list of products inside the pack');
  const clean = [];
  for (const c of list) {
    const pid = String(c.component_product_id || '');
    const qty = Number(c.quantity || 1);
    if (!pid) continue;
    if (pid === pack.id) throw bad('A pack cannot contain itself');
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw bad('Quantity must be a whole number from 1 to 20');
    if (!(await db.one('select 1 from products where id = $1', [pid]))) throw bad('Unknown product in the pack');
    if (clean.some((x) => x.pid === pid)) throw bad('A product appears twice; raise its quantity instead');
    clean.push({ pid, qty });
  }
  await db.tx(async (t) => {
    await t.query('delete from pack_components where pack_product_id = $1', [pack.id]);
    for (const c of clean) await t.query('insert into pack_components(pack_product_id, component_product_id, quantity) values ($1,$2,$3)', [pack.id, c.pid, c.qty]);
  });
  await audit(req, 'pack_contents', 'product', pack.id, { components: clean });
  return { ok: true, components: clean.length };
}));

r.post('/packs/aliases', need('products:write'), h(async (req) => {
  const text = norm(v.str(req.body, 'text', { required: true, max: 300 }));
  const variant_id = v.str(req.body, 'variant_id', { required: true });
  if (!(await db.one('select 1 from variants where id = $1', [variant_id]))) throw bad('Unknown size');
  await db.query(`insert into piece_aliases(text, variant_id, created_by) values ($1,$2,$3) on conflict (text) do update set variant_id = excluded.variant_id`, [text, variant_id, req.user.id]);
  await audit(req, 'piece_alias', 'variant', variant_id, { text });
  return { ok: true };
}));
r.delete('/packs/aliases', need('products:write'), h(async (req) => {
  await db.query('delete from piece_aliases where text = $1', [norm(req.query.text)]);
  await audit(req, 'delete', 'piece_alias', null, { text: req.query.text });
  return { ok: true };
}));

// ---------------- Costs from Shopify ("Cost per item") ----------------
r.get('/products/shopify-costs', need('costs:read'), h(async () => {
  const today = cairoDate();
  const [products, variants, costs] = await Promise.all([db.rows('select id, title from products order by title'), db.rows('select product_id, title, shopify_cost from variants'), db.rows('select product_id, effective_from, unit_cost, source, created_at from product_costs')]);
  const rows = products.map((p) => {
    const vs = variants.filter((x) => x.product_id === p.id && x.shopify_cost != null);
    if (!vs.length) return null;
    const vals = [...new Set(vs.map((x) => x.shopify_cost))];
    const cur = costAt(costs.filter((c) => c.product_id === p.id), today);
    return { product_id: p.id, title: p.title, shopify_cost: Math.max(...vals), varies: vals.length > 1, current_cost: cur, differs: cur != null && cur !== Math.max(...vals) };
  }).filter(Boolean);
  return { products: rows };
}));
r.post('/products/import-shopify-costs', need('costs:write'), h(async (req) => {
  const effective_from = v.date(req.body, 'effective_from', { required: true });
  await assertNotBeforeClose(effective_from, 'Product costs');
  const only = Array.isArray(req.body.product_ids) ? req.body.product_ids.map(String) : null;
  const rows = await db.rows('select product_id, max(shopify_cost)::bigint cost from variants where shopify_cost is not null group by product_id');
  // Imported costs move the averages of the rounds after them (spec A5), so the round rows are recomputed in the same transaction.
  const ids = [];
  await db.tx(async (t) => {
    for (const x of rows) {
      if (only && !only.includes(x.product_id)) continue;
      await t.query(`insert into product_costs(product_id, effective_from, unit_cost, note, source) values ($1,$2,$3,'From Shopify cost per item','shopify')
        on conflict (product_id, effective_from, source) do update set unit_cost = excluded.unit_cost, note = excluded.note`, [x.product_id, effective_from, x.cost]);
      ids.push(x.product_id);
    }
    await recomputeProductCosts(t, ids, effective_from);
  });
  await audit(req, 'import_costs', 'product_costs', null, { effective_from, products: ids.length });
  return { imported: ids.length };
}));

// ---------------- Connection check ("what your store sends") ----------------
r.get('/integrations/shopify/inspect', need('integrations:manage'), h(async (req) => {
  const c = await shopify.credentials();
  let live = await getSetting('shopify_probe', null), live_error = null;
  if (c && (req.query.refresh === '1' || !live)) {
    try { live = await shopify.probe(c); await setSetting('shopify_probe', live); } catch (e) { live_error = e.message; }
  }
  const granted = live?.scopes || [];
  const features = Object.keys(shopify.FEATURE_SCOPES).map((f) => ({ feature: f, scopes: shopify.FEATURE_SCOPES[f], ok: live ? shopify.hasScopes(granted, f) : null }));
  const local = {
    orders: await db.one(`select count(*)::int n, min(local_date) first, max(local_date) last, count(*) filter (where journey is not null)::int with_journey,
      count(*) filter (where fulfilled_at is not null)::int with_fulfillment, count(*) filter (where details_synced_at is not null)::int with_details from orders where source = 'shopify'`),
    gateways: await db.rows("select payment_method as name, count(*)::int n from orders where source = 'shopify' group by 1 order by n desc"),
    line_property_keys: await db.rows(`select regexp_replace(k, '[0-9]+', 'N') as key, count(*)::int n from order_items i join orders o on o.id = i.order_id
      cross join lateral jsonb_object_keys(i.properties) k where o.source = 'shopify' and i.properties is not null group by 1 order by n desc limit 20`),
    order_attribute_keys: await db.rows("select k as key, count(*)::int n from orders o, jsonb_object_keys(o.attributes) k where o.source = 'shopify' and o.attributes is not null group by 1 order by n desc limit 20"),
    sources: await db.rows("select coalesce(journey->'last'->>'source', '(none yet)') as source, count(*)::int n from orders where source = 'shopify' group by 1 order by n desc limit 10"),
    variants_with_cost: (await db.one("select count(*)::int n from variants where source = 'shopify' and shopify_cost is not null")).n,
    abandoned: (await db.one("select count(*)::int n from abandoned_checkouts where source = 'shopify'")).n,
    last_sync: await db.one("select started_at, ok, stats, error from sync_runs where integration = 'shopify' order by started_at desc limit 1"),
  };
  const pieces = await piecesBetween('2000-01-01', '2999-12-31');
  const unmatched = packMix(pieces).unmatched.filter((x) => x.key.startsWith('?'));
  return { connected: !!c, live, live_error, features, local, unmatched_pieces: unmatched.slice(0, 30),
    notes: [
      'Shopify only shares the last 60 days of orders unless the app also has read_all_orders.',
      'A pack reaches Shopify as one item, so Shopify does not take its pieces off the real products\' stock by itself (unless you do it by hand or with a bundles app).',
    ] };
}));

// ---------------- Abandoned checkouts ----------------
const DEFAULT_MSG = 'Hi {name}, this is IVY. You left {items} in your bag. You can finish your order here: {link}';
const phoneDigits = (p) => { const d = String(p || '').replace(/\D/g, ''); if (!d) return null; if (d.startsWith('20')) return d; if (d.startsWith('0')) return `20${d.slice(1)}`; if (d.length === 10 && d.startsWith('1')) return `20${d}`; return d; };
r.get('/abandoned', need('orders:read'), h(async (req) => {
  const today = cairoDate();
  const { from, to } = req.query.from ? range(req, today) : { from: addDays(today, -29), to: today };
  const rows = await db.rows(`select a.*, u.name as contacted_by_name from abandoned_checkouts a left join users u on u.id = a.contacted_by
    where (a.created_at at time zone 'UTC')::date between $1::date - 1 and $2::date order by a.created_at desc limit 500`, [from, to]);
  // Recovered = Shopify marked it completed, or the same phone/email ordered after abandoning.
  const later = await db.rows(`select c.phone, c.email, o.created_at, o.total, o.name from orders o join customers c on c.id = o.customer_id
    where o.created_at >= $1::date - 1 and o.cancelled_at is null and not o.test`, [from]);
  const template = await getSetting('recovery_message', DEFAULT_MSG);
  const list = rows.map((a) => {
    const ph = phoneDigits(a.phone);
    const hit = a.completed_at ? null : later.find((o) => o.created_at > a.created_at && ((ph && phoneDigits(o.phone) === ph) || (a.email && o.email && o.email.toLowerCase() === a.email.toLowerCase())));
    const recovered = !!a.completed_at || !!hit;
    const items = (a.items || []).map((i) => `${i.title}${i.variant_title ? ` (${i.variant_title})` : ''}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ');
    const msg = template.replaceAll('{name}', (a.customer_name || '').split(' ')[0] || 'there').replaceAll('{items}', items || 'some items').replaceAll('{link}', a.url || '').replaceAll('{total}', `${Math.round(a.total / 100)} EGP`);
    return { ...a, items_text: items, recovered, recovered_order: hit?.name || null, whatsapp: ph && !recovered ? `https://wa.me/${ph}?text=${encodeURIComponent(msg)}` : null };
  });
  const open = list.filter((x) => !x.recovered);
  return { from, to, template, checkouts: list,
    summary: { total: list.length, recovered: list.length - open.length, open: open.length, open_value: open.reduce((s, x) => s + x.total, 0), contacted: list.filter((x) => x.contacted_at).length,
      rate: list.length ? (list.length - open.length) / list.length : 0 } };
}));
r.patch('/abandoned/:id', need('orders:write'), h(async (req) => {
  const contacted = v.bool(req.body, 'contacted', true);
  const row = await db.one('update abandoned_checkouts set contacted_at = $2, contacted_by = $3, contact_note = coalesce($4, contact_note) where id = $1 returning id, contacted_at',
    [req.params.id, contacted ? new Date().toISOString() : null, contacted ? req.user.id : null, v.str(req.body, 'note', { max: 500 })]);
  if (!row) throw notFound('Checkout not found');
  return row;
}));
r.put('/abandoned/template', need('settings:manage'), h(async (req) => {
  const t = v.str(req.body, 'template', { required: true, max: 600 });
  if (!t.includes('{link}')) throw bad('Keep {link} in the message so the customer can finish the order');
  await setSetting('recovery_message', t);
  return { ok: true };
}));

// ---------------- Delivery times ----------------
const hours = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600_000;
r.get('/reports/fulfillment', need('orders:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const orders = await db.rows(`select id, name, governorate, created_at, fulfilled_at, delivered_at, tracking_company, fulfillment_status from orders
    where local_date between $1 and $2 and ${sqlValid('orders')}`, [from, to]);
  const shipped = orders.filter((o) => o.fulfilled_at);
  const delivered = orders.filter((o) => o.fulfilled_at && o.delivered_at);
  const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const group = (key) => {
    const m = new Map();
    for (const o of orders) {
      const k = o[key] || 'Unknown';
      const g = m.get(k) || { key: k, orders: 0, ship: [], deliver: [] };
      g.orders++; if (o.fulfilled_at) g.ship.push(hours(o.created_at, o.fulfilled_at)); if (o.fulfilled_at && o.delivered_at) g.deliver.push(hours(o.fulfilled_at, o.delivered_at) / 24);
      m.set(k, g);
    }
    return [...m.values()].map((g) => ({ key: g.key, orders: g.orders, shipped: g.ship.length, ship_hours: median(g.ship), delivered: g.deliver.length, delivery_days: median(g.deliver) })).sort((a, b) => b.orders - a.orders);
  };
  const shipH = shipped.map((o) => hours(o.created_at, o.fulfilled_at));
  return {
    from, to, has_data: shipped.length > 0,
    summary: { orders: orders.length, shipped: shipped.length, delivered: delivered.length, ship_hours: median(shipH), within_24h: shipH.length ? shipH.filter((x) => x <= 24).length / shipH.length : null,
      delivery_days: median(delivered.map((o) => hours(o.fulfilled_at, o.delivered_at) / 24)) },
    by_governorate: group('governorate'), by_courier: group('tracking_company'),
  };
}));

// ---------------- Sales channels (Shopify's own visit data) ----------------
const channelOf = (j) => {
  const v1 = j?.last || j?.first;
  if (!v1) return null;
  const src = norm(v1.utm?.source || v1.source || '');
  if (/insta|^ig$/.test(src)) return 'Instagram';
  if (/facebook|^fb$|meta/.test(src)) return 'Facebook';
  if (/tiktok/.test(src)) return 'TikTok';
  if (/google/.test(src)) return 'Google';
  if (/whatsapp|wa\.me/.test(src)) return 'WhatsApp';
  if (/direct|^$/.test(src)) return 'Direct';
  return v1.utm?.source || v1.source || 'Other';
};
r.get('/reports/channels', need('orders:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const orders = await db.rows(`select id, subtotal, discounts, refunded, shipping, journey, discount_codes from orders where local_date between $1 and $2 and ${sqlSale('orders')}`, [from, to]);
  const withJ = orders.filter((o) => o.journey && (o.journey.last || o.journey.first));
  const add = (m, k, o) => { const x = m.get(k) || { key: k, orders: 0, revenue: 0 }; x.orders++; x.revenue += o.subtotal - o.discounts - o.refunded + o.shipping; m.set(k, x); };
  const ch = new Map(), camp = new Map(), landing = new Map();
  for (const o of withJ) {
    add(ch, channelOf(o.journey), o);
    const c = o.journey.last?.utm?.campaign || o.journey.first?.utm?.campaign;
    if (c) add(camp, c, o);
    const l = (o.journey.first?.landing || '').replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (l) add(landing, l || '/', o);
  }
  const days = withJ.map((o) => o.journey.days).filter((x) => x != null);
  return { from, to, orders: orders.length, with_data: withJ.length,
    channels: [...ch.values()].sort((a, b) => b.revenue - a.revenue), campaigns: [...camp.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 20),
    landing_pages: [...landing.values()].sort((a, b) => b.orders - a.orders).slice(0, 10),
    days_to_convert: days.length ? days.reduce((s, x) => s + x, 0) / days.length : null };
}));

// ---------------- Changes written back to Shopify (opt-in, previewed, logged, never repeated) ----------------
async function writeCtx(feature) {
  const c = await shopify.credentials();
  if (!c) throw bad('Shopify is not connected');
  const probe = await getSetting('shopify_probe', null);
  if (!probe) throw bad('Run the connection check in Settings → Integrations first');
  if (!shopify.hasScopes(probe.scopes, feature)) throw bad(`The Shopify app needs these permissions first: ${shopify.FEATURE_SCOPES[feature].join(', ')}`);
  return c;
}
async function once(req, action, key, request, fn) {
  const done = await db.one("select status from shopify_actions where action = $1 and key = $2", [action, key]);
  if (done?.status === 'done') return { key, status: 'skipped', reason: 'Already done' };
  try {
    const response = await fn();
    await db.query(`insert into shopify_actions(action, key, status, request, response, created_by) values ($1,$2,'done',$3,$4,$5)
      on conflict (action, key) do update set status = 'done', response = excluded.response, created_at = now()`, [action, key, JSON.stringify(request), JSON.stringify(response ?? null), req.user.id]);
    return { key, status: 'done' };
  } catch (e) {
    await db.query(`insert into shopify_actions(action, key, status, request, response, created_by) values ($1,$2,'failed',$3,$4,$5)
      on conflict (action, key) do update set status = 'failed', response = excluded.response, created_at = now()`, [action, key, JSON.stringify(request), JSON.stringify({ error: e.message }), req.user.id]);
    return { key, status: 'failed', reason: e.message };
  }
}

r.get('/shopify/actions', need('integrations:manage'), h(async () => ({
  actions: await db.rows('select a.*, u.name as user_name from shopify_actions a left join users u on u.id = a.created_by order by a.created_at desc limit 200'),
})));

/** After a courier statement: mark the delivered, still-unpaid COD orders as paid in Shopify. */
r.post('/shopify/actions/mark-paid', need('integrations:manage'), h(async (req) => {
  const statementId = v.int(req.body, 'statement_id', { required: true });
  const dry = v.bool(req.body, 'dry_run', true);
  const list = await db.rows(`select o.id, o.name, o.total, o.financial_status from courier_shipments s join orders o on o.id = s.order_id
    where s.statement_id = $1 and s.status = 'delivered' and s.cod_collected > 0 and o.source = 'shopify' and o.cancelled_at is null
      and coalesce(o.financial_status, '') in ('pending', 'partially_paid', 'authorized')`, [statementId]);
  const already = new Set((await db.rows("select key from shopify_actions where action = 'mark_paid' and status = 'done'")).map((x) => x.key));
  const todo = list.filter((o) => !already.has(o.id));
  if (dry) return { dry_run: true, orders: todo.map(({ id, name, total }) => ({ id, name, total })), skipped: list.length - todo.length };
  const c = await writeCtx('mark_paid');
  const results = [];
  for (const o of todo) results.push({ name: o.name, ...(await once(req, 'mark_paid', o.id, { order: o.id, statement: statementId }, async () => {
    const res = await shopify.markOrderPaid(c, o.id);
    await db.query("update orders set financial_status = 'paid' where id = $1", [o.id]);
    return res;
  })) });
  await audit(req, 'shopify_mark_paid', 'courier_statement', statementId, { results });
  return { results };
}));

/** Create an influencer's discount code in Shopify. */
r.post('/shopify/actions/discount', need('integrations:manage'), h(async (req) => {
  const inf = await db.one('select * from influencers where id = $1', [v.int(req.body, 'influencer_id', { required: true })]);
  if (!inf) throw notFound('Influencer not found');
  const code = (v.str(req.body, 'code', { max: 40 }) || inf.discount_code || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw bad('Codes use 3 to 40 letters, numbers, - or _');
  const percent = Number(req.body.percent);
  if (!Number.isFinite(percent) || percent <= 0 || percent > 90) throw bad('Percent must be between 1 and 90');
  const input = shopify.discountInput({ code, title: `${inf.name} (${code})`, percent, startsAt: new Date().toISOString() });
  if (v.bool(req.body, 'dry_run', true)) return { dry_run: true, input };
  const c = await writeCtx('discount_codes');
  const result = await once(req, 'discount_code', code, input, () => shopify.createDiscountCode(c, input));
  if (result.status === 'done') await db.query('update influencers set discount_code = $1, discount_bp = $2 where id = $3', [code, Math.round(percent * 100), inf.id]);
  await audit(req, 'shopify_discount', 'influencer', inf.id, { code, percent, result });
  return result;
}));

// ---------------- Pack stock in Shopify (option 3) ----------------
function onlineLocations(probe) { return (probe?.locations || []).filter((l) => l.isActive); }
r.get('/pack-stock', need('products:read'), h(async (req) => {
  const s = await packStockSettings();
  const probe = await getSetting('shopify_probe', null);
  const locations = onlineLocations(probe);
  const { plan } = await previewPackStock();
  const batches = await db.rows(`select b.key, b.order_id, b.order_name, b.status, b.error, b.created_at, b.applied_at, u.name as user_name,
      (select json_agg(json_build_object('title', m.title, 'size', m.size, 'delta', m.delta)) from pack_stock_moves m where m.batch_key = b.key) as moves
    from pack_stock_batches b left join users u on u.id = b.created_by order by b.created_at desc limit 100`);
  return {
    settings: s, connected: !!(await shopify.credentials()), scopes_ok: probe ? shopify.hasScopes(probe.scopes, 'pack_stock') : null, scopes_needed: shopify.FEATURE_SCOPES.pack_stock,
    locations, suggested_location: locations.filter((l) => l.fulfillsOnlineOrders).length === 1 ? locations.find((l) => l.fulfillsOnlineOrders).id : null,
    preview: plan.changes, problems: plan.problems,
    totals: { out: plan.changes.filter((x) => x.delta < 0).reduce((t, x) => t - x.delta, 0), back: plan.changes.filter((x) => x.delta > 0).reduce((t, x) => t + x.delta, 0) },
    batches, to_check: batches.filter((b) => b.status === 'check' || b.status === 'pending'),
  };
}));

r.put('/pack-stock/settings', need('integrations:manage'), h(async (req) => {
  const cur = await packStockSettings();
  const b = req.body;
  const next = { ...cur };
  if ('mode' in b) next.mode = v.oneOf(b, 'mode', ['off', 'manual', 'auto'], { required: true });
  if (next.mode === 'auto' && !cur.manual_ok) throw bad('Run it once by hand first (Preview, then Apply). Automatic unlocks after one successful run.');
  if ('include_fixed' in b) next.include_fixed = v.bool(b, 'include_fixed');
  if ('location_id' in b) {
    const probe = await getSetting('shopify_probe', null);
    const loc = v.str(b, 'location_id', { required: true });
    if (!onlineLocations(probe).some((l) => l.id === loc)) throw bad('Choose one of your active Shopify locations (run the connection check first)');
    next.location_id = loc;
  }
  if (next.mode !== 'off' && !next.from) next.from = new Date().toISOString(); // starts from the moment it is first switched on
  if ('from' in b && b.from) {
    const t = new Date(b.from);
    if (Number.isNaN(t.getTime())) throw bad('Start must be a date and time');
    if (cur.from && t.toISOString() < cur.from && b.confirm_earlier !== true) throw bad('Moving the start earlier deducts older pack orders too. Confirm only if their pieces were never corrected by hand.');
    next.from = t.toISOString();
  }
  await savePackStockSettings(next);
  await audit(req, 'pack_stock_settings', 'settings', null, { before: cur, after: next });
  return { settings: next };
}));

r.post('/pack-stock/apply', need('integrations:manage'), h(async (req) => {
  const s = await packStockSettings();
  if (s.mode === 'off') throw bad('Switch pack stock on first');
  if (!s.location_id) throw bad('Choose the Shopify location to adjust first');
  const probe = await getSetting('shopify_probe', null);
  if (!probe) throw bad('Run the connection check in Settings → Integrations first');
  if (!shopify.hasScopes(probe.scopes, 'pack_stock')) throw bad(`The Shopify app needs these permissions first: ${shopify.FEATURE_SCOPES.pack_stock.join(', ')}`);
  let result;
  try { result = await applyPackStock({ userId: req.user.id }); } catch (e) { throw bad(e.message); }
  if (result.busy) throw bad('Already running. Try again in a minute.');
  await audit(req, 'pack_stock_apply', 'shopify', null, { sent: result.sent, failed: result.failed, retried: result.retried, to_check: result.to_check });
  return result;
}));

/** A person checked an interrupted change in Shopify: it either landed (count it) or didn't (let it be planned again). */
r.post('/pack-stock/batches/:key/resolve', need('integrations:manage'), h(async (req) => {
  const b = await db.one('select * from pack_stock_batches where key = $1', [req.params.key]);
  if (!b) throw notFound('Change not found');
  if (!['check', 'pending'].includes(b.status)) throw bad('Only interrupted changes need checking');
  const applied = v.bool(req.body, 'applied');
  await db.query('update pack_stock_batches set status = $2, applied_at = case when $2 = \'done\' then now() else null end, error = $3 where key = $1',
    [b.key, applied ? 'done' : 'failed', applied ? 'Marked as applied after checking Shopify' : 'Marked as not applied after checking Shopify']);
  await audit(req, 'pack_stock_resolve', 'shopify', b.key, { applied });
  return { ok: true };
}));

export default r;
// helpers used by tests
export { channelOf, phoneDigits, DEFAULT_MSG };
