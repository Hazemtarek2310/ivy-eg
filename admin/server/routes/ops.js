import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, range } from '../http.js';
import { can } from '../auth.js';
import { cairoDate, toPiastres } from '../money.js';
import { sqlValid } from '../purpose.js';
import { GROUPS, shipmentBoard, defaultWindow } from '../shipments.js';
import { allSettings, setSetting, setSecret, getSecret } from '../settings.js';
import * as shopify from '../integrations/shopify.js';
import * as meta from '../integrations/meta.js';
import * as tiktok from '../integrations/tiktok.js';
import { loadSample, clearSample } from '../sample.js';
import { assertOpen } from '../locks.js';

const r = Router();

// ---------------- CSV ----------------
/** RFC 4180 CSV. The delimiter is detected once from the header row (comma, semicolon or tab). */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const header = src.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => header.split(ch).length - 1;
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r2) => r2.some((x) => x.trim() !== ''));
}
/** Amount cell -> piastres. Accepts Arabic-Indic digits. Empty = 0. Unreadable = null (an error). */
export function cellMoney(x) {
  let s = String(x ?? '').trim();
  if (!s) return 0;
  s = s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/٫/g, '.').replace(/٬/g, ',');
  try { return Math.abs(toPiastres(s)); } catch { return null; }
}
const GUESS = {
  order: /order|reference|ref|رقم الطلب/i, tracking: /track|awb|waybill|barcode|بوليصة/i, status: /status|state|الحالة/i,
  cod_collected: /collect|cod|amount|المحصل|المبلغ/i, fee: /^(?!.*return).*(fee|shipping|charge|مصاريف)/i, return_fee: /return.*fee|مرتجع/i, date: /date|التاريخ/i,
};

// ---------------- Shipments board ----------------
// Orders not shipped, with the courier, delivered or returned. Default window: the last 60 days of order dates.
r.get('/shipments', need('orders:read'), h(async (req) => {
  const today = cairoDate();
  const win = defaultWindow(today);
  const from = v.date(req.query, 'from') || win.from, to = v.date(req.query, 'to') || win.to;
  if (from > to) throw bad('from must be before to');
  const group = v.str(req.query, 'group') || null;
  if (group && !GROUPS.includes(group)) throw bad(`group must be one of ${GROUPS.join(', ')}`);
  return shipmentBoard({ from, to, group, today });
}));

// ---------------- Courier / COD ----------------
r.post('/courier/preview', need('money:write'), h(async (req) => {
  const rows = parseCsv(v.str(req.body, 'csv', { required: true, max: 5_000_000 }));
  if (rows.length < 2) throw bad('The file needs a header row and at least one shipment');
  const headers = rows[0].map((x) => x.trim());
  const mapping = {};
  for (const [k, re] of Object.entries(GUESS)) { const i = headers.findIndex((hh) => re.test(hh) && !Object.values(mapping).includes(hh)); if (i >= 0) mapping[k] = headers[i]; }
  const problems = [];
  for (const k of ['cod_collected', 'fee', 'return_fee']) {
    const i = headers.indexOf(mapping[k]); if (i < 0) continue;
    rows.slice(1).forEach((r2, idx) => { if (cellMoney(r2[i]) == null) problems.push(`Row ${idx + 2}: "${r2[i]}" in ${mapping[k]} is not an amount`); });
  }
  return { headers, sample: rows.slice(1, 6), count: rows.length - 1, mapping, problems };
}));

