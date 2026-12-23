import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, range, HttpError } from '../http.js';
import { can } from '../auth.js';
import { cairoDate, toPiastres, costAt } from '../money.js';
import { sqlValid } from '../purpose.js';
import { GROUPS, shipmentBoard, defaultWindow } from '../shipments.js';
import { allSettings, setSetting, setSecret, getSecret } from '../settings.js';
import * as shopify from '../integrations/shopify.js';
import * as meta from '../integrations/meta.js';
import * as tiktok from '../integrations/tiktok.js';
import { loadSample, clearSample } from '../sample.js';
import { assertOpen } from '../locks.js';
import { recomputeProductCosts, roundCostFor } from '../roundcost.js';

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
/** Amount cell -> piastres. Accepts Arabic-Indic digits. Blank = null (unknown; check isBlankCell). Unreadable = null (an error). */
export function cellMoney(x) {
  let s = String(x ?? '').trim();
  if (!s) return null;
  s = s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/٫/g, '.').replace(/٬/g, ',');
  try { return Math.abs(toPiastres(s)); } catch { return null; }
}
export const isBlankCell = (x) => String(x ?? '').trim() === '';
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
    rows.slice(1).forEach((r2, idx) => { if (cellMoney(r2[i]) == null && !isBlankCell(r2[i])) problems.push(`Row ${idx + 2}: "${r2[i]}" in ${mapping[k]} is not an amount`); });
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
    // A blank cost cell is unknown (null) for fee and return fee, and 0 for the collected amount. A typed 0 is 0.
    const money = (k, blank = 0) => { if (isBlankCell(get(k))) return blank; const v2 = cellMoney(get(k)); if (v2 == null) { errors.push(`Row ${idx + 2}: "${get(k)}" in ${m[k]} is not an amount`); return 0; } return v2; };
    const st = get('status');
    return { order_name: get('order') ? (get('order').startsWith('#') ? get('order') : `#${get('order').replace(/^#/, '')}`) : null, tracking: get('tracking') || null,
      status: returned.test(st) ? 'returned' : delivered.test(st) || (!st && money('cod_collected') > 0) ? 'delivered' : (st || 'unknown').toLowerCase(),
      cod_collected: money('cod_collected'), fee: money('fee', null), return_fee: money('return_fee', null), date: /^\d{4}-\d{2}-\d{2}/.test(get('date')) ? get('date').slice(0, 10) : statement_date };
  });
  if (errors.length) throw bad(`Nothing was imported. Fix these rows first: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
  // Orders whose money is recorded automatically (Cash & accounts → Automatic order money) only get their status here.
  const autoNames = new Set((await db.rows("select distinct o.name from transactions t join orders o on o.id = t.order_id where t.reference like 'auto:%' and t.subtype in ('cod','courier_fees','courier_payout') and t.deleted_at is null")).map((x) => x.name));
  const withMoney = ship.filter((x) => !x.order_name || !autoNames.has(x.order_name));
  const collected = withMoney.reduce((s, x) => s + x.cod_collected, 0);
  // The statement total of the known fees only: an unknown (blank) fee adds nothing and is not posted as 0.
  const fees = withMoney.reduce((s, x) => s + (x.fee ?? 0) + (x.return_fee ?? 0), 0);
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
    (select coalesce(sum(coalesce(fee,0) + coalesce(return_fee,0)),0)::bigint from courier_shipments x where x.statement_id = s.id) fees from courier_statements s order by statement_date desc, id desc`);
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

// ---------------- Production rounds (spec A) ----------------
// A round: what it costs (cost lines: amount, supplier, applies to all outputs or one product) and what it makes
// (outputs: product, planned, and on receiving the good pieces and the stock before). A received round feeds the
// product costs through server/roundcost.js. Money fields are only returned to money:read.
// Inside db.tx every read goes through the transaction handle `t`: PGlite runs one transaction at a time, so a
// query on `db` from inside a transaction would wait for itself.
const ROUND_STATUS = ['ordered', 'in_production', 'received', 'cancelled'];
const DRY_RUN = Symbol('dry-run');
const RECEIVED_MSG = 'This round is received. Un-receive it first.';
// Round cost lines, receipts and their averages are money: they need costs:write (products:write alone is not enough).
const COSTS_MSG = 'Your role cannot change round costs or receipts. An owner or someone with cost access does that.';
const needCosts = (req) => { if (!can(req.user, 'costs:write')) throw new HttpError(403, COSTS_MSG); };

