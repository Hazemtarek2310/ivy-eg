// Pure analytics: restock planning, sales breakdowns, cash flow. No database access, so every rule is unit-tested.
import { countsAsSale, isGiftOrder } from './money.js';

const SIZE_RE = /^(XXS|XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL|5XL|\d{1,3})$/i;
const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL', '5XL'];
const COLOURS = ['black', 'white', 'grey', 'gray', 'charcoal', 'navy', 'blue', 'pink', 'red', 'green', 'olive', 'beige', 'cream', 'brown', 'purple', 'lilac', 'yellow', 'orange', 'mint', 'sky'];

/** "Black / M" -> { size: 'M', colour: 'Black' }. Colour falls back to a colour word in the product title. */
export function splitVariant(variantTitle, productTitle = '') {
  const parts = String(variantTitle || '').split(/\s*\/\s*/).map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== 'default title' && x.toLowerCase() !== 'default');
  const size = parts.find((x) => SIZE_RE.test(x)) || null;
  let colour = parts.filter((x) => x !== size).join(' / ') || null;
  if (!colour) { const w = COLOURS.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(productTitle)); colour = w ? w[0].toUpperCase() + w.slice(1) : null; }
  if (colour && /^gray$/i.test(colour)) colour = 'Grey';
  return { size: size ? size.toUpperCase() : null, colour };
}
export const sizeRank = (s) => { const i = SIZE_ORDER.indexOf(String(s).toUpperCase()); return i < 0 ? 100 + (Number(s) || 0) : i; };
export const isPack = (p) => /pack|bundle|set of/i.test(`${p?.product_type || ''} ${p?.title || ''}`);

/**
 * Restock plan per size (variant).
 * velocity = units sold in the window / window days. target = velocity × (lead + cover) days.
 * suggest = target − stock − incoming for that size (never below 0).
 * Batches not split by size are shown per product as "incoming, not split by size" and only
 * reduce the product total, never a single size.
 */
export function restockPlan({ products, variants, sales, batches, batchItems, lead = 21, cover = 30, window = 30 }) {
  const soldBy = new Map(sales.map((s) => [s.variant_id, s.units]));
  const packBy = new Map(sales.map((s) => [s.variant_id, s.in_packs || 0]));
  const open = batches.filter((b) => b.status === 'ordered' || b.status === 'in_production');
  const itemsBy = new Map();
  const unsplit = new Map();
  for (const b of open) {
    const its = batchItems.filter((i) => i.batch_id === b.id);
    if (its.length) for (const i of its) { if (i.variant_id) itemsBy.set(i.variant_id, (itemsBy.get(i.variant_id) || 0) + i.quantity); }
    else if (b.product_id) unsplit.set(b.product_id, (unsplit.get(b.product_id) || 0) + b.quantity);
  }
  const out = [];
  for (const p of products) {
    if (p.status && p.status !== 'active') continue;
    if (isPack(p)) continue; // packs are made from the single designs; restock the designs, not the pack
    const vs = variants.filter((x) => x.product_id === p.id && x.inventory != null);
    if (!vs.length) continue;
    const rows = vs.map((x) => {
      const units = soldBy.get(x.id) || 0;
      const velocity = units / window;
      const incoming = itemsBy.get(x.id) || 0;
      const target = Math.ceil(velocity * (lead + cover));
      const suggest = Math.max(0, target - Math.max(0, x.inventory) - incoming);
      const days_left = velocity > 0 ? Math.floor(Math.max(0, x.inventory) / velocity) : null;
      const status = x.inventory <= 0 ? (units ? 'out' : 'out_idle') : days_left == null ? 'idle' : days_left <= lead ? 'urgent' : days_left <= lead + 7 ? 'soon' : 'ok';
      return { variant_id: x.id, title: x.title, size: splitVariant(x.title, p.title).size, stock: x.inventory, units, in_packs: packBy.get(x.id) || 0, velocity: Math.round(velocity * 100) / 100, incoming, target, suggest, days_left, status };
    }).sort((a, b) => sizeRank(a.size || a.title) - sizeRank(b.size || b.title));
    const totalUnits = rows.reduce((s, x) => s + x.units, 0);
    const unsplitIncoming = unsplit.get(p.id) || 0;
    const sumSuggest = rows.reduce((s, x) => s + x.suggest, 0);
    for (const x of rows) x.mix = totalUnits ? x.units / totalUnits : null;
    const rank = { out: 0, urgent: 1, soon: 2, ok: 3, idle: 4, out_idle: 5 };
    out.push({ product_id: p.id, title: p.title, image: p.image, sizes: rows, stock: rows.reduce((s, x) => s + Math.max(0, x.stock), 0), units: totalUnits,
      incoming_split: rows.reduce((s, x) => s + x.incoming, 0), incoming_unsplit: unsplitIncoming,
      suggest_total: Math.max(0, sumSuggest - unsplitIncoming), worst: rows.reduce((w, x) => (rank[x.status] < rank[w] ? x.status : w), 'out_idle') });
  }
  const rank = { out: 0, urgent: 1, soon: 2, ok: 3, idle: 4, out_idle: 5 };
  return out.sort((a, b) => rank[a.worst] - rank[b.worst] || b.suggest_total - a.suggest_total);
}