r.post('/courier/import', need('money:write'), h(async (req) => {
  const b = req.body;
  const rows = parseCsv(v.str(b, 'csv', { required: true, max: 5_000_000 }));
  const headers = rows[0].map((x) => x.trim());
  const m = b.mapping || {};
  const col = (k) => (m[k] ? headers.indexOf(m[k]) : -1);
  if (col('order') < 0 && col('tracking') < 0) throw bad('Map the order number or tracking column');
  if (col('cod_collected') < 0) throw bad('Map the collected COD column');
  const courier = v.str(b, 'courier', { required: true, max: 80 });
  const statement_date = v.date(b, 'statement_date', { required: true });
  await assertOpen(statement_date);
  const courierAccount = v.int(b, 'courier_account_id', { required: true });
  const payoutAccount = v.int(b, 'payout_account_id');
  const payout = v.money(b, 'payout', { allowZero: true }) ?? 0;
  const delivered = /deliver|collected|success|تم التسليم|مسلم/i, returned = /return|refus|cancel|مرتجع|رفض/i;

  const errors = [];
  const ship = rows.slice(1).map((r2, idx) => {
    const get = (k) => (col(k) >= 0 ? (r2[col(k)] || '').trim() : '');
    const money = (k) => { const v2 = cellMoney(get(k)); if (v2 == null) { errors.push(`Row ${idx + 2}: "${get(k)}" in ${m[k]} is not an amount`); return 0; } return v2; };
    const st = get('status');
    return { order_name: get('order') ? (get('order').startsWith('#') ? get('order') : `#${get('order').replace(/^#/, '')}`) : null, tracking: get('tracking') || null,
      status: returned.test(st) ? 'returned' : delivered.test(st) || (!st && money('cod_collected') > 0) ? 'delivered' : (st || 'unknown').toLowerCase(),
      cod_collected: money('cod_collected'), fee: money('fee'), return_fee: money('return_fee'), date: /^\d{4}-\d{2}-\d{2}/.test(get('date')) ? get('date').slice(0, 10) : statement_date };
  });
  if (errors.length) throw bad(`Nothing was imported. Fix these rows first: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
  // Orders whose money is recorded automatically (Cash & accounts → Automatic order money) only get their status here.
  const autoNames = new Set((await db.rows("select distinct o.name from transactions t join orders o on o.id = t.order_id where t.reference like 'auto:%' and t.subtype in ('cod','courier_fees','courier_payout') and t.deleted_at is null")).map((x) => x.name));
  const withMoney = ship.filter((x) => !x.order_name || !autoNames.has(x.order_name));
  const collected = withMoney.reduce((s, x) => s + x.cod_collected, 0);
  const fees = withMoney.reduce((s, x) => s + x.fee + x.return_fee, 0);
  const catRow = await db.one("select id from categories where name = 'Courier & delivery'");
  const result = await db.tx(async (t) => {
    const st = (await t.query('insert into courier_statements(courier, statement_date, reference, filename, payout) values ($1,$2,$3,$4,$5) returning id',
      [courier, statement_date, v.str(b, 'reference'), v.str(b, 'filename'), payout])).rows[0];
    let matched = 0;
    for (const s of ship) {
      const o = s.order_name ? (await t.query('select id from orders where name = $1', [s.order_name])).rows[0] : null;
      if (o) matched++;
      await t.query('insert into courier_shipments(statement_id, order_name, order_id, tracking, status, cod_collected, fee, return_fee, date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [st.id, s.order_name, o?.id || null, s.tracking, s.status, s.cod_collected, s.fee, s.return_fee, s.date]);
    }
    const desc = `${courier} statement ${statement_date}`;
    if (collected > 0) await t.query(`insert into transactions(kind, subtype, date, amount, account_id, description, reference, created_by, approved_by, approved_at) values ('sale','cod',$1,$2,$3,$4,$5,$6,$6,now())`, [statement_date, collected, courierAccount, `COD collected: ${desc}`, `courier:${st.id}`, req.user.id]);
    if (fees > 0) await t.query(`insert into transactions(kind, subtype, date, amount, account_id, category_id, description, reference, created_by, approved_by, approved_at) values ('expense','courier_fees',$1,$2,$3,$4,$5,$6,$7,$7,now())`, [statement_date, fees, courierAccount, catRow?.id || null, `Courier fees: ${desc}`, `courier:${st.id}`, req.user.id]);
    let payoutTx = null;
    if (payout > 0 && payoutAccount) payoutTx = (await t.query(`insert into transactions(kind, subtype, date, amount, account_id, to_account_id, description, reference, created_by, approved_by, approved_at) values ('transfer','courier_payout',$1,$2,$3,$4,$5,$6,$7,$7,now()) returning id`, [statement_date, payout, courierAccount, payoutAccount, `Payout: ${desc}`, `courier:${st.id}`, req.user.id])).rows[0].id;
    if (payoutTx) await t.query('update courier_statements set transaction_id = $1 where id = $2', [payoutTx, st.id]);
    return { statement_id: st.id, shipments: ship.length, matched, collected, fees, payout, automatic: ship.length - withMoney.length };
  });
  await audit(req, 'import', 'courier_statement', result.statement_id, result);
  return result;
}));

r.get('/courier', need('money:read'), h(async () => {
  const statements = await db.rows(`select s.*, (select count(*)::int from courier_shipments x where x.statement_id = s.id) shipments,
    (select coalesce(sum(cod_collected),0)::bigint from courier_shipments x where x.statement_id = s.id) collected,
    (select coalesce(sum(fee + return_fee),0)::bigint from courier_shipments x where x.statement_id = s.id) fees from courier_statements s order by statement_date desc, id desc`);
  // COD orders shipped but not yet on any courier statement
  const pending = await db.rows(`select o.id, o.name, o.local_date, o.total, o.customer_name, o.governorate, o.fulfillment_status from orders o
    where ${sqlValid('o')} and o.fulfillment_status = 'fulfilled' and coalesce(o.financial_status,'') in ('pending','partially_paid','authorized')
    and not exists (select 1 from courier_shipments s where s.order_id = o.id) order by o.local_date`);
  const returned = await db.rows("select s.*, o.total from courier_shipments s left join orders o on o.id = s.order_id where s.status = 'returned' order by s.date desc limit 100");
  const courierAccounts = await db.rows("select id, name from accounts where kind = 'courier' and active");
  return { statements, pending, pending_total: pending.reduce((s, o) => s + o.total, 0), returned, courier_accounts: courierAccounts };
}));

r.delete('/courier/:id', need('money:write'), h(async (req) => {
  const st = await db.one('select statement_date from courier_statements where id = $1', [req.params.id]);
  if (!st) throw notFound('Statement not found');
  await assertOpen(st.statement_date);
  await db.tx(async (t) => {
    await t.query("update transactions set deleted_at = now() where reference = $1 and deleted_at is null", [`courier:${req.params.id}`]);
    await t.query('delete from courier_statements where id = $1', [req.params.id]);
  });
  await audit(req, 'delete', 'courier_statement', req.params.id);
  return { ok: true };
}));

// ---------------- Production batches & factory payables ----------------
const BATCH_STATUS = ['ordered', 'in_production', 'received', 'cancelled'];
/** items: [{variant_id, quantity}] -> validated list; the batch quantity becomes their sum. */
async function readBatchItems(b, productId) {
  if (!Array.isArray(b.items)) return null;
  const out = [];
  for (const it of b.items) {
    const q = Number(it.quantity);
    if (!q) continue;
    if (!Number.isInteger(q) || q < 0) throw bad('Each size needs a whole quantity');
    let label = it.label ? String(it.label).slice(0, 40) : null;
    if (it.variant_id) {
      const vr = await db.one('select id, title, product_id from variants where id = $1', [String(it.variant_id)]);
      if (!vr) throw bad('Unknown size in this batch');
      if (productId && vr.product_id !== productId) throw bad('A size belongs to a different product');
      label = label || vr.title;
    }
    out.push({ variant_id: it.variant_id ? String(it.variant_id) : null, label, quantity: q });
  }
  return out;
}
export async function batchesWithPayments() {
  const [batches, items, paid] = await Promise.all([
    db.rows('select b.*, p.title as product_title from batches b left join products p on p.id = b.product_id order by coalesce(b.ordered_at, b.created_at::date) desc, b.id desc'),
    db.rows('select * from batch_items order by id'),
    db.rows(`select batch_id, coalesce(sum(amount) filter (where status = 'approved'),0)::bigint paid, coalesce(sum(amount) filter (where status = 'pending'),0)::bigint pending, count(distinct coalesce(group_id, id::text))::int payments
      from transactions where batch_id is not null and deleted_at is null and kind = 'expense' group by batch_id`),
  ]);
  const by = new Map(paid.map((x) => [x.batch_id, x]));
  return batches.map((b) => {
    const p = by.get(b.id) || { paid: 0, pending: 0, payments: 0 };
    const total = b.status === 'cancelled' ? 0 : b.quantity * b.unit_cost;
    return { ...b, items: items.filter((i) => i.batch_id === b.id), total, paid: p.paid, pending_payments: p.pending, payments: p.payments, owed: Math.max(0, total - p.paid), overpaid: Math.max(0, p.paid - total) };
  });
}
r.get('/batches', need('products:read'), h(async (req) => {
  const list = await batchesWithPayments();
  const money = can(req.user, 'money:read');
  const batches = money ? list : list.map(({ paid, pending_payments, payments, owed, overpaid, ...b }) => b);
  const suppliers = new Map();
  if (money) for (const b of list) { const s = suppliers.get(b.supplier) || { supplier: b.supplier, batches: 0, total: 0, paid: 0, owed: 0 }; s.batches++; s.total += b.total; s.paid += b.paid; s.owed += b.owed; suppliers.set(b.supplier, s); }
  return { batches, suppliers: money ? [...suppliers.values()].sort((a, b) => b.owed - a.owed) : null, owed_total: money ? list.reduce((s, b) => s + b.owed, 0) : null };
}));
r.post('/batches', need('products:write'), h(async (req) => {
  const b = req.body;
  const product_id = v.str(b, 'product_id');
  const items = await readBatchItems(b, product_id);
  const quantity = items && items.length ? items.reduce((s, i) => s + i.quantity, 0) : v.int(b, 'quantity', { required: true, min: 1 });
  const row = await db.tx(async (t) => {
    const x = (await t.query(`insert into batches(supplier, product_id, description, quantity, unit_cost, ordered_at, expected_at, received_at, status, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [v.str(b, 'supplier', { required: true }), product_id, v.str(b, 'description'), quantity, v.money(b, 'unit_cost', { required: true, allowZero: true }),
        v.date(b, 'ordered_at'), v.date(b, 'expected_at'), v.date(b, 'received_at'), v.oneOf(b, 'status', BATCH_STATUS, { fallback: 'ordered' }), v.str(b, 'notes')])).rows[0];
    for (const i of items || []) await t.query('insert into batch_items(batch_id, variant_id, label, quantity) values ($1,$2,$3,$4)', [x.id, i.variant_id, i.label, i.quantity]);
    return x;
  });
  await audit(req, 'create', 'batch', row.id, { ...row, items });
  return row;
}));
r.patch('/batches/:id', need('products:write'), h(async (req) => {
  const cur = await db.one('select * from batches where id = $1', [req.params.id]);
  if (!cur) throw notFound('Batch not found');
  const b = req.body;
  const status = b.status === undefined ? cur.status : v.oneOf(b, 'status', BATCH_STATUS, { required: true });
  const items = await readBatchItems(b, cur.product_id);
  const quantity = items && items.length ? items.reduce((s, i) => s + i.quantity, 0) : b.quantity === undefined ? cur.quantity : v.int(b, 'quantity', { required: true, min: 1 });
  const received_at = status === 'received' ? (v.date(b, 'received_at') || cur.received_at || cairoDate()) : cur.received_at;
  const row = await db.tx(async (t) => {
    const x = (await t.query(`update batches set status=$1, received_at=$2, quantity=$3, unit_cost=$4, supplier=$5, description=$6, expected_at=$7, notes=$8 where id=$9 returning *`,
      [status, received_at, quantity, b.unit_cost === undefined ? cur.unit_cost : v.money(b, 'unit_cost', { required: true, allowZero: true }),
        v.str(b, 'supplier') ?? cur.supplier, b.description === undefined ? cur.description : v.str(b, 'description'),
        b.expected_at === undefined ? cur.expected_at : v.date(b, 'expected_at'), b.notes === undefined ? cur.notes : v.str(b, 'notes'), cur.id])).rows[0];
    if (items) { await t.query('delete from batch_items where batch_id = $1', [cur.id]); for (const i of items) await t.query('insert into batch_items(batch_id, variant_id, label, quantity) values ($1,$2,$3,$4)', [cur.id, i.variant_id, i.label, i.quantity]); }
    return x;
  });
  await audit(req, 'update', 'batch', row.id, b);
  return row;
}));
r.delete('/batches/:id', need('products:write'), h(async (req) => { await db.query('delete from batches where id = $1', [req.params.id]); await audit(req, 'delete', 'batch', req.params.id); return { ok: true }; }));