/** Outputs of a round body: [{ product_id, planned, good?, before?, sizes? }]. sizes is only set when the key is sent. */
async function readOutputs(list) {
  if (!Array.isArray(list)) throw bad('outputs must be a list');
  if (list.length > 50) throw bad('A round can make at most 50 products');
  const seen = new Set();
  const out = [];
  for (const [i, o] of list.entries()) {
    const product_id = v.str(o, 'product_id', { required: true });
    if (seen.has(product_id)) throw bad('A product appears twice in the outputs. Put its pieces together.');
    seen.add(product_id);
    if (!(await db.one('select id from products where id = $1', [product_id]))) throw bad(`Output ${i + 1}: unknown product`);
    let sizes;
    if (Array.isArray(o.sizes)) {
      sizes = [];
      for (const s of o.sizes) {
        const quantity = Number(s.quantity ?? 0);
        if (!Number.isInteger(quantity) || quantity < 0) throw bad('Each size needs a whole quantity');
        if (!quantity) continue;
        const vr = await db.one('select id, title, product_id from variants where id = $1', [String(s.variant_id || '')]);
        if (!vr || vr.product_id !== product_id) throw bad('A size does not belong to this product');
        sizes.push({ variant_id: vr.id, label: vr.title, quantity });
      }
    }
    const sizeTotal = sizes ? sizes.reduce((s2, x) => s2 + x.quantity, 0) : null;
    let planned = v.int(o, 'planned', { min: 0 });
    if (planned == null) { if (sizeTotal == null) throw bad(`Output ${i + 1}: planned is required`); planned = sizeTotal; }
    const good = o.good === undefined || o.good === '' ? undefined : v.int(o, 'good', { min: 0 });
    const before = o.before === undefined || o.before === '' ? undefined : Math.max(0, v.int(o, 'before'));
    out.push({ product_id, planned, good, before, sizes });
  }
  return out;
}

/** Cost lines of a round body. A line applies to one of the round's products, or to all of them (product_id null). */
function readCosts(list, products) {
  if (!Array.isArray(list)) throw bad('costs must be a list');
  return list.map((c, i) => {
    const label = v.str(c, 'label', { required: true, max: 60 });
    const amount = v.money(c, 'amount', { required: true, allowZero: true });
    const product_id = v.str(c, 'product_id');
    if (product_id && !products.includes(product_id)) throw bad(`"${label}" applies to a product that is not an output of this round`);
    let id = null;
    if (c.id !== undefined && c.id !== null && c.id !== '') { id = Number(c.id); if (!Number.isInteger(id)) throw bad('Unknown cost line'); }
    return { id, label, supplier: v.str(c, 'supplier', { max: 120 }), amount, product_id, sort: i };
  });
}

/** Cost lines are updated by id, added when new, and removed only when they carry no payments (a payment keeps its line). */
async function syncCosts(t, batchId, list) {
  const existing = (await t.query('select id, label from batch_costs where batch_id = $1', [batchId])).rows;
  for (const c of list) if (c.id != null && !existing.some((x) => x.id === c.id)) throw bad('Unknown cost line');
  const keep = new Set(list.filter((c) => c.id != null).map((c) => c.id));
  for (const x of existing) {
    if (keep.has(x.id)) continue;
    const paid = (await t.query('select 1 from transactions where batch_cost_id = $1 and deleted_at is null limit 1', [x.id])).rows[0];
    if (paid) throw bad(`"${x.label}" has payments recorded. Move or delete them before removing this line.`);
    await t.query('delete from batch_costs where id = $1', [x.id]);
  }
  for (const c of list) {
    if (c.id != null) await t.query('update batch_costs set label=$1, supplier=$2, amount=$3, product_id=$4, sort=$5 where id=$6', [c.label, c.supplier, c.amount, c.product_id, c.sort, c.id]);
    else await t.query('insert into batch_costs(batch_id, label, supplier, amount, product_id, sort) values ($1,$2,$3,$4,$5,$6)', [batchId, c.label, c.supplier, c.amount, c.product_id, c.sort]);
  }
}