const cairoParts = (iso) => {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  return { weekday: f.find((x) => x.type === 'weekday').value, hour: Number(f.find((x) => x.type === 'hour').value) };
};
export const WEEKDAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

/** Sales breakdowns for orders in a range. firstOrder: Map(customerKey -> first order date, all time). */
export function salesBreakdown({ orders, items, products, shipments = [], firstOrder = new Map(), from, to, pieces = null }) {
  const prodBy = new Map(products.map((p) => [p.id, p]));
  const inRange = orders.filter((o) => o.local_date >= from && o.local_date <= to && !o.test && !o.excluded);
  const counted = inRange.filter(countsAsSale);
  const countedIds = new Set(counted.map((o) => o.id));
  const add = (m, k, f) => { const x = m.get(k) || f(); m.set(k, x); return x; };
  const bySize = new Map(), byColour = new Map(), byProduct = new Map(), byType = new Map(), grid = new Map();
  const blank = (k) => () => ({ key: k, units: 0, sold: 0, returned: 0, revenue: 0 });
  // Packs vs single items stays per cart line.
  for (const i of items) {
    if (!countedIds.has(i.order_id)) continue;
    const p = prodBy.get(i.product_id) || { title: i.title };
    const sold = i.quantity, back = i.refunded_quantity || 0, net = sold - back;
    const rev = net * i.price - (net > 0 ? i.discount : 0);
    const x = add(byType, isPack(p) ? 'Packs' : 'Single items', blank(isPack(p) ? 'Packs' : 'Single items'));
    x.units += net; x.sold += sold; x.returned += back; x.revenue += rev;
  }
  // Size, colour and product use real pieces: a pack is opened into the products inside it.
  const rows = pieces || items.map((i) => {
    const p = prodBy.get(i.product_id) || { title: i.title };
    const sv = splitVariant(i.variant_title, p.title || i.title);
    const sold = i.quantity, back = i.refunded_quantity || 0, net = sold - back;
    return { order_id: i.order_id, product_id: i.product_id, title: p.title || i.title, size: sv.size, colour: sv.colour || (isPack(p) ? 'Mixed (packs)' : null), sold, returned: back, units: net, revenue: net * i.price - (net > 0 ? i.discount : 0) };
  });
  for (const r of rows) {
    if (!countedIds.has(r.order_id)) continue;
    const bump = (x) => { x.units += r.units; x.sold += r.sold; x.returned += r.returned; x.revenue += r.revenue; };
    bump(add(bySize, r.size || 'One size', blank(r.size || 'One size')));
    const ck = r.colour || (r.variant_id === null && r.raw ? 'Unmatched' : 'Not set');
    bump(add(byColour, ck, blank(ck)));
    const pk = r.product_id || r.title || r.raw;
    bump(add(byProduct, pk, () => ({ key: pk, title: r.title || r.raw, units: 0, sold: 0, returned: 0, revenue: 0 })));
    if (r.size) { const g = add(grid, pk, () => ({ key: pk, title: r.title || r.raw, sizes: {} })); g.sizes[r.size] = (g.sizes[r.size] || 0) + r.units; }
  }
  const rate = (x) => ({ ...x, return_rate: x.sold ? x.returned / x.sold : 0 });
  const weekday = WEEKDAYS.map((d) => ({ key: d, orders: 0, revenue: 0 }));
  const hours = Array.from({ length: 24 }, (_, h) => ({ key: h, orders: 0, revenue: 0 }));
  const gov = new Map();
  let newC = 0, retC = 0, newRev = 0, retRev = 0, withCode = { orders: 0, revenue: 0 }, noCode = { orders: 0, revenue: 0 };
  for (const o of counted) {
    const rev = o.subtotal - o.discounts - o.refunded + o.shipping;
    const cp = cairoParts(o.created_at);
    const w = weekday.find((x) => x.key === cp.weekday); if (w) { w.orders++; w.revenue += rev; }
    hours[cp.hour].orders++; hours[cp.hour].revenue += rev;
    const g = add(gov, o.governorate || 'Unknown', () => ({ key: o.governorate || 'Unknown', orders: 0, revenue: 0, refunded_orders: 0 }));
    g.orders++; g.revenue += rev; if (o.refunded > 0) g.refunded_orders++;
    const ck = o.customer_id || `guest:${o.customer_name || o.name}`;
    const first = firstOrder.get(ck);
    if (first && first < o.local_date) { retC++; retRev += rev; } else { newC++; newRev += rev; }
    const bucket = (o.discount_codes || []).length ? withCode : noCode; bucket.orders++; bucket.revenue += rev;
  }
  const cancelled = inRange.filter((o) => o.cancelled_at);
  const reasons = new Map();
  for (const o of cancelled) { const k = o.cancel_reason || 'not given'; reasons.set(k, (reasons.get(k) || 0) + 1); }
  const refundedOrders = counted.filter((o) => o.refunded > 0);
  // A returned shipment counts when its order is unknown, or when the order is not a test, not excluded and not a gift
  // (cancelled and friends & family orders still count).
  const ret = shipments.filter((s) => s.status === 'returned' && s.date >= from && s.date <= to && (s.purpose == null || (!s.test && !s.excluded && !isGiftOrder(s))));
  const sortRev = (m) => [...m.values()].sort((a, b) => b.revenue - a.revenue);
  return {
    orders: counted.length,
    pieces: rows.filter((r) => countedIds.has(r.order_id)).reduce((s, r) => s + r.units, 0),
    pieces_from_packs: rows.filter((r) => countedIds.has(r.order_id) && r.source && r.source !== 'item').reduce((s, r) => s + r.units, 0),
    by_size: [...bySize.values()].map(rate).sort((a, b) => sizeRank(a.key) - sizeRank(b.key)),
    by_colour: sortRev(byColour).map(rate),
    by_product: sortRev(byProduct).map(rate),
    by_type: sortRev(byType).map(rate),
    size_grid: { sizes: [...bySize.keys()].filter((s) => s !== 'One size').sort((a, b) => sizeRank(a) - sizeRank(b)), rows: [...grid.values()].sort((a, b) => Object.values(b.sizes).reduce((s, x) => s + x, 0) - Object.values(a.sizes).reduce((s, x) => s + x, 0)) },
    by_weekday: weekday, by_hour: hours,
    by_governorate: [...gov.values()].sort((a, b) => b.orders - a.orders).map((g) => ({ ...g, aov: g.orders ? Math.round(g.revenue / g.orders) : 0, refund_rate: g.orders ? g.refunded_orders / g.orders : 0 })),
    customers: { new: newC, returning: retC, new_revenue: newRev, returning_revenue: retRev },
    discounts: { with_code: { ...withCode, aov: withCode.orders ? Math.round(withCode.revenue / withCode.orders) : 0 }, without_code: { ...noCode, aov: noCode.orders ? Math.round(noCode.revenue / noCode.orders) : 0 } },
    returns: {
      refunded_orders: refundedOrders.length, refund_rate: counted.length ? refundedOrders.length / counted.length : 0, refunded_amount: refundedOrders.reduce((s, o) => s + o.refunded, 0),
      courier_returned: ret.length, shipping_lost: ret.reduce((s, x) => s + (x.fee ?? 0) + (x.return_fee ?? 0), 0),
    },
    cancellations: { count: cancelled.length, rate: inRange.length ? cancelled.length / inRange.length : 0, reasons: [...reasons].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n) },
  };
}

