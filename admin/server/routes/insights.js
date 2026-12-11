// Analytics and helpers: sales breakdowns, cohorts, restock, cash flow and forecast, targets,
// daily summary, customer detail, and search.
import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, range, HttpError } from '../http.js';
import { can } from '../auth.js';
import { cairoDate, monthRange, accountBalances, countsInAnalytics } from '../money.js';
import { getSetting } from '../settings.js';
import { restockPlan, salesBreakdown, cashFlow, recurringDue, cashEffect } from '../analytics.js';
import { pnl } from './commerce.js';
import { batchesWithPayments } from './ops.js';
import { suppliesStatus } from './books.js';
import { sqlSale, sqlValid } from '../purpose.js';
import { piecesBetween } from '../pieces.js';

const r = Router();
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysIn = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// ---------------- Sales breakdowns ----------------
r.get('/reports/sales', need('orders:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const [orders, items, products, shipments, firsts] = await Promise.all([
    db.rows('select * from orders where local_date between $1 and $2', [from, to]),
    db.rows('select i.* from order_items i join orders o on o.id = i.order_id where o.local_date between $1 and $2', [from, to]),
    db.rows('select id, title, product_type from products'),
    db.rows('select s.status, s.fee, s.return_fee, s.date, s.order_id, o.purpose, o.test, o.excluded, o.cancelled_at from courier_shipments s left join orders o on o.id = s.order_id where s.date between $1 and $2', [from, to]),
    db.rows(`select coalesce(customer_id, 'guest:' || coalesce(customer_name, name)) k, min(local_date) first from orders where ${sqlSale('orders')} group by 1`),
  ]);
  const pieces = await piecesBetween(from, to, { purpose: 'sale' });
  return { from, to, ...salesBreakdown({ orders, items, products, shipments, firstOrder: new Map(firsts.map((x) => [x.k, x.first])), from, to, pieces }) };
}));

/** Monthly cohorts: of the customers whose first order was in month M, how many ordered again in each later month. */
r.get('/reports/cohorts', need('orders:read'), h(async (req) => {
  const months = Math.min(Math.max(Number(req.query.months) || 6, 2), 12);
  const rows = await db.rows(`select coalesce(customer_id, 'guest:' || coalesce(customer_name, name)) k, to_char(local_date, 'YYYY-MM') m, sum(total - refunded)::bigint spent
    from orders where ${sqlSale('orders')} group by 1, 2`);
  const first = new Map();
  for (const x of rows) if (!first.has(x.k) || x.m < first.get(x.k)) first.set(x.k, x.m);
  const today = cairoDate();
  const keys = [];
  let [y, m] = today.split('-').map(Number);
  for (let i = 0; i < months; i++) { keys.unshift(`${y}-${String(m).padStart(2, '0')}`); m--; if (m < 1) { m = 12; y--; } }
  const cohorts = keys.map((ck, ci) => {
    const members = [...first].filter(([, fm]) => fm === ck).map(([k]) => k);
    const set = new Set(members);
    const after = keys.slice(ci).map((mk, offset) => {
      const active = new Set(rows.filter((x) => x.m === mk && set.has(x.k)).map((x) => x.k));
      return { offset, month: mk, customers: active.size, rate: members.length ? active.size / members.length : 0 };
    });
    const ltv = members.length ? Math.round(rows.filter((x) => set.has(x.k)).reduce((s, x) => s + x.spent, 0) / members.length) : 0;
    return { month: ck, size: members.length, ltv, months: after };
  });
  return { cohorts };
}));

// ---------------- Restock planner ----------------
r.get('/restock', need('products:read'), h(async (req) => {
  const today = cairoDate();
  const lead = Number(req.query.lead ?? await getSetting('restock_lead_days', 21));
  const cover = Number(req.query.cover ?? await getSetting('restock_cover_days', 30));
  const window = Math.min(Math.max(Number(req.query.window) || 30, 7), 180);
  if (!Number.isFinite(lead) || !Number.isFinite(cover) || lead < 0 || cover < 1) throw bad('Lead time and cover days must be positive numbers');
  const since = addDays(today, -(window - 1));
  const [products, variants, pieces, batches, batchItems] = await Promise.all([
    db.rows('select id, title, status, image from products order by title'),
    db.rows('select id, product_id, title, inventory from variants'),
    piecesBetween(since, today),
    // One row per round output (planned pieces on order), so a round with several products counts each one.
    db.rows('select o.id, o.product_id, o.planned as quantity, b.status from batch_outputs o join batches b on b.id = o.batch_id'),
    db.rows('select i.id, o.id as batch_id, i.variant_id, i.quantity from batch_items i join variants vr on vr.id = i.variant_id join batch_outputs o on o.batch_id = i.batch_id and o.product_id = vr.product_id'),
  ]);
  // Sales speed counts every piece, including pieces sold inside packs (Shopify does not count those against the real product).
  const byV = new Map();
  for (const pc of pieces) { if (!pc.variant_id) continue; const x = byV.get(pc.variant_id) || { variant_id: pc.variant_id, units: 0, in_packs: 0 }; x.units += pc.units; if (pc.source !== 'item') x.in_packs += pc.units; byV.set(pc.variant_id, x); }
  const sales = [...byV.values()];
  const plan = restockPlan({ products, variants, sales, batches, batchItems, lead, cover, window });
  return { lead, cover, window, products: plan, summary: { urgent: plan.filter((p) => ['out', 'urgent'].includes(p.worst)).length, suggest_units: plan.reduce((s, p) => s + p.suggest_total, 0) } };
}));

