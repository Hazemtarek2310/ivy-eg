// Pack stock sync (option 3). Pure planning + the apply loop.
//
// For every pack line from the start point on, the TARGET is: each piece's units are off Shopify stock,
// except units that came back (order cancelled, or refund marked restocked). The ledger holds what was
// already sent; only the difference is sent, so running again never deducts twice.
import crypto from 'node:crypto';
import { db } from './db.js';
import { expandPieces } from './analytics.js';
import { catalog } from './pieces.js';
import { getSetting, setSetting } from './settings.js';
import * as shopify from './integrations/shopify.js';

export const DEFAULTS = { mode: 'off', from: null, location_id: null, include_fixed: false, manual_ok: false };
export async function packStockSettings() { return { ...DEFAULTS, ...(await getSetting('pack_stock', {}) || {}) }; }
export async function savePackStockSettings(s) { await setSetting('pack_stock', s); }

const RETRY_MS = 24 * 3600_000; // a pending batch older than this is not retried automatically

/**
 * Pure. Returns { changes: [{ order_id, order_name, item_id, variant_id, inventory_item_id, delta, title, size }], problems: [...] }.
 * orders: Map id -> { id, name, created_at, cancelled_at, test }
 * items: Map item_id -> { quantity, refunded_quantity, restocked_quantity }
 * applied: Map `${item_id}|${variant_id}` -> net delta already sent (done batches)
 * variants: Map variant_id -> { inventory_item_id, tracked }
 */