/** Outputs are upserted by product, so good pieces and stock before survive an edit that does not send them. */
async function syncOutputs(t, batchId, list) {
  const existing = (await t.query('select id, product_id, good, before_qty from batch_outputs where batch_id = $1', [batchId])).rows;
  const want = new Set(list.map((o) => o.product_id));
  const removed = existing.filter((x) => x.product_id != null && !want.has(x.product_id));
  for (const x of removed) await t.query('delete from batch_outputs where id = $1', [x.id]);
  for (const o of list) {
    const cur = existing.find((x) => x.product_id === o.product_id);
    if (cur) {
      await t.query('update batch_outputs set planned=$1, good=$2, before_qty=$3 where id=$4',
        [o.planned, o.good === undefined ? cur.good : o.good, o.before === undefined ? cur.before_qty : o.before, cur.id]);
    } else {
      await t.query('insert into batch_outputs(batch_id, product_id, planned, good, before_qty) values ($1,$2,$3,$4,$5)', [batchId, o.product_id, o.planned, o.good ?? null, o.before ?? null]);
    }
  }
  // Sizes are replaced for the outputs that send them, and removed with a removed output. Other outputs keep theirs.
  const sized = list.filter((o) => o.sizes !== undefined);
  for (const pid of [...sized.map((o) => o.product_id), ...removed.map((x) => x.product_id)]) {
    await t.query('delete from batch_items where batch_id = $1 and variant_id in (select id from variants where product_id = $2)', [batchId, pid]);
  }
  for (const o of sized) for (const s of o.sizes) {
    await t.query('insert into batch_items(batch_id, variant_id, label, quantity) values ($1,$2,$3,$4)', [batchId, s.variant_id, s.label, s.quantity]);
  }
}

async function insertRound(t, batchId, outputs, costs) {
  for (const c of costs) await t.query('insert into batch_costs(batch_id, label, supplier, amount, product_id, sort) values ($1,$2,$3,$4,$5,$6)', [batchId, c.label, c.supplier, c.amount, c.product_id, c.sort]);
  for (const o of outputs) {
    await t.query('insert into batch_outputs(batch_id, product_id, planned, good, before_qty) values ($1,$2,$3,$4,$5)', [batchId, o.product_id, o.planned, o.good ?? null, o.before ?? null]);
  }
  for (const o of outputs) for (const s of o.sizes ?? []) {
    await t.query('insert into batch_items(batch_id, variant_id, label, quantity) values ($1,$2,$3,$4)', [batchId, s.variant_id, s.label, s.quantity]);
  }
}

