// One cost helper for every reader of product cost (spec B): the P&L, the order list, creators, missing costs and the
// Products and Packs pages. A pack line costs the sum of its pieces from the switch day (setting
// cost_packs_from_pieces_from); before it, and for every other line, the product's own cost on the order date is used.
// Pure: callers load the rows (product_costs with source and created_at, the pieces.js catalog, the setting).
import { costAt } from './money.js';
import { expandPieces } from './analytics.js';

/**
 * Months from the earlier of two dates to `today`'s month, inclusive (empty when there is no date or the span starts
 * after today). The switch preview and its save check use it; `today` is passed in so tests can pin it.
 */
export function monthSpan(a, b, today) {
  const dates = [a, b].filter(Boolean).sort();
  if (!dates.length) return [];
  let [y, m] = dates[0].slice(0, 7).split('-').map(Number);
  const [ey, em] = today.slice(0, 7).split('-').map(Number);
  const out = [];
  while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, '0')}`); if (++m > 12) { m = 1; y++; } }
  return out;
}

/** The setting that holds the day packs start costing their pieces (a Cairo date, or absent/null = never). */
export const SWITCH_KEY = 'cost_packs_from_pieces_from';

/**
 * Context for the readers: product cost rows grouped by product, the catalog (to open packs into pieces) and the switch
 * date. Without a switch date or a catalog every line is priced as a whole, which is exactly the old rule.
 */
export function costContext({ costs = [], catalog = null, switchDate = null } = {}) {
  const costsBy = new Map();
  for (const c of costs) { if (!costsBy.has(c.product_id)) costsBy.set(c.product_id, []); costsBy.get(c.product_id).push(c); }
  const packIds = new Set((catalog?.components || []).map((c) => c.pack_product_id));
  return { costsBy, catalog, switchDate: switchDate || null, packIds };
}

const unitCostAt = (ctx, productId, date) => (productId ? costAt(ctx.costsBy.get(productId), date) : null);

/** The pieces of a line when it is priced from its pieces (a pack, from the switch day on); null otherwise. */
function piecesOf(item, date, ctx) {
  if (!ctx.switchDate || !ctx.catalog || date < ctx.switchDate) return null;
  if (!ctx.packIds.has(item.product_id) && !item.properties) return null;
  const pieces = expandPieces({ items: [item], ...ctx.catalog });
  return pieces.length && pieces[0].source !== 'item' ? pieces : null;
}

/**
 * Prices one order line on a date. units = net units of the line (quantity - refunded).
 * Returns { units, cost, missing }: cost in piastres (missing pieces add nothing), and missing = the units that
 * could not be costed: { product_id, title, units, piece } (piece true when it is one piece of a pack; a piece
 * with no product is titled by its raw text).
 */
export function priceLine(item, date, ctx) {
  const units = item.quantity - (item.refunded_quantity || 0);
  if (units <= 0) return { units, cost: 0, missing: [] };
  const pieces = piecesOf(item, date, ctx);
  if (!pieces) {
    const unit = unitCostAt(ctx, item.product_id, date);
    if (unit == null) return { units, cost: 0, missing: [{ product_id: item.product_id ?? null, title: item.title, units, piece: false }] };
    return { units, cost: unit * units, missing: [] };
  }
  let cost = 0;
  const missing = [];
  for (const p of pieces) {
    if (!(p.units > 0)) continue;
    const unit = unitCostAt(ctx, p.product_id, date);
    if (unit == null) missing.push({ product_id: p.product_id ?? null, title: p.product_id ? p.title : p.raw, units: p.units, piece: true });
    else cost += unit * p.units;
  }
  return { units, cost, missing };
}

/**
 * The product cost of one order line on a date: { cost, units, missingUnits }. See priceLine.
 * A pack from the switch day costs the sum of its pieces (each piece's own cost on the date, times its units).
 */
export function lineCost(item, date, ctx) {
  const { cost, units, missing } = priceLine(item, date, ctx);
  return { cost, units, missingUnits: missing.reduce((s, m) => s + m.units, 0) };
}

/**
 * What a product shows as its current unit cost (Products and Packs pages). From the switch day a fixed pack is the sum
 * of its components' current costs (component x quantity); a build-your-own pack has no cost of its own (null, with a
 * note). Before the switch day, and for every other product, its own current cost.
 * pack: 'fixed' | 'byo' | null. components: [{ component_product_id, quantity }] of a fixed pack.
 */
export function displayCost({ productId, pack = null, components = [], ctx, date }) {
  const after = !!ctx.switchDate && date >= ctx.switchDate;
  if (pack && after) {
    if (pack === 'byo') return { unit_cost: null, cost_note: 'from the pieces chosen' };
    if (!components.length) return { unit_cost: null, cost_note: 'contents not set' };
    let sum = 0;
    for (const c of components) {
      const u = unitCostAt(ctx, c.component_product_id, date);
      if (u == null) return { unit_cost: null, cost_note: 'a piece has no cost' };
      sum += u * c.quantity;
    }
    return { unit_cost: sum };
  }
  return { unit_cost: unitCostAt(ctx, productId, date) };
}

/**
 * Products (and pack pieces) sold or gifted with no cost on the order date.
 * With a context, lines are order items ({ ...item, local_date, gift, title }) and a pack is reported by its missing
 * pieces: under the piece's product when matched, or its raw text when not. Without one, the old rule: lines with
 * { product_id, title, local_date, units, gift } and each product's own cost.
 * Returns [{ product_id, title, units_sold, units_gifted }], most units first.
 */
export function missingCostProducts(lines, costs, ctx = null) {
  const byKey = new Map();
  const add = (key, product_id, title, units, gift) => {
    if (!byKey.has(key)) byKey.set(key, { product_id, title, units_sold: 0, units_gifted: 0 });
    const p = byKey.get(key);
    if (gift) p.units_gifted += units; else p.units_sold += units;
  };
  if (!ctx) {
    const cx = costContext({ costs });
    for (const l of lines) {
      if (!l.product_id || !(l.units > 0)) continue;
      if (unitCostAt(cx, l.product_id, l.local_date) != null) continue;
      add(l.product_id, l.product_id, l.title, l.units, l.gift);
    }
  } else {
    for (const l of lines) {
      for (const m of priceLine(l, l.local_date, ctx).missing) {
        if (!(m.units > 0)) continue;
        if (!m.piece && !m.product_id) continue; // a line with no product is not a product (as before)
        add(m.product_id ?? `raw:${m.title}`, m.product_id, m.title, m.units, l.gift);
      }
    }
  }
  const total = (p) => p.units_sold + p.units_gifted;
  return [...byKey.values()].sort((a, b) => total(b) - total(a) || String(a.title).localeCompare(String(b.title)));
}