// ---------------- Cash flow & forecast ----------------
r.get('/reports/cashflow', need('money:read'), h(async (req) => {
  const year = Number(req.query.year) || Number(cairoDate().slice(0, 4));
  const [accounts, transactions, categories] = await Promise.all([db.rows('select * from accounts'), db.rows('select * from transactions where deleted_at is null'), db.rows('select * from categories')]);
  return { year, months: cashFlow({ accounts, transactions, categories, year }) };
}));

r.get('/reports/forecast', need('money:read'), h(async () => {
  const today = cairoDate();
  const [accounts, txs, recurring, batches, pendingCod] = await Promise.all([
    db.rows('select * from accounts where active'), db.rows('select * from transactions where deleted_at is null'), db.rows('select * from recurring'), batchesWithPayments(),
    db.one(`select coalesce(sum(o.total),0)::bigint s, count(*)::int n from orders o where ${sqlValid('o')} and o.fulfillment_status = 'fulfilled'
      and coalesce(o.financial_status,'') in ('pending','partially_paid','authorized') and not exists (select 1 from courier_shipments s where s.order_id = o.id)`),
  ]);
  const bal = accountBalances(accounts, txs);
  const cash = bal.filter((a) => a.kind !== 'courier').reduce((s, a) => s + a.balance, 0);
  const courier = bal.filter((a) => a.kind === 'courier').reduce((s, a) => s + a.balance, 0);
  const factory = batches.filter((b) => b.status !== 'cancelled').reduce((s, b) => s + b.owed, 0);
  // Recent pace: average daily change in business cash over the last 60 days, leaving out partner money in and out.
  const since = addDays(today, -59);
  const pace = txs.filter((t) => t.date >= since && t.date <= today && !['capital_in', 'withdrawal'].includes(t.kind)).reduce((s, t) => s + cashEffect(t), 0) / 60;
  const horizons = [30, 60, 90].map((days) => {
    const until = addDays(today, days);
    const due = recurringDue(recurring, today, until);
    const recurringTotal = due.reduce((s, x) => s + x.amount, 0);
    return { days, until, recurring: recurringTotal, recurring_items: due, factory_owed: factory,
      known: cash + courier + pendingCod.s - recurringTotal - factory, at_pace: Math.round(cash + courier + pace * days) };
  });
  return { today, cash, courier_held: courier, pending_cod: pendingCod.s, pending_cod_orders: pendingCod.n, factory_owed: factory, daily_pace: Math.round(pace), horizons };
}));

// ---------------- Targets ----------------
async function targetProgress(month) {
  const t = await db.one('select * from targets where month = $1', [month]);
  const { from, to } = monthRange(month);
  const today = cairoDate();
  const end = to < today ? to : today;
  const elapsed = from > today ? 0 : Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000) + 1;
  const days = daysIn(month);
  const p = from > today ? null : await pnl(from, end);
  const ad = (await db.one('select coalesce(sum(spend),0)::bigint s from ad_insights where date between $1 and $2', [from, end])).s;
  const actual = { revenue: p?.revenue || 0, orders: p?.orders || 0, net_profit: p?.net_profit || 0, ad_spend: ad };
  const project = (x) => (elapsed ? Math.round((x / elapsed) * days) : 0);
  const metrics = ['revenue', 'orders', 'net_profit', 'ad_spend'].map((k) => ({
    key: k, target: t?.[k] ?? null, actual: actual[k], projected: project(actual[k]),
    progress: t?.[k] ? actual[k] / t[k] : null, on_track: t?.[k] == null ? null : k === 'ad_spend' ? project(actual[k]) <= t[k] : project(actual[k]) >= t[k],
  }));
  return { month, days, elapsed, set: !!t, metrics };
}
r.get('/targets', need('reports:read'), h(async (req) => {
  const month = req.query.month && MONTH_RE.test(req.query.month) ? req.query.month : cairoDate().slice(0, 7);
  return targetProgress(month);
}));
r.put('/targets/:month', need('settings:manage'), h(async (req) => {
  const month = req.params.month;
  if (!MONTH_RE.test(month)) throw bad('Month must be YYYY-MM');
  const b = req.body;
  const row = [v.money(b, 'revenue', { allowZero: true }), v.int(b, 'orders', { min: 0 }), v.money(b, 'net_profit', { positive: false }), v.money(b, 'ad_spend', { allowZero: true })];
  await db.query(`insert into targets(month, revenue, orders, net_profit, ad_spend, updated_at) values ($1,$2,$3,$4,$5, now())
    on conflict (month) do update set revenue = excluded.revenue, orders = excluded.orders, net_profit = excluded.net_profit, ad_spend = excluded.ad_spend, updated_at = now()`, [month, ...row]);
  await audit(req, 'set_target', 'target', month, b);
  return targetProgress(month);
}));