/** Business cash moved by a transaction (+ in, − out). Transfers between own accounts and partner-only movements are 0. */
export function cashEffect(t) {
  if (t.deleted_at || t.status !== 'approved') return 0;
  switch (t.kind) {
    case 'expense': return t.account_id ? -t.amount : 0;
    case 'income': case 'sale': case 'capital_in': return t.amount;
    case 'withdrawal': return -t.amount;
    default: return 0;
  }
}

/** Monthly cash flow for a year. Opening cash = all account opening balances + every movement before the month. */
export function cashFlow({ accounts, transactions, categories, year }) {
  const catBy = new Map(categories.map((c) => [c.id, c]));
  const opening0 = accounts.reduce((s, a) => s + (a.opening_balance || 0), 0);
  let running = opening0 + transactions.filter((t) => t.date < `${year}-01-01`).reduce((s, t) => s + cashEffect(t), 0);
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    const row = { month: key, opening: running, sales: 0, other_income: 0, capital_in: 0, expenses: 0, stock_purchases: 0, withdrawals: 0, inflow: 0, outflow: 0, net: 0, closing: 0 };
    for (const t of transactions) {
      if (!t.date.startsWith(key)) continue;
      const e = cashEffect(t); if (!e) continue;
      if (t.kind === 'sale') row.sales += e;
      else if (t.kind === 'income') row.other_income += e;
      else if (t.kind === 'capital_in') row.capital_in += e;
      else if (t.kind === 'withdrawal') row.withdrawals -= e;
      else if (t.kind === 'expense') { if (catBy.get(t.category_id)?.pnl_type === 'inventory' || t.batch_id) row.stock_purchases -= e; else row.expenses -= e; }
      if (e > 0) row.inflow += e; else row.outflow -= e;
    }
    row.net = row.inflow - row.outflow;
    running += row.net;
    row.closing = running;
    months.push(row);
  }
  return months;
}