/** Every round with its cost lines, outputs, payments and owed amounts. Money fields only when `money`. */
export async function roundsView(money) {
  const [rounds, outs, costs, items, pays] = await Promise.all([
    db.rows('select * from batches order by coalesce(ordered_at, created_at::date) desc, id desc'),
    db.rows('select o.*, p.title as product_title from batch_outputs o left join products p on p.id = o.product_id order by o.id'),
    db.rows('select c.*, p.title as product_title from batch_costs c left join products p on p.id = c.product_id order by c.batch_id, c.sort, c.id'),
    db.rows('select i.*, vr.product_id from batch_items i left join variants vr on vr.id = i.variant_id order by i.id'),
    db.rows(`select batch_id, batch_cost_id, status, sum(amount)::bigint amount from transactions
      where kind = 'expense' and deleted_at is null and batch_id is not null group by batch_id, batch_cost_id, status`),
  ]);
  // Only approved payments count. A payment is linked to a cost line (batch_cost_id) or only to the round (unlinked).
  // Lines count their linked payments only; the round counts all approved payments against its total.
  const paidLine = new Map(), paidRound = new Map(), unlinked = new Map(), pendingRound = new Map();
  const add = (m, k, x) => m.set(k, (m.get(k) ?? 0) + x);
  for (const p of pays) {
    if (p.status === 'pending') { add(pendingRound, p.batch_id, p.amount); continue; }
    if (p.status !== 'approved') continue;
    add(paidRound, p.batch_id, p.amount);
    if (p.batch_cost_id == null) add(unlinked, p.batch_id, p.amount); else add(paidLine, p.batch_cost_id, p.amount);
  }
  const list = rounds.map((b) => {
    const live = b.status !== 'cancelled';
    const lines = costs.filter((c) => c.batch_id === b.id).map((c) => {
      const paid = paidLine.get(c.id) ?? 0;
      return { id: c.id, label: c.label, supplier: c.supplier, product_id: c.product_id, product_title: c.product_title ?? null, amount: c.amount,
        paid, owed: Math.max(0, c.amount - paid), overpaid: Math.max(0, paid - c.amount) };
    });
    // R11: on a round with exactly one cost line, a payment with no line can only be that line's, so it counts against it.
    // On 0 or 2+ lines it stays at round level (unlinked_paid) and the lines do not change.
    const unlinkedHere = unlinked.get(b.id) ?? 0;
    const single = lines.length === 1;
    if (single && unlinkedHere) {
      lines[0].paid += unlinkedHere;
      lines[0].owed = Math.max(0, lines[0].amount - lines[0].paid);
      lines[0].overpaid = Math.max(0, lines[0].paid - lines[0].amount);
    }
    const outputs = outs.filter((o) => o.batch_id === b.id).map((o) => ({
      id: o.id, product_id: o.product_id, title: o.product_id == null ? null : o.product_title, planned: o.planned, good: o.good, before_qty: o.before_qty,
      round_cost: o.round_cost, new_avg: o.new_avg,
      sizes: items.filter((i) => i.batch_id === b.id && o.product_id != null && i.product_id === o.product_id).map((i) => ({ variant_id: i.variant_id, label: i.label, quantity: i.quantity })),
    }));
    const total = lines.reduce((s, x) => s + x.amount, 0);
    const allPaid = paidRound.get(b.id) ?? 0;
    const owed = live ? Math.max(0, total - allPaid) : 0;
    const known = outputs.map((o) => o.round_cost).filter((x) => x != null);
    const planned = outputs.reduce((s2, o) => s2 + o.planned, 0);
    return { id: b.id, name: b.name, status: b.status, legacy: b.legacy, description: b.description, ordered_at: b.ordered_at, expected_at: b.expected_at,
      received_at: b.received_at, notes: b.notes, outputs, costs: lines, total_cost: total,
      cost_range: known.length ? [Math.min(...known), Math.max(...known)] : null,
      paid: allPaid, owed, live,
      unlinked_paid: single ? 0 : unlinkedHere, overpaid: Math.max(0, allPaid - total),
      // Aliases for the Products page until it is rewritten (old field names). Same numbers as the fields above.
      total: total, pending_payments: pendingRound.get(b.id) ?? 0, quantity: planned,
      supplier: lines[0]?.supplier ?? null, product_title: outputs[0]?.title ?? null,
      items: items.filter((i) => i.batch_id === b.id).map((i) => ({ variant_id: i.variant_id, label: i.label, quantity: i.quantity })) };
  });
  const sup = new Map();
  for (const r of list.filter((x) => x.live)) for (const c of r.costs) {
    const key = c.supplier || '';
    const s = sup.get(key) || { supplier: c.supplier || null, lines: 0, total: 0, paid: 0, owed: 0 };
    s.lines++; s.total += c.amount; s.paid += c.paid; s.owed += c.owed;
    sup.set(key, s);
  }
  const owed_total = list.reduce((s, r) => s + r.owed, 0);
  const suppliers = [...sup.values()].sort((a, b) => b.owed - a.owed);
  const batches = list.map(({ live, ...r }) => {
    if (money) return r;
    const { total_cost, cost_range, paid, owed, overpaid, unlinked_paid, total, pending_payments, ...rest } = r;
    return { ...rest, outputs: r.outputs.map(({ round_cost, new_avg, ...o }) => o), costs: r.costs.map(({ amount, paid: p, owed: w, overpaid, ...c }) => c) };
  });
  return { batches, suppliers: money ? suppliers : null, owed_total: money ? owed_total : null };
}
/** Rounds with their owed amounts (used by the insights page). */
export const batchesWithPayments = async () => (await roundsView(true)).batches;
const roundView = async (id, money) => (await roundsView(money)).batches.find((b) => b.id === Number(id));