// ---------------- Tasks & calendar ----------------
r.get('/tasks', need('tasks:read'), h(async () => ({ tasks: await db.rows('select t.*, p.name as assignee from tasks t left join partners p on p.id = t.assignee_partner_id order by (t.status = \'done\'), t.due nulls last, t.id') })));
r.post('/tasks', need('tasks:write'), h(async (req) => {
  const b = req.body;
  const row = await db.one('insert into tasks(title, kind, due, assignee_partner_id, notes, created_by) values ($1,$2,$3,$4,$5,$6) returning *',
    [v.str(b, 'title', { required: true }), v.oneOf(b, 'kind', ['task', 'drop', 'shoot', 'content', 'campaign', 'meeting'], { fallback: 'task' }), v.date(b, 'due'), v.int(b, 'assignee_partner_id'), v.str(b, 'notes'), req.user.id]);
  await audit(req, 'create', 'task', row.id, { title: row.title });
  return row;
}));
r.patch('/tasks/:id', need('tasks:write'), h(async (req) => {
  const row = await db.one('update tasks set status = $1 where id = $2 returning *', [v.oneOf(req.body, 'status', ['open', 'doing', 'done'], { required: true }), req.params.id]);
  if (!row) throw notFound();
  return row;
}));
r.delete('/tasks/:id', need('tasks:write'), h(async (req) => { await db.query('delete from tasks where id = $1', [req.params.id]); return { ok: true }; }));