/** Recurring expenses (paid from a business account) falling due after today and on/before `until`. */
export function recurringDue(recurring, today, until) {
  const due = [];
  for (const r of recurring) {
    if (!r.active || !r.account_id) continue;
    let [y, m] = today.split('-').map(Number);
    for (let k = 0; k < 15; k++) {
      const month = `${y}-${String(m).padStart(2, '0')}`;
      const date = `${month}-${String(r.day_of_month).padStart(2, '0')}`;
      if (date > until) break;
      const generated = r.last_generated && r.last_generated >= month;
      if (date > today && !generated && month >= r.start_month && (!r.end_month || month <= r.end_month)) due.push({ recurring_id: r.id, description: r.description, date, amount: r.amount });
      m++; if (m > 12) { m = 1; y++; }
    }
  }
  return due.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------------------------
// Pack decoding. On the IVY store a "Build your own pack" is ONE cart line (a single Default Title
// variant) whose chosen pieces travel as line properties: "Item 1" = "Black Essential Basics (Black / M)".
// Fixed packs ("Essential Basics - Pack of 2", size S/M/L) carry no contents, so the owners map them
// in pack_components. Shopify never reduces the real products' stock for pieces sold inside packs.
// ---------------------------------------------------------------------------------------------
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const ITEM_KEY = /^item\s*\d+$/i;

/** "Black Essential Basics (Black / M)" -> { title, options } */
export function parsePiece(text) {
  const m = String(text || '').trim().match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  return m ? { title: m[1].trim(), options: m[2].trim() } : { title: String(text || '').trim(), options: '' };
}

/** Build lookup helpers once per call site. */
export function catalogIndex(products, variants) {
  const byTitle = new Map();
  for (const p of products) { if (!byTitle.has(norm(p.title))) byTitle.set(norm(p.title), p); }
  const varsBy = new Map();
  for (const v of variants) { if (!varsBy.has(v.product_id)) varsBy.set(v.product_id, []); varsBy.get(v.product_id).push(v); }
  const prodBy = new Map(products.map((p) => [p.id, p]));
  return { byTitle, varsBy, prodBy };
}

/** Find the variant a piece text refers to, or null. */
export function matchPiece(text, idx, aliases = new Map()) {
  const alias = aliases.get(norm(text));
  if (alias) return alias;
  const { title, options } = parsePiece(text);
  const p = idx.byTitle.get(norm(title));
  if (!p) return null;
  const vs = idx.varsBy.get(p.id) || [];
  if (!options) return vs.length === 1 ? vs[0].id : null;
  const want = norm(options);
  const exact = vs.find((v) => norm(v.title) === want);
  if (exact) return exact.id;
  // tolerate a different option order or only the size being written ("M")
  const parts = want.split(' / ');
  const loose = vs.filter((v) => { const vp = norm(v.title).split(' / '); return parts.every((x) => vp.includes(x)); });
  return loose.length === 1 ? loose[0].id : null;
}

/** Split an integer total into n parts that add up exactly (first parts get the remainder). */
const splitEven = (total, n) => { const base = Math.trunc(total / n); let rem = total - base * n; return Array.from({ length: n }, () => { const x = base + (rem > 0 ? 1 : rem < 0 ? -1 : 0); rem += rem > 0 ? -1 : rem < 0 ? 1 : 0; return x; }); };

/**
 * Expand order lines into pieces (real product + variant).
 * Returns rows: { item_id, order_id, product_id, variant_id, size, colour, sold, returned, units, revenue, source: 'item'|'byo'|'fixed', raw? }
 * revenue of a pack line is split evenly over its pieces, so the pieces always add up to the line.
 */
export function expandPieces({ items, products, variants, components = [], aliases = new Map() }) {
  const idx = catalogIndex(products, variants);
  const compBy = new Map();
  for (const c of components) { if (!compBy.has(c.pack_product_id)) compBy.set(c.pack_product_id, []); compBy.get(c.pack_product_id).push(c); }
  const varBy = new Map(variants.map((v) => [v.id, v]));
  const out = [];
  const describe = (variant_id, fallbackTitle) => {
    const v = variant_id ? varBy.get(variant_id) : null;
    const p = v ? idx.prodBy.get(v.product_id) : null;
    const sv = splitVariant(v?.title, p?.title || fallbackTitle || '');
    return { product_id: p?.id || null, title: p?.title || fallbackTitle || null, variant_title: v?.title || null, size: sv.size, colour: sv.colour };
  };
  for (const it of items) {
    const sold0 = it.quantity, back0 = it.refunded_quantity || 0, net0 = sold0 - back0;
    const lineRevenue = net0 * it.price - (net0 > 0 ? (it.discount || 0) : 0);
    const props = it.properties && typeof it.properties === 'object' ? it.properties : null;
    const pieceTexts = props ? Object.keys(props).filter((k) => ITEM_KEY.test(k)).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, ''))).map((k) => props[k]).filter(Boolean) : [];
    let pieces = null, source = 'item';
    if (pieceTexts.length) {
      source = 'byo';
      pieces = pieceTexts.map((txt) => ({ variant_id: matchPiece(txt, idx, aliases), mult: 1, raw: txt }));
    } else if (it.product_id && compBy.has(it.product_id)) {
      source = 'fixed';
      const size = splitVariant(it.variant_title).size;
      pieces = [];
      for (const c of compBy.get(it.product_id)) {
        const vs = idx.varsBy.get(c.component_product_id) || [];
        const v = size ? vs.find((x) => splitVariant(x.title).size === size) : vs.length === 1 ? vs[0] : null;
        const label = `${idx.prodBy.get(c.component_product_id)?.title || c.component_product_id}${size ? ` (${size})` : ''}`;
        for (let k = 0; k < (c.quantity || 1); k++) pieces.push({ variant_id: v?.id || null, mult: 1, raw: label });
      }
      if (!pieces.length) pieces = null;
    }
    if (!pieces) {
      out.push({ item_id: it.id, order_id: it.order_id, variant_id: it.variant_id, ...describe(it.variant_id, it.title), sold: sold0, returned: back0, units: net0, revenue: lineRevenue, source: 'item' });
      continue;
    }
    const shares = splitEven(lineRevenue, pieces.length);
    pieces.forEach((pc, i) => {
      const d = describe(pc.variant_id, parsePiece(pc.raw).title);
      out.push({ item_id: it.id, order_id: it.order_id, variant_id: pc.variant_id, ...d, sold: sold0 * pc.mult, returned: back0 * pc.mult, units: net0 * pc.mult, revenue: shares[i], source, raw: pc.variant_id ? undefined : pc.raw, pack_product_id: it.product_id });
    });
  }
  return out;
}

