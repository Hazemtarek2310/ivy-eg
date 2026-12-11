import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, range, HttpError } from '../http.js';
import { can } from '../auth.js';
import { cairoDate, profitAndLoss, countsAsSale, countsInRevenue, accountBalances, monthRange, monthOf } from '../money.js';
import { getSetting, setSetting } from '../settings.js';
import { costContext, lineCost, displayCost, missingCostProducts, monthSpan, SWITCH_KEY } from '../costs.js';
import { catalog } from '../pieces.js';
import { assertOpen, assertNotBeforeClose, lockedMonths } from '../locks.js';
import { PURPOSES, GIFT_PURPOSES, PURPOSE_LABELS, sqlValid, sqlSale, sqlGift } from '../purpose.js';
import { creatorTotals } from '../creators.js';
import { stuckWithCourier } from '../shipments.js';
import { recomputeProductCosts } from '../roundcost.js';
import { orderMoneySettings } from '../ordermoney.js';

const r = Router();

// Packs have no stock of their own: they are made from the single designs, which are the real stock.
// - Build-your-own packs: Shopify counts the pack product down on every order (into minus numbers).
// - Ready-made packs (e.g. "Essential Basics - Pack of 2"): any Shopify number for them is the same boxers again.
// So pack products are left out of stock totals, stock value and low-stock alerts.
// Build-your-own = pieces arrive as "Item N" properties, or one Default Title variant (same rule as the Packs page).
const PACK_RE = /\bpacks?\b|bundle|set of|\bduo\b|\btrio\b/i;
/** Map of product id -> 'byo' | 'fixed' for every pack product. */
async function packProducts() {
  const byo = await byoPackIds();
  const out = new Map([...byo].map((id) => [id, 'byo']));
  const all = await db.rows('select p.id, p.title, exists (select 1 from pack_components c where c.pack_product_id = p.id) as has_contents from products p');
  for (const p of all) if (!out.has(p.id) && (p.has_contents || PACK_RE.test(p.title))) out.set(p.id, 'fixed');
  return out;
}
async function byoPackIds() {
  const rows = await db.rows(`select distinct product_id from order_items where product_id is not null and properties is not null
    and exists (select 1 from jsonb_object_keys(properties) k where k ~* '^item\\s*[0-9]+$')`);
  const ids = new Set(rows.map((x) => x.product_id));
  const single = await db.rows(`select p.id, p.title from products p join variants v on v.product_id = p.id group by p.id, p.title
    having count(*) = 1 and bool_and(coalesce(v.title, '') ~* 'default')`);
  for (const p of single) if (PACK_RE.test(p.title)) ids.add(p.id);
  return ids;
}

const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

/** The pack catalog and switch date, loaded once; pass it to pnl() in a loop so a year is not one load per month. */
export async function packContext() {
  return { catalog: await catalog(), switchDate: await getSetting(SWITCH_KEY, null) };
}

async function loadPnlInputs(from, to, pre = null) {
  const [shipments, orders, items, costs, transactions, categories, cat, switchDate] = await Promise.all([
    db.rows('select s.order_id, s.statement_id, s.fee, s.return_fee, st.statement_date from courier_shipments s join courier_statements st on st.id = s.statement_id where st.statement_date between $1 and $2', [from, to]),
    db.rows('select * from orders where local_date between $1 and $2', [from, to]),
    db.rows('select i.* from order_items i join orders o on o.id = i.order_id where o.local_date between $1 and $2', [from, to]),
    db.rows('select product_id, effective_from, unit_cost, source, created_at from product_costs'),
    db.rows("select * from transactions where deleted_at is null and kind = 'expense' and date between $1 and $2", [from, to]),
    db.rows('select * from categories'),
    pre ? pre.catalog : catalog(),
    pre ? pre.switchDate : getSetting(SWITCH_KEY, null),
  ]);
  // Gift orders that in-range shipments point to are needed to know their purpose, even when they were dated outside the range.
  const inRange = new Set(orders.map((o) => o.id));
  const outside = [...new Set(shipments.map((s) => s.order_id).filter((id) => id && !inRange.has(id)))];
  const giftsOutside = outside.length ? await db.rows('select * from orders where id = any($1::text[]) and purpose = any($2::text[])', [outside, GIFT_PURPOSES]) : [];
  return { orders: [...orders, ...giftsOutside], items, costs, transactions, categories, shipments, from, to, ctx: costContext({ costs, catalog: cat, switchDate }) };
}
export async function pnl(from, to, pre = null) { return profitAndLoss(await loadPnlInputs(from, to, pre)); }