export function planPackStock({ pieces, orders, items, applied, variants, from, includeFixed, blockedOrders = new Set(), appliedInfo = new Map() }) {
  const want = new Map(); // key -> { ...piece, target }
  const held = new Set(); // keys we must not touch in either direction this time
  const problems = [];
  const appliedOrders = new Set([...appliedInfo.values()].map((x) => x.order_id));
  for (const pc of pieces) {
    if (pc.source === 'item') continue;
    if (pc.source === 'fixed' && !includeFixed) continue;
    const o = orders.get(pc.order_id);
    // in scope: placed after the start, or already changed by us (so a later cancellation still puts it back)
    if (!o || (from && o.created_at < from && !appliedOrders.has(o.id))) continue;
    if (blockedOrders.has(o.id)) continue;
    if (!pc.variant_id) { problems.push({ type: 'unmatched', order: o.name, text: pc.raw }); continue; }
    const v = variants.get(pc.variant_id);
    if (!v?.inventory_item_id) { problems.push({ type: 'no_item', order: o.name, text: `${pc.title} ${pc.variant_title || ''}`.trim() }); continue; }
    if (v.tracked === false) { problems.push({ type: 'untracked', order: o.name, text: `${pc.title} ${pc.variant_title || ''}`.trim() }); continue; }
    const it = items.get(pc.item_id) || {};
    const k = `${pc.item_id}|${pc.variant_id}`;
    let back = 0;
    if (o.cancelled_at || o.test) back = pc.sold; // a cancelled (or test) order puts every piece back
    else if ((it.refunded_quantity || 0) > 0) {
      if (it.restocked_quantity == null) {
        // Unknown whether the refund went back to stock: hold this line, change nothing either way.
        problems.push({ type: 'refund_check', order: o.name, text: `${pc.title} ${pc.variant_title || ''}`.trim() });
        held.add(k); continue;
      }
      back = Math.min(pc.sold, (it.restocked_quantity || 0) * (pc.sold / Math.max(1, it.quantity || 1)));
    }
    const w = want.get(k) || { order_id: o.id, order_name: o.name, item_id: pc.item_id, variant_id: pc.variant_id, inventory_item_id: v.inventory_item_id, title: pc.title, size: pc.size, target: 0 };
    w.target += -(pc.sold - back);
    want.set(k, w);
  }
  const seen = new Set();
  const uniq = problems.filter((p) => { const k = `${p.type}|${p.order}|${p.text}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const changes = [];
  for (const [k, w] of want) {
    if (held.has(k)) continue;
    const delta = Math.round(w.target) - (applied.get(k) || 0);
    if (delta !== 0) changes.push({ order_id: w.order_id, order_name: w.order_name, item_id: w.item_id, variant_id: w.variant_id, inventory_item_id: w.inventory_item_id, delta, title: w.title, size: w.size });
  }
  // Taken off before but no longer wanted (pack contents changed, a piece re-matched, fixed packs switched off):
  // put it back, using the inventory item recorded when it was taken off.
  for (const [k, a] of appliedInfo) {
    if (want.has(k) || held.has(k) || !a.net || blockedOrders.has(a.order_id)) continue;
    changes.push({ order_id: a.order_id, order_name: a.order_name, item_id: a.item_id, variant_id: a.variant_id, inventory_item_id: a.inventory_item_id, delta: -a.net, title: a.title, size: a.size, reverse: true });
  }
  return { changes, problems: uniq };
}

async function loadState() {
  const s = await packStockSettings();
  const cat = await catalog();
  const params = s.from ? [s.from] : [new Date(0).toISOString()];
  const orders = await db.rows(`select id, name, created_at, cancelled_at, test from orders where source = 'shopify'
    and (created_at >= $1 or id in (select m.order_id from pack_stock_moves m join pack_stock_batches b on b.key = m.batch_key where b.status = 'done'))`, params);
  const ids = orders.map((o) => o.id);
  const items = ids.length ? await db.rows('select * from order_items where order_id = any($1)', [ids]) : [];
  const pieces = expandPieces({ items, ...cat });
  const appliedRows = await db.rows(`select m.item_id, m.variant_id, max(m.order_id) order_id, max(b.order_name) order_name, max(m.inventory_item_id) inventory_item_id,
      max(m.title) title, max(m.size) size, sum(m.delta)::int d
    from pack_stock_moves m join pack_stock_batches b on b.key = m.batch_key where b.status = 'done' group by 1, 2`);
  const applied = new Map(appliedRows.map((x) => [`${x.item_id}|${x.variant_id}`, x.d]));
  const appliedInfo = new Map(appliedRows.map((x) => [`${x.item_id}|${x.variant_id}`, { ...x, net: x.d }]));
  const blocked = new Set((await db.rows("select distinct order_id from pack_stock_batches where status in ('pending','check')")).map((x) => x.order_id));
  const variants = new Map((await db.rows('select id, inventory_item_id, tracked from variants')).map((v) => [v.id, v]));
  return { s, plan: planPackStock({ pieces, orders: new Map(orders.map((o) => [o.id, o])), items: new Map(items.map((i) => [i.id, i])), applied, variants, from: s.from, includeFixed: s.include_fixed, blockedOrders: blocked, appliedInfo }) };
}

export async function previewPackStock() { return loadState(); }

let running = false;
/**
 * Send the planned changes, one order per Shopify call. Pending batches are retried with the SAME key
 * and body (Shopify's idempotency makes a repeat a no-op); stale ones are left for a person to check.
 */
export async function applyPackStock({ userId = null, fetchImpl = fetch, creds } = {}) {
  if (running) return { busy: true };
  running = true;
  try {
    const c = creds || await shopify.credentials();
    if (!c) throw new Error('Shopify is not connected');
    const results = { retried: 0, sent: 0, failed: 0, to_check: 0, orders: [] };
    // 1. pending batches from an interrupted run
    for (const b of await db.rows("select * from pack_stock_batches where status = 'pending' order by created_at")) {
      if (Date.now() - Date.parse(b.created_at) > RETRY_MS) {
        await db.query("update pack_stock_batches set status = 'check', error = 'Interrupted more than a day ago. Check the stock in Shopify, then mark it.' where key = $1", [b.key]);
        results.to_check++; continue;
      }
      await send(c, b.key, JSON.parse(b.request), fetchImpl, results, b.order_name); // exact stored text → same key order
      results.retried++;
    }
    // 2. new changes
    const { s, plan } = await loadState();
    if (!s.location_id) throw new Error('Choose the Shopify location to adjust first');
    const byOrder = new Map();
    for (const ch of plan.changes) { if (!byOrder.has(ch.order_id)) byOrder.set(ch.order_id, []); byOrder.get(ch.order_id).push(ch); }
    for (const [orderId, chs] of byOrder) {
      const key = crypto.randomUUID();
      const request = { name: 'available', reason: 'correction', changes: chs.map((x) => ({ delta: x.delta, inventoryItemId: x.inventory_item_id, locationId: s.location_id, changeFromQuantity: null })) };
      await db.tx(async (t) => {
        await t.query("insert into pack_stock_batches(key, order_id, order_name, status, request, created_by) values ($1,$2,$3,'pending',$4,$5)", [key, orderId, chs[0].order_name, JSON.stringify(request), userId]);
        for (const x of chs) await t.query('insert into pack_stock_moves(batch_key, order_id, item_id, variant_id, inventory_item_id, delta, title, size) values ($1,$2,$3,$4,$5,$6,$7,$8)', [key, orderId, x.item_id, x.variant_id, x.inventory_item_id, x.delta, x.title, x.size]);
      });
      await send(c, key, request, fetchImpl, results, chs[0].order_name);
    }
    if (results.sent && !s.manual_ok) await savePackStockSettings({ ...s, manual_ok: true });
    return { ...results, problems: plan.problems };
  } finally { running = false; }
}

async function send(c, key, request, fetchImpl, results, orderName) {
  try {
    const r = await shopify.adjustInventory(c, request, key, fetchImpl);
    await db.query("update pack_stock_batches set status = 'done', applied_at = now(), error = null where key = $1", [key]);
    results.sent++; results.orders.push({ order: orderName, status: 'done', group: r?.id || null });
  } catch (e) {
    if (e.definitive) {
      // Shopify answered and refused: nothing was changed, so a later run may plan it again.
      await db.query("update pack_stock_batches set status = 'failed', error = $2 where key = $1", [key, e.message]);
      results.failed++; results.orders.push({ order: orderName, status: 'failed', reason: e.message });
    } else {
      // No clear answer (network, timeout, Shopify down): keep it pending; the retry reuses the same key and body.
      await db.query('update pack_stock_batches set error = $2 where key = $1', [key, e.message]);
      results.failed++; results.orders.push({ order: orderName, status: 'pending', reason: `${e.message} (will retry)` });
    }
  }
}