/** Pack mix: most picked products/variants inside build-your-own packs and the most common combinations. */
export function packMix(pieces) {
  const inPacks = pieces.filter((p) => p.source !== 'item');
  const byVariant = new Map(), byProduct = new Map(), combos = new Map(), lines = new Map();
  for (const p of inPacks) {
    if (p.units <= 0) continue;
    const vk = p.variant_id || `?${p.raw}`;
    const v = byVariant.get(vk) || { key: vk, title: p.title, variant_title: p.variant_title, size: p.size, units: 0, matched: !!p.variant_id };
    v.units += p.units; byVariant.set(vk, v);
    const pk = p.product_id || p.title;
    const pr = byProduct.get(pk) || { key: pk, title: p.title, units: 0 };
    pr.units += p.units; byProduct.set(pk, pr);
    if (p.source === 'byo') { if (!lines.has(p.item_id)) lines.set(p.item_id, []); lines.get(p.item_id).push(p.title || p.raw); }
  }
  for (const titles of lines.values()) { const k = [...titles].sort().join(' + '); combos.set(k, (combos.get(k) || 0) + 1); }
  return {
    pieces: inPacks.reduce((s, p) => s + Math.max(0, p.units), 0),
    packs: new Set(inPacks.map((p) => p.item_id)).size,
    by_product: [...byProduct.values()].sort((a, b) => b.units - a.units),
    by_variant: [...byVariant.values()].sort((a, b) => b.units - a.units),
    combos: [...combos].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n).slice(0, 15),
    unmatched: [...byVariant.values()].filter((v) => !v.matched),
  };
}