// ---------------- Settings & integrations ----------------
r.get('/settings', need('settings:manage'), h(async () => ({ settings: await allSettings() })));
r.put('/settings', need('settings:manage'), h(async (req) => {
  const b = req.body;
  if ('business_name' in b) await setSetting('business_name', v.str(b, 'business_name', { required: true, max: 80 }));
  if ('approval_threshold' in b) await setSetting('approval_threshold', b.approval_threshold === '' || b.approval_threshold == null ? null : v.money(b, 'approval_threshold'));
  if ('low_stock_threshold' in b) await setSetting('low_stock_threshold', v.int(b, 'low_stock_threshold', { required: true, min: 0, max: 1000 }));
  if ('ads_cost_source' in b) await setSetting('ads_cost_source', v.oneOf(b, 'ads_cost_source', ['expenses', 'api'], { required: true }));
  if ('restock_lead_days' in b) await setSetting('restock_lead_days', v.int(b, 'restock_lead_days', { required: true, min: 0, max: 365 }));
  if ('restock_cover_days' in b) await setSetting('restock_cover_days', v.int(b, 'restock_cover_days', { required: true, min: 1, max: 365 }));
  await audit(req, 'update', 'settings', null, b);
  return { settings: await allSettings() };
}));

r.get('/integrations', need('integrations:manage'), h(async () => {
  const s = await getSecret('shopify'); const m = await getSecret('meta'); const t = await getSecret('tiktok');
  const runs = await db.rows("select distinct on (integration) integration, started_at, finished_at, ok, stats, error from sync_runs order by integration, started_at desc");
  const by = Object.fromEntries(runs.map((x) => [x.integration, x]));
  return {
    shopify: { connected: !!s, shop: s?.shop || null, mode: s ? (s.access_token ? 'token' : 'client_credentials') : null, last_run: by.shopify || null },
    meta: { connected: !!m, ad_account_id: m?.ad_account_id || null, fx_rate: m?.fx_rate || null, last_run: by.meta || null },
    tiktok: { connected: !!t, advertiser_id: t?.advertiser_id || null, fx_rate: t?.fx_rate || null, last_run: by.tiktok || null },
    sample_loaded: (await db.one("select count(*)::int n from orders where source = 'sample'")).n > 0,
  };
}));