r.get('/batches', need('products:read'), h(async (req) => roundsView(can(req.user, 'money:read'))));

r.post('/batches', need('products:write'), h(async (req) => {
  const b = req.body || {};
  // The old one-line form (supplier, product_id, quantity, unit_cost) still works: one output and one "Factory" line.
  let outputsIn = b.outputs, costsIn = b.costs;
  const oldShape = !Array.isArray(outputsIn) && !!b.product_id;
  // The old Products form (no outputs list, a supplier) may omit the name: it gets "<supplier> · <date>" until Task 7.
  const oldUiName = !Array.isArray(outputsIn) && !!v.str(b, 'supplier', { max: 120 });
  if (oldShape) {
    const qty = Array.isArray(b.items) && b.items.length ? b.items.reduce((s, i) => s + Number(i.quantity || 0), 0) : v.int(b, 'quantity', { required: true, min: 1 });
    const unit = v.money(b, 'unit_cost', { required: true, allowZero: true });
    outputsIn = [{ product_id: b.product_id, planned: qty, sizes: Array.isArray(b.items) ? b.items : undefined }];
    costsIn = [{ label: 'Factory', supplier: b.supplier, amount: unit * qty, amount_unit: 'piastres' }];
  }
  if (oldShape || (Array.isArray(costsIn) && costsIn.length)) needCosts(req);
  const outputs = await readOutputs(outputsIn ?? []);
  const costs = readCosts(costsIn ?? [], outputs.map((o) => o.product_id));
  const ordered_at = v.date(b, 'ordered_at'), expected_at = v.date(b, 'expected_at');
  // A round needs a name (spec A1). The old one-line form (Products page, until Task 7) falls back to "<supplier> · <date>".
  const name = v.str(b, 'name', { max: 120 }) || (oldUiName ? `${v.str(b, 'supplier', { max: 120 })} · ${ordered_at || cairoDate()}` : null);
  if (!name) throw bad('Give the round a name');
  const status = v.oneOf(b, 'status', ROUND_STATUS, { fallback: 'ordered' });
  if (status === 'received') throw bad('A round is marked received with Receive, which records the good pieces and the stock before.');
  const notes = v.str(b, 'notes', { max: 2000 });
  const id = await db.tx(async (t) => {
    // batches.supplier, quantity and unit_cost are only kept because the old columns are NOT NULL. The money is in batch_costs.
    const x = (await t.query(`insert into batches(name, supplier, quantity, unit_cost, status, ordered_at, expected_at, notes, legacy)
      values ($1,$2,$3,0,$4,$5,$6,$7,false) returning id`,
      [name, costs[0]?.supplier || '', outputs.reduce((s, o) => s + o.planned, 0), status, ordered_at, expected_at, notes])).rows[0].id;
    await insertRound(t, x, outputs, costs);
    return x;
  });
  await audit(req, 'create', 'batch', id, { name, status, outputs, costs });
  return roundView(id, can(req.user, 'money:read'));
}));