// ---------------- Daily summary (for sharing on WhatsApp) ----------------
const egp = (p) => `${Math.round(p / 100).toLocaleString('en-US')} EGP`;
r.get('/digest', need('dashboard:read'), h(async (req) => {
  const date = v.date(req.query, 'date') || addDays(cairoDate(), -1);
  const p = await pnl(date, date);
  const ad = (await db.one('select coalesce(sum(spend),0)::bigint s from ad_insights where date = $1', [date])).s;
  const top = await db.rows(`select i.title, sum(i.quantity - i.refunded_quantity)::int units from order_items i join orders o on o.id = i.order_id
    where o.local_date = $1 and ${sqlSale('o')} group by i.title order by units desc limit 3`, [date]);
  const unfulfilled = (await db.one(`select count(*)::int n from orders where ${sqlValid('orders')} and coalesce(fulfillment_status,'unfulfilled') = 'unfulfilled'`)).n;
  const pending = can(req.user, 'expenses:approve') ? (await db.one("select count(distinct coalesce(group_id, id::text))::int n from transactions where status = 'pending' and deleted_at is null")).n : 0;
  const low = (await suppliesStatus()).filter((s) => s.low && s.active).map((s) => s.name);
  const showProfit = can(req.user, 'reports:read');
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const lines = [`IVY · ${day}`, `Orders: ${p.orders}`, `Sales: ${egp(p.revenue)}`];
  if (showProfit) lines.push(`Net profit: ${egp(p.net_profit)}`);
  if (ad) lines.push(`Ad spend: ${egp(ad)}${p.revenue ? ` (MER ${(p.revenue / ad).toFixed(1)}x)` : ''}`);
  if (top.length) lines.push(`Top: ${top.map((t) => `${t.title} ×${t.units}`).join(', ')}`);
  lines.push(`Waiting to ship: ${unfulfilled}`);
  if (pending) lines.push(`Expenses to approve: ${pending}`);
  if (low.length) lines.push(`Supplies low: ${low.join(', ')}`);
  return { date, orders: p.orders, revenue: p.revenue, net_profit: showProfit ? p.net_profit : null, ad_spend: ad, top, unfulfilled, pending, low_supplies: low, text: lines.join('\n') };
}));