r.put('/integrations/shopify', need('integrations:manage'), h(async (req) => {
  // A new or removed token invalidates the saved permission check.
  await db.query("delete from settings where key = 'shopify_probe'");
  if (req.body.disconnect) { await setSecret('shopify', null); await audit(req, 'disconnect', 'integration', 'shopify'); return { ok: true }; }
  const shop = v.str(req.body, 'shop', { required: true }).replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!/^[a-z0-9-]+\.myshopify\.com$/.test(shop)) throw bad('Use your store’s .myshopify.com address, for example umu19j-vj.myshopify.com');
  const c = { shop, access_token: v.str(req.body, 'access_token'), client_id: v.str(req.body, 'client_id'), client_secret: v.str(req.body, 'client_secret') };
  if (!c.access_token && !(c.client_id && c.client_secret)) throw bad('Paste an Admin API access token, or a client id and client secret');
  let info;
  try { info = await shopify.testConnection(c); } catch (e) { throw bad(e.message); }
  await setSecret('shopify', c);
  await audit(req, 'connect', 'integration', 'shopify', { shop });
  return { ok: true, shop: info };
}));

r.put('/integrations/meta', need('integrations:manage'), h(async (req) => {
  if (req.body.disconnect) { await setSecret('meta', null); await audit(req, 'disconnect', 'integration', 'meta'); return { ok: true }; }
  const c = { access_token: v.str(req.body, 'access_token', { required: true, max: 1000 }), ad_account_id: v.str(req.body, 'ad_account_id', { required: true }).replace(/\s/g, '').replace(/^act=/i, ''), fx_rate: req.body.fx_rate ? Number(req.body.fx_rate) : null };
  let info;
  try { info = await meta.testConnection(c); } catch (e) { throw bad(e.message); }
  await setSecret('meta', c);
  await audit(req, 'connect', 'integration', 'meta', { ad_account_id: c.ad_account_id });
  return { ok: true, account: info };
}));