r.patch('/batches/:id', need('products:write'), h(async (req) => {
  const cur = await db.one('select * from batches where id = $1', [req.params.id]);
  if (!cur) throw notFound('Round not found');
  const b = req.body || {};
  const countedNow = cur.status === 'received' && !cur.legacy;
  // Cost lines, and outputs of a counted round (they move the product averages), need costs:write.
  if (Array.isArray(b.costs) || (Array.isArray(b.outputs) && countedNow)) needCosts(req);
  // The old edit form sent quantity / unit cost / supplier / sizes. Those now live in cost lines and outputs, so a
  // request that sends them is refused instead of saved without effect.
  if (!Array.isArray(b.costs) && !Array.isArray(b.outputs) && ['quantity', 'unit_cost', 'supplier', 'items', 'product_id'].some((k) => b[k] !== undefined)) {
    throw bad('Costs and quantities are now edited as cost lines and outputs on the round. Open the round to change them.');
  }
  const status = b.status === undefined ? cur.status : v.oneOf(b, 'status', ROUND_STATUS, { required: true });
  if (cur.status === 'received' && status !== 'received') throw bad(RECEIVED_MSG);
  if (cur.status !== 'received' && status === 'received') throw bad('Mark a round received with Receive, which records the good pieces and the stock before.');
  const oldProducts = (await db.rows('select product_id from batch_outputs where batch_id = $1 and product_id is not null', [cur.id])).map((x) => x.product_id);
  const outputs = Array.isArray(b.outputs) ? await readOutputs(b.outputs) : null;
  const products = outputs ? outputs.map((o) => o.product_id) : oldProducts;
  const costs = Array.isArray(b.costs) ? readCosts(b.costs, products) : null;
  const name = b.name === undefined ? cur.name : v.str(b, 'name', { required: true, max: 120 });
  const ordered_at = b.ordered_at === undefined ? cur.ordered_at : v.date(b, 'ordered_at');
  const expected_at = b.expected_at === undefined ? cur.expected_at : v.date(b, 'expected_at');
  const notes = b.notes === undefined ? cur.notes : v.str(b, 'notes', { max: 2000 });
  const counted = cur.status === 'received' && !cur.legacy;
  await db.tx(async (t) => {
    await t.query('update batches set name=$1, status=$2, ordered_at=$3, expected_at=$4, notes=$5 where id=$6', [name, status, ordered_at, expected_at, notes, cur.id]);
    if (costs) await syncCosts(t, cur.id, costs);
    if (outputs) await syncOutputs(t, cur.id, outputs);
    // A received round changes the averages of its products from its receiving date on (spec A5).
    if (counted && (costs || outputs)) await recomputeProductCosts(t, [...new Set([...oldProducts, ...products])], cur.received_at);
  });
  await audit(req, 'update', 'batch', cur.id, b);
  return roundView(cur.id, can(req.user, 'money:read'));
}));

r.delete('/batches/:id', need('products:write'), h(async (req) => {
  const cur = await db.one('select * from batches where id = $1', [req.params.id]);
  if (!cur) throw notFound('Round not found');
  if (cur.status === 'received' && !cur.legacy) throw bad(RECEIVED_MSG);
  // Payments on the round or its cost lines would be unlinked (the foreign keys set null / cascade): refuse instead.
  const paid = await db.one(`select count(*)::int n from transactions t where t.deleted_at is null
    and (t.batch_id = $1 or t.batch_cost_id in (select c.id from batch_costs c where c.batch_id = $1))`, [cur.id]);
  if (paid.n) throw new HttpError(409, 'This round has payments. Remove or move them first.');
  // A round that affects a closed month (received or ordered in it) cannot go.
  await assertOpen(cur.ordered_at, cur.received_at);
  await db.query('delete from batches where id = $1', [cur.id]);
  await audit(req, 'delete', 'batch', cur.id);
  return { ok: true };
}));