// ---------------- Customer detail ----------------
const keyWhere = "coalesce(o.customer_id, 'guest:' || coalesce(o.customer_name, o.name)) = $1";
r.get('/customers/:key', need('orders:read'), h(async (req) => {
  const key = req.params.key;
  const orders = await db.rows(`select o.id, o.name, o.local_date, o.total, o.refunded, o.financial_status, o.fulfillment_status, o.cancelled_at, o.governorate, o.city, o.discount_codes, o.test, o.excluded,
      (select coalesce(sum(quantity),0)::int from order_items i where i.order_id = o.id) units from orders o where ${keyWhere} order by o.created_at desc`, [key]);
  if (!orders.length) throw notFound('Customer not found');
  const c = key.startsWith('guest:') ? null : await db.one('select * from customers where id = $1', [key]);
  const items = await db.rows(`select i.title, i.variant_title, sum(i.quantity)::int units from order_items i join orders o on o.id = i.order_id where ${keyWhere} group by 1, 2 order by units desc limit 10`, [key]);
  const note = await db.one('select * from customer_notes where customer_key = $1', [key]);
  const counted = orders.filter((o) => countsInAnalytics(o));
  const ships = await db.rows(`select s.status from courier_shipments s join orders o on o.id = s.order_id where ${keyWhere}`, [key]);
  const phone = c?.phone || null;
  const digits = phone ? phone.replace(/\D/g, '').replace(/^0/, '20') : null;
  return {
    key, name: c?.name || orders[0].customer_name || 'Guest', email: c?.email || null, phone, whatsapp: digits ? `https://wa.me/${digits}` : null,
    governorate: c?.governorate || orders[0].governorate, city: c?.city || orders[0].city,
    stats: { orders: counted.length, spent: counted.reduce((s, o) => s + o.total - o.refunded, 0), cancelled: orders.filter((o) => o.cancelled_at).length,
      refunded: orders.filter((o) => o.refunded > 0).length, returned_shipments: ships.filter((s) => s.status === 'returned').length,
      first_order: orders.at(-1).local_date, last_order: orders[0].local_date, aov: counted.length ? Math.round(counted.reduce((s, o) => s + o.total - o.refunded, 0) / counted.length) : 0 },
    orders, items, note: note ? { note: note.note, tags: note.tags, blocked: note.blocked, updated_at: note.updated_at } : { note: null, tags: [], blocked: false },
  };
}));
r.patch('/customers/:key', need('orders:write'), h(async (req) => {
  const key = req.params.key;
  const exists = await db.one(`select 1 from orders o where ${keyWhere} limit 1`, [key]);
  if (!exists) throw notFound('Customer not found');
  const cur = await db.one('select * from customer_notes where customer_key = $1', [key]);
  const tags = Array.isArray(req.body.tags) ? [...new Set(req.body.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))].slice(0, 10) : cur?.tags || [];
  const note = req.body.note === undefined ? cur?.note ?? null : v.str(req.body, 'note', { max: 2000 });
  const blocked = v.bool(req.body, 'blocked', cur?.blocked || false);
  await db.query(`insert into customer_notes(customer_key, note, tags, blocked, updated_by, updated_at) values ($1,$2,$3,$4,$5, now())
    on conflict (customer_key) do update set note = excluded.note, tags = excluded.tags, blocked = excluded.blocked, updated_by = excluded.updated_by, updated_at = now()`, [key, note, tags, blocked, req.user.id]);
  await audit(req, blocked && !cur?.blocked ? 'block' : 'update', 'customer', key, { note, tags, blocked });
  return { note, tags, blocked };
}));

// ---------------- Search ----------------
r.get('/search', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return { results: [] };
  const like = `%${q}%`;
  const out = [];
  if (can(req.user, 'orders:read')) {
    for (const o of await db.rows("select id, name, customer_name, local_date, total from orders where name ilike $1 or customer_name ilike $1 or replace(name, '#', '') = $2 order by created_at desc limit 6", [like, q.replace('#', '')])) {
      out.push({ type: 'order', id: o.id, title: `${o.name} · ${o.customer_name || 'Guest'}`, sub: o.local_date, amount: o.total, link: `orders/${encodeURIComponent(o.id)}` });
    }
    for (const c of await db.rows(`select coalesce(o.customer_id, 'guest:' || coalesce(o.customer_name, o.name)) k, max(o.customer_name) name, count(*)::int n, max(c.phone) phone from orders o
      left join customers c on c.id = o.customer_id where o.customer_name ilike $1 or c.phone ilike $1 or c.email ilike $1 group by 1 order by n desc limit 5`, [like])) {
      out.push({ type: 'customer', id: c.k, title: c.name || 'Guest', sub: `${c.n} order${c.n > 1 ? 's' : ''}${c.phone ? ` · ${c.phone}` : ''}`, link: `customers/${encodeURIComponent(c.k)}` });
    }
  }
  if (can(req.user, 'products:read')) {
    for (const p of await db.rows('select distinct p.id, p.title from products p left join variants v on v.product_id = p.id where p.title ilike $1 or v.sku ilike $1 order by p.title limit 5', [like])) {
      out.push({ type: 'product', id: p.id, title: p.title, link: 'products' });
    }
  }
  const kinds = ['expense', 'income', 'sale', 'capital_in', 'withdrawal', 'settlement', 'transfer'].filter((k) => can(req.user, k === 'expense' ? 'expenses:read' : 'money:read'));
  if (kinds.length) {
    // Rows recorded together (a split expense, an even-up round) show as one result with their total.
    for (const t of await db.rows(`select min(t.id) as id, min(t.kind) as kind, min(t.date) as date, sum(t.amount)::bigint as amount, min(t.description) as description
      from transactions t left join vendors vn on vn.id = t.vendor_id
      where t.deleted_at is null and t.kind = any($2) and (t.description ilike $1 or t.reference ilike $1 or vn.name ilike $1 or t.notes ilike $1)
      group by coalesce(t.group_id, t.id::text) order by 3 desc limit 6`, [like, kinds])) {
      out.push({ type: t.kind === 'expense' ? 'expense' : 'money', id: t.id, title: t.description || t.kind, sub: t.date, amount: t.amount, link: t.kind === 'expense' ? `expenses?q=${encodeURIComponent(q)}` : 'accounts' });
    }
  }
  return { results: out };
}));

export default r;