// TikTok: an access token + advertiser id, or the app id + secret + auth code from TikTok's authorisation page
// (the dashboard swaps the code for a token, so nobody has to do that by hand).
r.put('/integrations/tiktok', need('integrations:manage'), h(async (req) => {
  if (req.body.disconnect) { await setSecret('tiktok', null); await audit(req, 'disconnect', 'integration', 'tiktok'); return { ok: true }; }
  let token = v.str(req.body, 'access_token', { max: 2000 });
  let advertiser = (v.str(req.body, 'advertiser_id') || '').replace(/\s/g, '');
  const authCode = v.str(req.body, 'auth_code', { max: 2000 });
  if (!token && authCode) {
    try {
      const x = await tiktok.exchangeAuthCode({ app_id: v.str(req.body, 'app_id', { required: true }), secret: v.str(req.body, 'secret', { required: true, max: 500 }), auth_code: authCode });
      token = x.access_token;
      if (!advertiser && x.advertiser_ids.length === 1) advertiser = x.advertiser_ids[0];
      if (!advertiser) throw new Error(`This login covers ${x.advertiser_ids.length} advertisers (${x.advertiser_ids.join(', ')}). Type the IVY one in Advertiser id and connect again with a new auth code.`);
    } catch (e) { throw bad(e.message); }
  }
  if (!token) throw bad('Paste an access token, or the app id, secret and auth code');
  if (!/^\d{5,30}$/.test(advertiser)) throw bad('The advertiser id is a long number (TikTok Ads Manager shows it under your account name)');
  const c = { access_token: token, advertiser_id: advertiser, fx_rate: req.body.fx_rate ? Number(req.body.fx_rate) : null };
  let info;
  try { info = await tiktok.testConnection(c); } catch (e) { throw bad(e.message); }
  await setSecret('tiktok', c);
  await audit(req, 'connect', 'integration', 'tiktok', { advertiser_id: c.advertiser_id });
  return { ok: true, account: info };
}));

r.post('/integrations/:name/sync', need('integrations:manage'), h(async (req) => {
  try {
    if (req.params.name === 'shopify') return { stats: await shopify.syncShopify({ full: !!req.body.full }) };
    if (req.params.name === 'meta') {
      const until = cairoDate(); const since = req.body.since || `${until.slice(0, 4)}-01-01`;
      return { stats: await meta.syncMeta({ since, until }) };
    }
    if (req.params.name === 'tiktok') {
      const until = cairoDate(); const since = req.body.since || `${until.slice(0, 4)}-01-01`;
      return { stats: await tiktok.syncTikTok({ since, until }) };
    }
  } catch (e) { throw bad(e.message); }
  throw notFound('Unknown integration');
}));

r.post('/sample', need('settings:manage'), h(async (req) => {
  if (req.body.action === 'clear') { const n = await clearSample(); await audit(req, 'clear_sample', 'sample', null, n); return n; }
  const n = await loadSample(); await audit(req, 'load_sample', 'sample', null, n); return n;
}));

r.get('/audit', need('audit:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  return { log: await db.rows(`select a.*, u.name as user_name from audit_log a left join users u on u.id = a.user_id
    where (a.at at time zone 'UTC')::date between $1::date - 1 and $2::date + 1 order by a.at desc limit 500`, [from, to]) };
}));

export default r;