/** What the Receive dialog needs per product: planned, stock now, the cost in effect (money only) and the prefilled "before". */
r.get('/batches/:id/receive-preview', need('products:read'), h(async (req) => {
  const b = await db.one('select id from batches where id = $1', [req.params.id]);
  if (!b) throw notFound('Round not found');
  const today = cairoDate();
  const money = can(req.user, 'money:read');
  const outs = await db.rows('select o.product_id, o.planned, p.title from batch_outputs o join products p on p.id = o.product_id where o.batch_id = $1 order by o.id', [b.id]);
  const rows = [];
  for (const o of outs) {
    // Variants that Shopify does not track (tracked = false) are left out. Negative stock counts as 0 in the prefill.
    const st = await db.one(`select coalesce(sum(inventory), 0)::int as stock, coalesce(sum(greatest(inventory, 0)), 0)::int as prefill
      from variants where product_id = $1 and inventory is not null and tracked is not false`, [o.product_id]);
    const row = { product_id: o.product_id, title: o.title, planned: o.planned, stock_now: st.stock, prefill_before: st.prefill };
    if (money) row.old_cost = costAt(await db.rows('select effective_from, unit_cost, source, created_at from product_costs where product_id = $1', [o.product_id]), today);
    rows.push(row);
  }
  return rows;
}));

/** Outputs of a receive body: every real output of the round, with good and before. keepGood keeps the round's good count when it is not sent. */
function readReceiveOutputs(body, roundOuts, { keepGood = false } = {}) {
  if (!Array.isArray(body.outputs)) throw bad('outputs is required');
  const sent = new Map();
  for (const o of body.outputs) {
    const pid = v.str(o, 'product_id', { required: true });
    if (sent.has(pid)) throw bad('A product appears twice in the outputs.');
    if (!roundOuts.some((x) => x.product_id === pid)) throw bad(`${pid} is not an output of this round`);
    sent.set(pid, o);
  }
  // An output whose product was removed (product_id null) is skipped: it is not sent and not counted.
  return roundOuts.filter((x) => x.product_id != null).map((ro) => {
    const o = sent.get(ro.product_id);
    if (!o) throw bad(`Enter the good pieces for ${ro.title || 'this product'}`);
    const good = keepGood && (o.good === undefined || o.good === '') ? ro.good : v.int(o, 'good', { required: true, min: 0 });
    if (good == null) throw bad(`Enter the good pieces for ${ro.title || 'this product'}`);
    // The "before" is exactly what the owner sends, clamped to zero. It is never the prefill.
    const before = Math.max(0, v.int(o, 'before', { required: true }));
    return { product_id: ro.product_id, title: ro.title, good, before };
  });
}

/** Writes a receipt: outputs get good and before, the round becomes received, and the chain is recomputed. */
async function applyReceive(t, batch, outs, received_at, legacy) {
  for (const o of outs) await t.query('update batch_outputs set good = $1, before_qty = $2 where batch_id = $3 and product_id = $4', [o.good, o.before, batch.id, o.product_id]);
  await t.query("update batches set status = 'received', received_at = $1, legacy = $2 where id = $3", [received_at, legacy, batch.id]);
  await recomputeProductCosts(t, outs.map((o) => o.product_id), received_at);
  const after = (await t.query('select product_id, round_cost, new_avg from batch_outputs where batch_id = $1', [batch.id])).rows;
  const steps = (await t.query("select product_id, breakdown from product_costs where source = 'batch' and effective_from = $1 and product_id = any($2::text[])", [received_at, outs.map((o) => o.product_id)])).rows;
  return outs.map((o) => {
    const a = after.find((x) => x.product_id === o.product_id);
    const step = steps.find((x) => x.product_id === o.product_id);
    return { product_id: o.product_id, round_cost: a?.round_cost ?? null, old: step?.breakdown?.old ?? null, new_avg: a?.new_avg ?? null };
  });
}