// ---------------- Dashboard ----------------
r.get('/dashboard', need('dashboard:read'), h(async (req) => {
  const today = cairoDate();
  const { from, to } = range(req, today);
  const len = daysBetween(from, to) + 1;
  const prevTo = addDays(from, -1), prevFrom = addDays(prevTo, -(len - 1));
  const pre = await packContext();
  const inputs = await loadPnlInputs(from, to, pre);
  const [cur, prev] = [profitAndLoss(inputs), await pnl(prevFrom, prevTo, pre)];

  // Daily series
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ date: d, revenue: 0, orders: 0, expenses: 0, ad_spend: 0 });
  const byDay = new Map(days.map((d) => [d.date, d]));
  const counted = inputs.orders.filter(countsAsSale);
  for (const o of inputs.orders.filter(countsInRevenue)) { const d = byDay.get(o.local_date); if (d) { d.revenue += o.subtotal - o.discounts - o.refunded + o.shipping; if (countsAsSale(o)) d.orders += 1; } }
  const catBy = new Map(inputs.categories.map((c) => [c.id, c]));
  for (const t of inputs.transactions) {
    if (t.status !== 'approved') continue;
    const d = byDay.get(t.date); if (!d) continue;
    const type = catBy.get(t.category_id)?.pnl_type;
    if (type !== 'excluded') d.expenses += t.amount;
  }
  for (const a of await db.rows('select date, sum(spend)::bigint s from ad_insights where date between $1 and $2 group by date', [from, to])) { const d = byDay.get(a.date); if (d) d.ad_spend = a.s; }

  // Top products & governorates
  const ordersById = new Map(counted.map((o) => [o.id, o]));
  const prod = new Map();
  for (const i of inputs.items) {
    if (!ordersById.has(i.order_id)) continue;
    const units = i.quantity - i.refunded_quantity; if (units <= 0) continue;
    const k = i.product_id || i.title;
    const p = prod.get(k) || { product_id: i.product_id, title: i.title, units: 0, revenue: 0 };
    p.units += units; p.revenue += units * i.price - i.discount; prod.set(k, p);
  }
  const gov = new Map();
  for (const o of counted) { const k = o.governorate || 'Unknown'; const g = gov.get(k) || { governorate: k, orders: 0, revenue: 0 }; g.orders++; g.revenue += o.total - o.refunded; gov.set(k, g); }

  // Status & alerts
  const unfulfilled = (await db.one(`select count(*)::int n from orders where ${sqlValid('orders')} and coalesce(fulfillment_status,'unfulfilled') in ('unfulfilled','partially_fulfilled','partial')`)).n;
  // Orders the automatic rule suggested and nobody has checked yet (all time, open months only: a closed month cannot be changed).
  const toClassify = (await db.one(`select count(*)::int n from orders o where o.purpose_source = 'auto' and ${sqlValid('o')} and to_char(o.local_date, 'YYYY-MM') <> all($1::text[])`, [[...(await lockedMonths())]])).n;
  const stuckCourier = await stuckWithCourier(today);
  const lowStock = await getSetting('low_stock_threshold', 5);
  const alerts = [];
  const packs = await packProducts();
  const low = (await db.rows("select p.id, p.title, v.title as variant, v.inventory from variants v join products p on p.id = v.product_id where p.status = 'active' and v.inventory is not null and v.inventory <= $1 order by v.inventory limit 40", [lowStock]))
    .filter((x) => !packs.has(x.id)).slice(0, 20);
  if (low.length) alerts.push({ level: 'warn', type: 'stock', text: `${low.length} variant${low.length > 1 ? 's are' : ' is'} low on stock`, items: low.map((x) => `${x.title} ${x.variant}: ${x.inventory}`), link: 'products' });
  if (can(req.user, 'expenses:approve')) {
    const pend = (await db.one("select count(distinct coalesce(group_id, id::text))::int n, coalesce(sum(amount),0)::bigint s from transactions where status = 'pending' and deleted_at is null"));
    if (pend.n) alerts.push({ level: 'info', type: 'approval', text: `${pend.n} expense${pend.n > 1 ? 's' : ''} waiting for approval`, amount: pend.s, link: 'expenses' });
  }
  const missingUnits = cur.cogs_missing_units + cur.gifts_missing_units;
  if (missingUnits) alerts.push({ level: 'warn', type: 'costs', text: `${missingUnits} items sold or gifted have no product cost yet, so profit is overstated`, link: 'products' });
  const month = monthRange(today.slice(0, 7));
  const over = await db.rows(`select c.name, c.monthly_budget, coalesce(sum(t.amount),0)::bigint spent from categories c
    left join transactions t on t.category_id = c.id and t.kind = 'expense' and t.deleted_at is null and t.status = 'approved' and t.date between $1 and $2
    where c.monthly_budget is not null group by c.id having coalesce(sum(t.amount),0) > c.monthly_budget`, [month.from, month.to]);
  for (const o of over) alerts.push({ level: 'danger', type: 'budget', text: `${o.name} is over this month's budget`, amount: o.spent - o.monthly_budget, link: 'expenses' });
  const unfulfilledOld = (await db.one(`select count(*)::int n from orders where ${sqlValid('orders')} and coalesce(fulfillment_status,'unfulfilled') = 'unfulfilled' and local_date <= $1`, [addDays(today, -3)])).n;
  if (unfulfilledOld) alerts.push({ level: 'danger', type: 'orders', text: `${unfulfilledOld} order${unfulfilledOld > 1 ? 's have' : ' has'} been unfulfilled for 3+ days`, link: 'orders' });

  const { suppliesStatus } = await import('./books.js');
  const lowSup = (await suppliesStatus(today)).filter((s) => s.active && s.low);
  if (lowSup.length) alerts.push({ level: 'warn', type: 'supplies', text: `${lowSup.length} suppl${lowSup.length > 1 ? 'ies are' : 'y is'} running low`, items: lowSup.map((s) => `${s.name}: about ${s.estimated} ${s.unit} left`), link: 'products/supplies' });
  if (can(req.user, 'backup:manage')) {
    const last = await getSetting('last_backup_at', null);
    const hasData = (await db.one('select count(*)::int n from transactions')).n > 0;
    if (hasData && (!last || Date.now() - Date.parse(last) > 7 * 86400_000)) alerts.push({ level: 'info', type: 'backup', text: last ? 'Your last backup is more than a week old' : 'You have not downloaded a backup yet', link: 'settings/backup' });
  }
  const prevMonth = monthRange(addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7));
  if (can(req.user, 'books:close') && Number(today.slice(8)) >= 5 && !(await lockedMonths()).has(prevMonth.from.slice(0, 7)) && (await db.one('select count(*)::int n from transactions where date between $1 and $2', [prevMonth.from, prevMonth.to])).n) {
    alerts.push({ level: 'info', type: 'close', text: `${new Date(`${prevMonth.from}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })} is not closed yet`, link: 'reports/close' });
  }
  // Shopify connection alerts
  const openAb = (await db.one(`select count(*)::int n, coalesce(sum(total),0)::bigint s from abandoned_checkouts where completed_at is null and contacted_at is null and created_at >= now() - interval '48 hours'`));
  if (openAb.n) alerts.push({ level: 'info', type: 'abandoned', text: `${openAb.n} checkout${openAb.n > 1 ? 's' : ''} abandoned in the last 2 days`, amount: openAb.s, link: 'orders/abandoned' });
  const noContents = await db.rows(`select p.title from products p where p.status = 'active' and p.title ~* '(pack of|duo|trio)' and not exists (select 1 from pack_components c where c.pack_product_id = p.id)
    and not exists (select 1 from order_items i where i.product_id = p.id and i.properties ?| array['Item 1','Item1'])`);
  if (noContents.length) alerts.push({ level: 'warn', type: 'packs', text: `${noContents.length} fixed pack${noContents.length > 1 ? 's have' : ' has'} no contents set, so their sizes are not counted`, items: noContents.map((x) => x.title), link: 'products/packs' });
  let cash = null;
  if (can(req.user, 'money:read')) {
    const accts = accountBalances(await db.rows('select * from accounts where active'), await db.rows('select * from transactions where deleted_at is null'));
    cash = { total: accts.reduce((s, a) => s + a.balance, 0), accounts: accts.map(({ id, name, kind, balance }) => ({ id, name, kind, balance })) };
  }
  const sample = (await db.one("select count(*)::int n from orders where source = 'sample'")).n > 0;
  // Automatic order money status for the Overview line: on/off, the Cairo day it was switched on, the last run that worked.
  const om = await orderMoneySettings();
  const lastRun = await db.one("select started_at from sync_runs where integration = 'order_money' and ok order by started_at desc limit 1");
  const order_money = { on: !!om.on, from: om.from ? cairoDate(om.from) : null, last_run_at: lastRun?.started_at ?? null };
  return {
    from, to, prev: { from: prevFrom, to: prevTo }, kpis: cur, prev_kpis: prev, days, order_money,
    top_products: [...prod.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 8),
    governorates: [...gov.values()].sort((a, b) => b.orders - a.orders),
    unfulfilled, to_classify: toClassify, stuck_with_courier: stuckCourier, alerts, cash, sample,
  };
}));

// ---------------- Orders ----------------
r.get('/orders', need('orders:read'), h(async (req) => {
  const where = ['true'], p = [];
  const add = (sql, val) => { p.push(val); where.push(sql.replaceAll('?', `$${p.length}`)); };
  if (req.query.from) add('o.local_date >= ?', req.query.from);
  if (req.query.to) add('o.local_date <= ?', req.query.to);
  if (req.query.status === 'unfulfilled') where.push("coalesce(o.fulfillment_status,'unfulfilled') = 'unfulfilled' and o.cancelled_at is null");
  if (req.query.status === 'cancelled') where.push('o.cancelled_at is not null');
  if (req.query.status === 'refunded') where.push('o.refunded > 0');
  if (req.query.status === 'excluded') where.push('(o.test or o.excluded)');
  if (req.query.status === 'gifts') where.push(`o.purpose in (${GIFT_PURPOSES.map((p) => `'${p}'`).join(', ')})`);
  if (req.query.status === 'friends_family') where.push("o.purpose = 'friends_family'");
  if (req.query.status === 'to_classify') {
    // Same rule as the dashboard count: automatic suggestions in open months, orders that really happened.
    where.push("o.purpose_source = 'auto'", sqlValid('o'));
    add("to_char(o.local_date, 'YYYY-MM') <> all(?::text[])", [...(await lockedMonths())]);
  }
  if (req.query.governorate) add('o.governorate = ?', req.query.governorate);
  if (req.query.q) add("(o.name || ' ' || coalesce(o.customer_name,'') || ' ' || coalesce(o.city,'')) ilike ?", `%${req.query.q}%`);
  const orders = await db.rows(`select o.*, (select coalesce(sum(quantity),0)::int from order_items i where i.order_id = o.id) as units,
      coalesce((select n.blocked from customer_notes n where n.customer_key = coalesce(o.customer_id, 'guest:' || coalesce(o.customer_name, o.name))), false) as customer_blocked
    from orders o where ${where.join(' and ')} order by o.created_at desc limit 1000`, p);
  const showCost = can(req.user, 'costs:read');
  if (showCost && orders.length) {
    const ids = orders.map((o) => o.id);
    const [items, costs, cat, switchDate] = await Promise.all([db.rows('select * from order_items where order_id = any($1)', [ids]), db.rows('select product_id, effective_from, unit_cost, source, created_at from product_costs'), catalog(), getSetting(SWITCH_KEY, null)]);
    const cx = costContext({ costs, catalog: cat, switchDate });
    const byO = new Map(); for (const i of items) { if (!byO.has(i.order_id)) byO.set(i.order_id, []); byO.get(i.order_id).push(i); }
    for (const o of orders) {
      let cogs = 0, missing = false;
      for (const i of byO.get(o.id) || []) { const lc = lineCost(i, o.local_date, cx); cogs += lc.cost; if (lc.missingUnits > 0) missing = true; }
      o.cogs = cogs; o.cogs_missing = missing; o.gross_profit = o.subtotal - o.discounts - o.refunded + o.shipping - cogs;
    }
  }
  return { orders };
}));

r.get('/orders/:id', need('orders:read'), h(async (req) => {
  const o = await db.one('select * from orders where id = $1', [req.params.id]);
  if (!o) throw notFound('Order not found');
  return { order: o, items: await db.rows('select * from order_items where order_id = $1', [o.id]) };
}));

r.patch('/orders/:id', need('orders:write'), h(async (req) => {
  const cur = await db.one('select local_date from orders where id = $1', [req.params.id]);
  if (!cur) throw notFound('Order not found');
  await assertOpen(cur.local_date);
  // Only the keys sent are changed.
  const b = req.body, sets = [], p = [req.params.id];
  const set = (sql, val) => { p.push(val); sets.push(sql.replace('?', `$${p.length}`)); };
  if (b.excluded !== undefined) { set('excluded = ?', v.bool(b, 'excluded')); set('exclude_reason = ?', v.str(b, 'exclude_reason')); }
  if (b.purpose !== undefined) { set('purpose = ?', v.oneOf(b, 'purpose', PURPOSES, { required: true })); sets.push("purpose_source = 'manual'"); }
  if (b.influencer_id !== undefined) {
    // Linking a creator is marketing work, so it also needs marketing:write (checked before anything is written).
    if (!can(req.user, 'marketing:write')) throw new HttpError(403, 'Your role cannot link creators');
    const id = v.int(b, 'influencer_id');
    if (id != null && !(await db.one('select id from influencers where id = $1', [id]))) throw bad('Creator not found');
    set('influencer_id = ?', id);
  }
  const cols = 'id, excluded, exclude_reason, purpose, purpose_source, influencer_id';
  const o = await db.one(sets.length ? `update orders set ${sets.join(', ')} where id = $1 returning ${cols}` : `select ${cols} from orders where id = $1`, p);
  if (!o) throw notFound('Order not found');
  await audit(req, b.excluded !== undefined ? (o.excluded ? 'exclude' : 'include') : 'update', 'order', req.params.id, b);
  return o;
}));

// ---------------- Products, stock & costs ----------------
r.get('/products', need('products:read'), h(async (req) => {
  const today = cairoDate();
  const since = addDays(today, -29);
  const [products, variants, costs, sold, components, switchDate] = await Promise.all([
    db.rows('select * from products order by title'),
    db.rows('select * from variants order by title'),
    db.rows('select * from product_costs order by effective_from'),
    db.rows(`select i.product_id, sum(i.quantity - i.refunded_quantity)::int units from order_items i join orders o on o.id = i.order_id
      where o.local_date >= $1 and ${sqlValid('o')} group by i.product_id`, [since]),
    db.rows('select * from pack_components'),
    getSetting(SWITCH_KEY, null),
  ]);
  const soldBy = new Map(sold.map((s) => [s.product_id, s.units]));
  const showCost = can(req.user, 'costs:read');
  const packs = await packProducts();
  const cx = costContext({ costs, switchDate });
  return {
    products: products.map((p) => {
      const pack = packs.get(p.id) || null; // 'byo' | 'fixed' | null
      const vs = variants.filter((x) => x.product_id === p.id).map((x) => (pack ? { ...x, shopify_inventory: x.inventory, inventory: null } : x));
      const stock = !pack && vs.some((x) => x.inventory != null) ? vs.reduce((s, x) => s + (x.inventory || 0), 0) : null;
      const units30 = soldBy.get(p.id) || 0;
      const hist = costs.filter((c) => c.product_id === p.id);
      const dc = showCost ? displayCost({ productId: p.id, pack, components: components.filter((c) => c.pack_product_id === p.id), ctx: cx, date: today }) : null;
      const unit_cost = dc?.unit_cost;
      const price = vs.length ? Math.max(...vs.map((x) => x.price)) : 0;
      return {
        ...p, pack, byo_pack: pack === 'byo', variants: vs, stock, units_30d: units30, days_of_stock: stock != null && units30 ? Math.round(stock / (units30 / 30)) : null, price,
        ...(showCost ? { unit_cost, ...(dc.cost_note ? { cost_note: dc.cost_note } : {}), cost_history: hist, margin: unit_cost != null && price ? (price - unit_cost) / price : null, stock_value: unit_cost != null && stock != null ? unit_cost * stock : null } : {}),
      };
    }),
  };
}));

r.post('/products', need('products:write'), h(async (req) => {
  const title = v.str(req.body, 'title', { required: true, max: 200 });
  const id = `manual:${Date.now()}`;
  await db.query("insert into products(id, title, status, source) values ($1,$2,'active','manual')", [id, title]);
  const price = v.money(req.body, 'price', { allowZero: true }) ?? 0;
  await db.query("insert into variants(id, product_id, title, price, inventory, source) values ($1,$2,'Default',$3,$4,'manual')", [`${id}:v`, id, price, v.int(req.body, 'inventory')]);
  await audit(req, 'create', 'product', id, { title });
  return { id };
}));

// Products sold or gifted in the last 365 days that have no cost on the order date (the warning on Products & stock).
r.get('/products/missing-costs', need('costs:read'), h(async () => {
  const since = addDays(cairoDate(), -365);
  const [lines, costs, products, cat, switchDate] = await Promise.all([
    db.rows(`select i.*, o.local_date, o.purpose = any($2::text[]) gift
      from order_items i join orders o on o.id = i.order_id where o.local_date >= $1 and ${sqlValid('o')}`, [since, GIFT_PURPOSES]),
    db.rows('select product_id, effective_from, unit_cost, source, created_at from product_costs'),
    db.rows('select id, title from products'),
    catalog(),
    getSetting(SWITCH_KEY, null),
  ]);
  const titles = new Map(products.map((p) => [p.id, p.title]));
  const ctx = costContext({ costs, catalog: cat, switchDate });
  return { products: missingCostProducts(lines.map((l) => ({ ...l, title: titles.get(l.product_id) ?? l.title })), costs, ctx) };
}));

r.post('/products/:id/costs', need('costs:write'), h(async (req) => {
  const p = await db.one('select id from products where id = $1', [req.params.id]);
  if (!p) throw notFound('Product not found');
  const effective_from = v.date(req.body, 'effective_from', { required: true });
  await assertNotBeforeClose(effective_from, 'A product cost');
  let breakdown = null, unit_cost = null;
  if (req.body.breakdown && typeof req.body.breakdown === 'object') {
    breakdown = {};
    for (const [k, val] of Object.entries(req.body.breakdown)) { if (val === '' || val == null) continue; breakdown[String(k).slice(0, 40)] = v.money({ x: val }, 'x', { allowZero: true }); }
    unit_cost = Object.values(breakdown).reduce((s, x) => s + x, 0);
  } else unit_cost = v.money(req.body, 'unit_cost', { required: true, allowZero: true });
  // A typed cost moves the averages of the rounds after it (spec A5), so the round rows are recomputed in the same transaction.
  const row = await db.tx(async (t) => {
    const x = (await t.query(`insert into product_costs(product_id, effective_from, unit_cost, breakdown, note, source) values ($1,$2,$3,$4,$5,'manual')
      on conflict (product_id, effective_from, source) do update set unit_cost = excluded.unit_cost, breakdown = excluded.breakdown, note = excluded.note returning *`,
    [p.id, effective_from, unit_cost, breakdown ? JSON.stringify(breakdown) : null, v.str(req.body, 'note')])).rows[0];
    await recomputeProductCosts(t, [p.id], effective_from);
    return x;
  });
  await audit(req, 'set_cost', 'product', p.id, row);
  return row;
}));

r.delete('/product-costs/:id', need('costs:write'), h(async (req) => {
  const c = await db.one('select product_id, effective_from, source from product_costs where id = $1', [req.params.id]);
  if (c?.source === 'batch') throw bad('This cost comes from a production round. Un-receive the round to remove it.');
  if (c) await assertNotBeforeClose(c.effective_from, 'Removing this cost');
  await db.tx(async (t) => {
    await t.query('delete from product_costs where id = $1', [req.params.id]);
    if (c) await recomputeProductCosts(t, [c.product_id], c.effective_from);
  });
  await audit(req, 'delete', 'product_cost', req.params.id);
  return { ok: true };
}));

r.patch('/variants/:id', need('products:write'), h(async (req) => {
  const x = await db.one("update variants set inventory = $1 where id = $2 and source <> 'shopify' returning *", [v.int(req.body, 'inventory', { required: true, min: 0 }), req.params.id]);
  if (!x) throw bad('Shopify stock is changed in Shopify; it syncs here automatically');
  await audit(req, 'stock', 'variant', x.id, req.body);
  return x;
}));

// ---------------- Customers ----------------
r.get('/customers', need('orders:read'), h(async () => {
  const rows = await db.rows(`select coalesce(o.customer_id, 'guest:' || coalesce(o.customer_name,o.name)) as id, max(o.customer_name) as name, max(o.governorate) as governorate, max(o.city) as city,
      count(*) filter (where ${sqlSale('o')})::int as orders,
      count(*) filter (where o.purpose = 'sale' and o.cancelled_at is not null)::int as cancelled,
      count(*) filter (where o.purpose = 'sale' and o.refunded > 0)::int as refunded,
      coalesce(sum(o.total - o.refunded) filter (where ${sqlSale('o')}),0)::bigint as spent,
      min(o.local_date) filter (where o.purpose = 'sale') as first_order, max(o.local_date) filter (where o.purpose = 'sale') as last_order
    from orders o group by 1 having count(*) filter (where o.purpose = 'sale') > 0 order by spent desc`);
  const repeat = rows.filter((x) => x.orders > 1).length;
  const notes = new Map((await db.rows('select customer_key, blocked, tags, note is not null and note <> \'\' as has_note from customer_notes')).map((n) => [n.customer_key, n]));
  return { customers: rows.map((c) => { const n = notes.get(c.id); return { ...c, risk: c.cancelled + c.refunded >= 2, blocked: !!n?.blocked, tags: n?.tags || [], has_note: !!n?.has_note }; }), summary: { total: rows.length, repeat, repeat_rate: rows.length ? repeat / rows.length : 0, avg_ltv: rows.length ? Math.round(rows.reduce((s, x) => s + x.spent, 0) / rows.length) : 0 } };
}));

// ---------------- Reports ----------------
r.get('/reports/pnl', need('reports:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  return { from, to, pnl: await pnl(from, to) };
}));

r.get('/reports/monthly', need('reports:read'), h(async (req) => {
  const year = Number(req.query.year) || Number(cairoDate().slice(0, 4));
  const months = [];
  const pre = await packContext();
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    const { from, to } = monthRange(key);
    months.push({ month: key, ...(await pnl(from, to, pre)) });
  }
  return { year, months };
}));

const csvCell = (x) => { if (x == null) return ''; const s = String(x); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const egp = (p) => (p == null ? '' : (p / 100).toFixed(2));
function sendCsv(res, name, header, rows) {
  // ?format=json returns the same table for the PDF version of the export (built in the browser with the IVY logo).
  if (res.locals.asJson) return res.json({ name: name.replace(/\.csv$/, ''), headers: header, rows: rows.map((r) => r.map((x) => (x == null ? '' : String(x)))) });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.end('﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n'));
}

r.get('/export/:type', h(async (req, res) => {
  const { from, to } = range(req, cairoDate());
  res.locals.asJson = req.query.format === 'json';
  const t = req.params.type;
  if (t === 'transactions') {
    if (!can(req.user, 'money:read')) return res.status(403).json({ error: 'Your role cannot export this' });
    const rows = await db.rows(`select t.*, c.name cat, a.name acc, ta.name to_acc, p.name partner, tp.name to_partner, vn.name vendor from transactions t
      left join categories c on c.id=t.category_id left join accounts a on a.id=t.account_id left join accounts ta on ta.id=t.to_account_id
      left join partners p on p.id=t.partner_id left join partners tp on tp.id=t.to_partner_id left join vendors vn on vn.id=t.vendor_id
      where t.deleted_at is null and t.date between $1 and $2 order by t.date, t.id`, [from, to]);
    return sendCsv(res, `ivy-transactions-${from}-${to}.csv`, ['Date', 'Type', 'Subtype', 'Amount (EGP)', 'Description', 'Category', 'Vendor', 'From account', 'To account', 'Partner', 'To partner', 'Status', 'Reference', 'Notes'],
      rows.map((x) => [x.date, x.kind, x.subtype, egp(x.amount), x.description, x.cat, x.vendor, x.acc, x.to_acc, x.partner, x.to_partner, x.status, x.reference, x.notes]));
  }
  if (t === 'orders') {
    if (!can(req.user, 'orders:read')) return res.status(403).json({ error: 'Your role cannot export this' });
    const rows = await db.rows('select * from orders where local_date between $1 and $2 order by created_at', [from, to]);
    return sendCsv(res, `ivy-orders-${from}-${to}.csv`, ['Order', 'Date', 'Customer', 'Governorate', 'City', 'Subtotal', 'Discounts', 'Shipping', 'Total', 'Refunded', 'Payment', 'Fulfillment', 'Cancelled', 'Test/Excluded', 'Purpose'],
      rows.map((o) => [o.name, o.local_date, o.customer_name, o.governorate, o.city, egp(o.subtotal), egp(o.discounts), egp(o.shipping), egp(o.total), egp(o.refunded), o.financial_status, o.fulfillment_status, o.cancelled_at ? 'yes' : '', o.test || o.excluded ? 'yes' : '', PURPOSE_LABELS[o.purpose] ?? o.purpose]));
  }
  if (t === 'pnl') {
    if (!can(req.user, 'reports:read')) return res.status(403).json({ error: 'Your role cannot export this' });
    const year = Number(req.query.year) || Number(cairoDate().slice(0, 4));
    const rows = [];
    const pre = await packContext();
    for (let m = 1; m <= 12; m++) { const k = `${year}-${String(m).padStart(2, '0')}`; const { from: f, to: tt } = monthRange(k); const p = await pnl(f, tt, pre); rows.push([k, p.orders, egp(p.gross_sales), egp(p.discounts), egp(p.refunds), egp(p.shipping_income), egp(p.revenue), egp(p.cogs), egp(p.direct_costs), egp(p.gross_profit), egp(p.opex), egp(p.net_profit), egp(p.friends_family_revenue), egp(p.gifts_cost)]); }
    return sendCsv(res, `ivy-pnl-${year}.csv`, ['Month', 'Orders', 'Gross sales', 'Discounts', 'Refunds', 'Shipping income', 'Revenue', 'COGS', 'Direct costs', 'Gross profit', 'Operating expenses', 'Net profit', 'of which friends & family', 'of which Gifts & seeding'], rows);
  }
  throw bad('Unknown export');
}));

// ---------------- Marketing ----------------
r.get('/marketing', need('marketing:read'), h(async (req) => {
  const { from, to } = range(req, cairoDate());
  const [daily, campaigns, revenue] = await Promise.all([
    db.rows(`select date, sum(spend)::bigint spend, sum(clicks)::bigint clicks, sum(impressions)::bigint impressions, sum(purchases)::int purchases, sum(purchase_value)::bigint purchase_value
      from ad_insights where date between $1 and $2 group by date order by date`, [from, to]),
    db.rows(`select platform, campaign_id, max(campaign_name) campaign_name, sum(spend)::bigint spend, sum(impressions)::bigint impressions, sum(reach)::bigint reach, sum(clicks)::bigint clicks,
      sum(purchases)::int purchases, sum(purchase_value)::bigint purchase_value from ad_insights where date between $1 and $2 group by platform, campaign_id order by spend desc`, [from, to]),
    db.rows(`select local_date as date, sum(subtotal - discounts - refunded + shipping)::bigint revenue, count(*)::int orders from orders
      where local_date between $1 and $2 and ${sqlSale('orders')} group by local_date`, [from, to]),
  ]);
  const spend = campaigns.reduce((s, c) => s + c.spend, 0);
  const rev = revenue.reduce((s, x) => s + x.revenue, 0);
  const orders = revenue.reduce((s, x) => s + x.orders, 0);
  const reported = campaigns.reduce((s, c) => s + c.purchase_value, 0);
  const codes = await db.rows(`select code, count(*)::int orders, sum(o.subtotal - o.discounts - o.refunded)::bigint revenue, sum(o.discounts)::bigint discount
    from orders o, unnest(o.discount_codes) code where o.local_date between $1 and $2 and ${sqlSale('o')} group by code order by orders desc`, [from, to]);
  const connected = !!(await db.one("select 1 from settings where key = 'secret:meta'"));
  const tiktokConnected = !!(await db.one("select 1 from settings where key = 'secret:tiktok'"));
  return {
    from, to, connected, tiktok_connected: tiktokConnected, daily, campaigns, revenue_daily: revenue, codes,
    summary: { spend, revenue: rev, orders, mer: spend ? rev / spend : null, reported_roas: spend ? reported / spend : null, cpa: orders && spend ? Math.round(spend / orders) : null, clicks: campaigns.reduce((s, c) => s + c.clicks, 0), impressions: campaigns.reduce((s, c) => s + c.impressions, 0) },
  };
}));

r.post('/ad-spend', need('marketing:write'), h(async (req) => {
  const date = v.date(req.body, 'date', { required: true });
  const platform = v.oneOf(req.body, 'platform', ['meta', 'tiktok', 'google', 'snapchat', 'other'], { required: true });
  const campaign = v.str(req.body, 'campaign_name', { max: 200 }) || 'Manual';
  await db.query(`insert into ad_insights(platform, date, campaign_id, campaign_name, spend, clicks, impressions, purchases, purchase_value, source) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'manual')
    on conflict (platform, date, campaign_id) do update set spend = excluded.spend, clicks = excluded.clicks, impressions = excluded.impressions, purchases = excluded.purchases, purchase_value = excluded.purchase_value`,
  [platform, date, `manual:${campaign.toLowerCase()}`, campaign, v.money(req.body, 'spend', { required: true }), v.int(req.body, 'clicks') ?? 0, v.int(req.body, 'impressions') ?? 0, v.int(req.body, 'purchases') ?? 0, v.money(req.body, 'purchase_value', { allowZero: true }) ?? 0]);
  await audit(req, 'ad_spend', 'ad_insights', date, req.body);
  return { ok: true };
}));

// ---------------- Pack cost switch (spec B) ----------------
/**
 * P&L COGS of each month from the earlier of the old and new switch dates to `today`'s month, under the old switch and
 * under the new one. Rows: [{ month, before, after }] in piastres. `today` is injectable (tests pin it).
 */
export async function switchPreview(old, date, today = cairoDate()) {
  const months = monthSpan(old, date, today);
  if (!months.length) return [];
  const pre = await packContext();
  const inputs = await loadPnlInputs(monthRange(months[0]).from, monthRange(months.at(-1)).to, pre);
  return months.map((month) => {
    const { from, to } = monthRange(month);
    const cogsUnder = (switchDate) => profitAndLoss({ ...inputs, from, to, ctx: costContext({ costs: inputs.costs, catalog: pre.catalog, switchDate }) }).cogs;
    return { month, before: cogsUnder(old), after: cogsUnder(date) };
  });
}
r.get('/settings/cost-switch', need('costs:read'), h(async () => ({ date: await getSetting(SWITCH_KEY, null) })));
r.put('/settings/cost-switch', need('costs:write'), h(async (req) => {
  const date = v.date(req.body, 'date', { required: true });
  const old = await getSetting(SWITCH_KEY, null);
  const rows = await switchPreview(old, date);
  if (req.body.dry === true) return { dry: true, date, months: rows };
  await assertOpen(...rows.map((x) => `${x.month}-01`));
  await setSetting(SWITCH_KEY, date);
  await audit(req, 'cost_switch', 'setting', SWITCH_KEY, { from: old, to: date });
  return { date, months: rows };
}));

r.get('/influencers', need('marketing:read'), h(async (req) => {
  const showCost = can(req.user, 'costs:read');
  const list = await db.rows('select * from influencers order by coalesce(date, created_at::date) desc');
  const codes = await db.rows(`select upper(code) code, count(*)::int orders, sum(o.subtotal - o.discounts - o.refunded)::bigint revenue from orders o, unnest(o.discount_codes) code
    where ${sqlSale('o')} group by upper(code)`);
  // Gift orders linked to a creator, with their lines and courier shipments (all dates), and the creator expenses.
  const [gifts, lines, shipments, costs, expenses, linkedOrders, linkedExpenses] = await Promise.all([
    db.rows(`select o.id, o.influencer_id, o.purpose, o.local_date, o.cancelled_at, o.test, o.excluded, o.shipping from orders o where o.influencer_id is not null and ${sqlGift('o')}`),
    db.rows(`select i.* from order_items i join orders o on o.id = i.order_id where o.influencer_id is not null and ${sqlGift('o')}`),
    db.rows(`select s.order_id, s.fee, s.return_fee from courier_shipments s join orders o on o.id = s.order_id where o.influencer_id is not null and ${sqlGift('o')}`),
    db.rows('select product_id, effective_from, unit_cost, source, created_at from product_costs'),
    db.rows("select influencer_id, amount, status, deleted_at from transactions where influencer_id is not null and kind = 'expense' and deleted_at is null and status = 'approved'"),
    db.rows('select distinct influencer_id from orders where influencer_id is not null'),
    db.rows("select distinct influencer_id from transactions where influencer_id is not null and kind = 'expense' and deleted_at is null"),
  ]);
  const cx = costContext({ costs, catalog: await catalog(), switchDate: await getSetting(SWITCH_KEY, null) });
  const linked = new Set([...linkedOrders, ...linkedExpenses].map((x) => x.influencer_id));
  const by = new Map(codes.map((c) => [c.code, c]));
  return { influencers: list.map((i) => {
    const c = i.discount_code ? by.get(i.discount_code.toUpperCase()) : null;
    const totals = creatorTotals({ influencer: i, giftOrders: gifts, items: lines, costs, shipments, expenses, codeSales: c ? { orders: c.orders, revenue: Number(c.revenue) } : null, ctx: cx });
    const isLinked = linked.has(i.id);
    const spent = i.cost + i.fee;
    // A creator with linked orders or expenses shows the computed totals; the others keep the manual cost and fee.
    const row = { ...i, ...totals, linked: isLinked, orders: c?.orders || 0, revenue: c?.revenue || 0, roi: isLinked ? totals.roi : (spent && c ? c.revenue / spent : null) };
    // Product costs are only for roles that see costs. Others keep the counts, fees and sales, and no cost-based figures.
    if (!showCost) { delete row.product_cost; delete row.shipping_fees; delete row.shipping_income; delete row.total_cost; if (isLinked) delete row.roi; }
    return row;
  }) };
}));
r.post('/influencers', need('marketing:write'), h(async (req) => {
  const b = req.body;
  const row = await db.one(`insert into influencers(name, handle, platform, followers, date, items_sent, cost, fee, discount_code, status, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
    [v.str(b, 'name', { required: true }), v.str(b, 'handle'), v.str(b, 'platform'), v.int(b, 'followers'), v.date(b, 'date'), v.str(b, 'items_sent'), v.money(b, 'cost', { allowZero: true }) ?? 0,
      v.money(b, 'fee', { allowZero: true }) ?? 0, v.str(b, 'discount_code', { max: 40 }), v.oneOf(b, 'status', ['planned', 'sent', 'posted', 'done'], { fallback: 'planned' }), v.str(b, 'notes')]);
  await audit(req, 'create', 'influencer', row.id, { name: row.name });
  return row;
}));
r.patch('/influencers/:id', need('marketing:write'), h(async (req) => {
  // Partial edit: only the fields sent change. Rates arrive as percents (10 or 7.5) and are stored as basis points.
  const cur = await db.one('select * from influencers where id = $1', [req.params.id]);
  if (!cur) throw notFound();
  const b = req.body;
  const bp = (k) => {
    if (b[k] === null || b[k] === '') return null;
    const n = Number(b[k]);
    if (!Number.isFinite(n) || n < 0 || n > 100) throw bad(`${k === 'commission_percent' ? 'Commission' : 'Discount'} must be between 0 and 100`);
    return Math.round(n * 100);
  };
  const next = {
    status: b.status === undefined ? cur.status : v.oneOf(b, 'status', ['planned', 'sent', 'posted', 'done'], { required: true }),
    commission_bp: b.commission_percent === undefined ? cur.commission_bp : (bp('commission_percent') ?? 0),
    discount_bp: b.discount_percent === undefined ? cur.discount_bp : bp('discount_percent'),
    discount_code: b.discount_code === undefined ? cur.discount_code : (v.str(b, 'discount_code', { max: 40 }) || '').toUpperCase().replace(/\s+/g, '') || null,
    name: b.name === undefined ? cur.name : v.str(b, 'name', { required: true, max: 120 }),
    handle: b.handle === undefined ? cur.handle : v.str(b, 'handle', { max: 120 }),
  };
  const row = await db.one('update influencers set status = $1, commission_bp = $2, discount_bp = $3, discount_code = $4, name = $5, handle = $6 where id = $7 returning *',
    [next.status, next.commission_bp, next.discount_bp, next.discount_code, next.name, next.handle, cur.id]);
  await audit(req, 'update', 'influencer', cur.id, { before: { status: cur.status, commission_bp: cur.commission_bp, discount_bp: cur.discount_bp, discount_code: cur.discount_code }, after: next });
  return row;
}));
r.delete('/influencers/:id', need('marketing:write'), h(async (req) => { await db.query('delete from influencers where id = $1', [req.params.id]); await audit(req, 'delete', 'influencer', req.params.id); return { ok: true }; }));

export default r;