/** Receive (real or dry) and use-for-cost. A dry run does the whole change inside a transaction and then rolls it back. */
async function receiveRound(req, { dry = false, useForCost = false } = {}) {
  needCosts(req);
  const cur = await db.one('select * from batches where id = $1', [req.params.id]);
  if (!cur) throw notFound('Round not found');
  if (useForCost) {
    if (!(cur.status === 'received' && cur.legacy)) throw bad('Only a received round from before the automatic cost can use it for cost.');
  } else {
    if (cur.status === 'received') throw bad('This round is already received.');
    if (cur.status === 'cancelled') throw bad('A cancelled round cannot be received.');
  }
  const body = req.body || {};
  const roundOuts = await db.rows('select o.product_id, o.good, o.planned, p.title from batch_outputs o left join products p on p.id = o.product_id where o.batch_id = $1 order by o.id', [cur.id]);
  const received_at = useForCost ? cur.received_at : (v.date(body, 'received_at') || cairoDate());
  // Refused before anything is written, also when every good count is 0 (the averages would not move).
  await assertOpen(received_at);
  const outs = readReceiveOutputs(body, roundOuts, { keepGood: useForCost });
  const lines = await db.rows('select amount, product_id from batch_costs where batch_id = $1', [cur.id]);
  const { problems } = roundCostFor(lines, outs.map((o) => ({ product_id: o.product_id, good: o.good })));
  if (problems.length) {
    if (dry) return { rows: [], problems };
    throw bad(problems.join(' '));
  }
  let rows = null;
  try {
    await db.tx(async (t) => {
      rows = await applyReceive(t, cur, outs, received_at, false);
      if (dry) throw DRY_RUN;
    });
  } catch (e) {
    if (e !== DRY_RUN) throw e;
  }
  if (!dry) await audit(req, useForCost ? 'use_for_cost' : 'receive', 'batch', cur.id, { received_at, outputs: outs });
  // Round costs are money: staff (products:write without money:read) get the receipt without them.
  if (!can(req.user, 'money:read')) rows = rows.map(({ round_cost, old, new_avg, ...x }) => x);
  return { rows, problems: [] };
}
r.post('/batches/:id/receive', need('products:write'), h(async (req) => receiveRound(req, { dry: req.body?.dry === true || req.body?.dry === 'true' })));
r.post('/batches/:id/use-for-cost', need('products:write'), h(async (req) => receiveRound(req, { useForCost: true, dry: req.body?.dry === true || req.body?.dry === 'true' })));

r.post('/batches/:id/unreceive', need('products:write'), h(async (req) => {
  needCosts(req);
  const cur = await db.one('select * from batches where id = $1', [req.params.id]);
  if (!cur) throw notFound('Round not found');
  if (cur.status !== 'received') throw bad('This round is not received.');
  await db.tx(async (t) => {
    const pids = (await t.query('select product_id from batch_outputs where batch_id = $1 and product_id is not null', [cur.id])).rows.map((x) => x.product_id);
    await t.query("update batches set status = 'in_production', received_at = null where id = $1", [cur.id]);
    if (!cur.legacy) await recomputeProductCosts(t, pids, cur.received_at);
  });
  await audit(req, 'unreceive', 'batch', cur.id, { received_at: cur.received_at });
  return roundView(cur.id, can(req.user, 'money:read'));
}));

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
  const w = await getSecret('whatsapp'); const k = await getSecret('courier_api');
  const runs = await db.rows("select distinct on (integration) integration, started_at, finished_at, ok, stats, error from sync_runs order by integration, started_at desc");
  const by = Object.fromEntries(runs.map((x) => [x.integration, x]));
  return {
    shopify: { connected: !!s, shop: s?.shop || null, mode: s ? (s.access_token ? 'token' : 'client_credentials') : null, last_run: by.shopify || null },
    meta: { connected: !!m, ad_account_id: m?.ad_account_id || null, fx_rate: m?.fx_rate || null, last_run: by.meta || null },
    tiktok: { connected: !!t, advertiser_id: t?.advertiser_id || null, fx_rate: t?.fx_rate || null, last_run: by.tiktok || null },
    whatsapp: { connected: !!w, phone_number_id: w?.phone_number_id || null, display_phone: w?.display_phone || null },
    courier_api: { connected: !!k, url: k?.url || null },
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
