import { costContext, lineCost } from './costs.js';
// Pure money logic. No database access here, so every rule is unit-tested in tests/money.test.js.
// Amounts are integer piastres. Shares are basis points (10000 = 100%).

export const TZ = 'Africa/Cairo';

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Cairo calendar date (YYYY-MM-DD) of an instant. Handles Egypt's daylight saving. */
export function cairoDate(instant = new Date()) {
  return dateFmt.format(typeof instant === 'string' ? new Date(instant) : instant);
}

export const monthOf = (date) => date.slice(0, 7);

export function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** A stable number from a transaction id or a group id, used to rotate who gets a leftover piastre. */
export function seedOf(key) {
  if (key == null) return 0;
  if (typeof key === 'number') return Math.abs(Math.trunc(key));
  let h = 2166136261; // FNV-1a
  for (const ch of String(key)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/**
 * Split an amount by shares so the parts always sum exactly to the amount.
 * Exact integer maths (BigInt), largest remainder. When remainders tie (equal shares), the leftover
 * piastre rotates by `seed` (the transaction or group id), so no partner always pays the extra piastre.
 * @returns Map partner_id -> piastres
 */
export function allocate(amount, shares, seed = 0) {
  const total = shares.reduce((s, x) => s + x.bp, 0);
  if (total <= 0) throw new Error('Share plan has no shares');
  const sign = amount < 0 ? -1 : 1;
  const abs = BigInt(Math.abs(amount));
  const T = BigInt(total);
  const byId = shares.filter((s) => s.bp > 0).sort((a, b) => a.partner_id - b.partner_id); // a 0% partner never takes a piastre
  const n = byId.length;
  const parts = byId.map((s, rank) => {
    const num = abs * BigInt(s.bp);
    return { id: s.partner_id, base: num / T, rem: num % T, turn: (rank - (seed % n) + n) % n };
  });
  let left = abs - parts.reduce((s, p) => s + p.base, 0n);
  [...parts].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.turn - b.turn)).forEach((p) => { if (left > 0n) { p.base += 1n; left -= 1n; } });
  const out = new Map();
  for (const s of shares) { const p = parts.find((x) => x.id === s.partner_id); const v = p ? Number(p.base) : 0; out.set(s.partner_id, v === 0 ? 0 : sign * v); }
  return out;
}

/** The share plan in force on a date. Before the first plan, the first plan applies. */
export function planAt(plans, date) {
  if (!plans.length) throw new Error('No share plan defined');
  const sorted = [...plans].sort((a, b) => a.effective_from.localeCompare(b.effective_from));
  let chosen = sorted[0];
  for (const p of sorted) if (p.effective_from <= date) chosen = p;
  return chosen;
}

/*
 * ---------------- Partners: the one rule ----------------
 * Everything the partners put into the brand, or take out of it, must in the end follow the shares.
 *
 * "Contribution" (+ = put into the brand, - = taken out of it):
 *   expense paid from a partner's own pocket   +X for that partner
 *   capital_in (money put into a brand account) +X
 *   withdrawal (money taken out of the brand)   -X
 * Each contribution is shared by the share plan on its date: every partner's "share" of it is their
 * part, and their balance moves by (what they contributed) - (their share).
 * A settlement P -> Q (one partner pays another directly) moves P +X and Q -X and is not shared.
 *
 * Expenses paid from a brand account are not contributions: that money was already everyone's.
 *
 * Rows with the same group_id (a split expense, a "top up" or "pay back" round, a profit payout)
 * are shared as ONE movement, so their parts are exact to the piastre.
 *
 * Positive balance = the others owe this partner. Negative = this partner owes. They always sum to 0.
 */

export const SHARED_KINDS = new Set(['expense', 'capital_in', 'withdrawal']);

/** A partner's contribution in one row (+ in, - out, 0 = not a partner movement). */
export function contribution(t) {
  if (t.kind === 'expense') return t.partner_id ? t.amount : 0;
  if (t.kind === 'capital_in') return t.amount;
  if (t.kind === 'withdrawal') return -t.amount;
  return 0;
}

const counts = (t, includePending) => !t.deleted_at && (t.status === 'approved' || (includePending && t.status === 'pending'));

/**
 * Every movement that changes partner balances, in date order, with each partner's part.
 * entry = { key, date, kind, subtype, description, ids, group_id, amount, plan_from,
 *           parts: Map partner_id -> { paid, share, effect } }
 *   amount = the money involved (expense total incl. brand-paid parts, deposits, payouts, settlement)
 *   paid   = what this partner put in (+) or took out (-) in this movement
 *   share  = their part of the movement's contributions by the share plan
 *   effect = paid - share = how much their balance moved
 */
export function partnerEntries(transactions, plans, { includePending = false } = {}) {
  const units = new Map();
  for (const t of transactions) {
    if (!counts(t, includePending)) continue;
    if (t.kind === 'settlement') { units.set(`s:${t.id ?? units.size}`, { settlement: true, rows: [t] }); continue; }
    if (!SHARED_KINDS.has(t.kind)) continue;
    const key = t.group_id ? `g:${t.group_id}` : `t:${t.id ?? `n${units.size}`}`;
    if (!units.has(key)) units.set(key, { rows: [] });
    units.get(key).rows.push(t);
  }
  const out = [];
  for (const [key, u] of units) {
    const rows = u.rows;
    const first = [...rows].sort((a, b) => (a.id ?? 0) - (b.id ?? 0))[0];
    const date = rows.reduce((d, t) => (t.date < d ? t.date : d), rows[0].date);
    const parts = new Map();
    const part = (pid) => { if (!parts.has(pid)) parts.set(pid, { paid: 0, share: 0, effect: 0, exact: 0 }); return parts.get(pid); };
    const base = { key, date, kind: first.kind, subtype: first.subtype || null, description: first.description || null,
      ids: rows.map((t) => t.id).filter((x) => x != null), group_id: first.group_id || null,
      amount: rows.reduce((s, t) => s + t.amount, 0), category_id: first.category_id ?? null };
    if (u.settlement) {
      const t = rows[0];
      part(t.partner_id).paid += t.amount; part(t.partner_id).effect += t.amount; part(t.partner_id).exact += t.amount;
      part(t.to_partner_id).paid -= t.amount; part(t.to_partner_id).effect -= t.amount; part(t.to_partner_id).exact -= t.amount;
      out.push({ ...base, from_partner_id: t.partner_id, to_partner_id: t.to_partner_id, plan_from: null, parts });
      continue;
    }
    let total = 0;
    for (const t of rows) {
      const c = contribution(t);
      if (!c) continue;
      part(t.partner_id).paid += c;
      total += c;
    }
    if (!total && !parts.size) continue; // e.g. an expense paid only from brand accounts
    const plan = planAt(plans, date);
    const seed = first.group_id ? seedOf(first.group_id) : seedOf(first.id);
    if (total) for (const [pid, s] of allocate(total, plan.items, seed)) part(pid).share += s;
    const B = plan.items.reduce((s, i) => s + i.bp, 0);
    const exactShare = new Map(plan.items.map((i) => [i.partner_id, (total * i.bp) / B]));
    // effect = the real piastre movement; exact = the same before rounding (used only to aim even-up amounts)
    for (const [pid, p] of parts) { p.effect = p.paid - p.share; p.exact = p.paid - (exactShare.get(pid) || 0); }
    out.push({ ...base, plan_from: plan.effective_from, parts });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.ids[0] ?? 0) - (b.ids[0] ?? 0));
}

function emptyRow(id, name) {
  return { partner_id: id, name, paid_expenses: 0, capital_in: 0, withdrawals: 0, settlements_paid: 0, settlements_received: 0, share: 0, net: 0, net_exact: 0 };
}

/**
 * Partner balances (see the rule above).
 *   paid_expenses / capital_in / withdrawals  totals of what they did
 *   share   their part of all shared movements (+ costs and deposits, - payouts)
 *   net     paid_expenses + capital_in - withdrawals + settlements_paid - settlements_received - share
 */
export function partnerBalances(transactions, plans, partners, opts = {}) {
  const rows = new Map(partners.map((p) => [p.id, emptyRow(p.id, p.name)]));
  const row = (id) => { if (!rows.has(id)) rows.set(id, emptyRow(id, `#${id}`)); return rows.get(id); };
  for (const t of transactions) {
    if (!counts(t, opts.includePending)) continue;
    if (t.kind === 'expense' && t.partner_id) row(t.partner_id).paid_expenses += t.amount;
    else if (t.kind === 'capital_in') row(t.partner_id).capital_in += t.amount;
    else if (t.kind === 'withdrawal') row(t.partner_id).withdrawals += t.amount;
    else if (t.kind === 'settlement') { row(t.partner_id).settlements_paid += t.amount; row(t.to_partner_id).settlements_received += t.amount; }
  }
  for (const e of partnerEntries(transactions, plans, opts)) {
    for (const [pid, p] of e.parts) { row(pid).share += p.share; row(pid).net += p.effect; row(pid).net_exact += p.exact; }
  }
  return [...rows.values()];
}

/**
 * One partner's statement: every movement that changed their balance, with a running total.
 * Movements before `from` are summed into the opening balance, so the closing balance always equals
 * the balance shown on the partner's card (when `to` is today or later).
 */
export function partnerStatement(entries, partnerId, { from = null, to = null } = {}) {
  let opening = 0, running = 0;
  const lines = [];
  for (const e of entries) {
    const p = e.parts.get(partnerId);
    if (!p) continue;
    if (from && e.date < from) { opening += p.effect; continue; }
    if (to && e.date > to) continue;
    if (!lines.length) running = opening;
    running += p.effect;
    const { parts, ...rest } = e;
    lines.push({ ...rest, paid: p.paid, share: p.share, effect: p.effect, balance: running });
  }
  const closing = lines.length ? running : opening;
  return { partner_id: partnerId, from, to, opening, lines, closing,
    totals: { paid: lines.reduce((s, l) => s + l.paid, 0), share: lines.reduce((s, l) => s + l.share, 0), effect: closing - opening } };
}

/**
 * "Even up" by money going INTO the brand ('in': each partner who is behind deposits) or OUT of it
 * ('out': the brand pays back each partner who is ahead). The deposits (or payouts) are recorded as one
 * group, shared exactly, so afterwards every balance is exactly 0.
 *
 *   in:  partner i deposits  d_i = A_i(D) - net_i   (A = allocate by shares, D = total deposits)
 *   out: partner i receives  w_i = net_i + A_i(W)
 * The total is the one nearest the exact unrounded answer for which nobody has a negative amount, so the
 * partner furthest ahead (for 'in') or furthest behind (for 'out') moves no money, and round amounts stay round.
 * @returns { possible, reason?, total, parts: [{partner_id, name, amount}] }
 */
export function evenUpPlan(balances, plan, seed, direction) {
  const sign = direction === 'out' ? -1 : 1; // 'out' is 'in' with the balances mirrored
  const items = plan.items.filter((i) => i.bp > 0);
  const B = items.reduce((s, i) => s + i.bp, 0);
  const bpOf = new Map(items.map((i) => [i.partner_id, i.bp]));
  const nets = balances.map((b) => ({ id: b.partner_id, name: b.name, x: sign * b.net }));
  if (nets.every((n) => n.x === 0)) return { possible: true, total: 0, gap: 0, parts: [] };
  const blocked = nets.filter((n) => !bpOf.has(n.id) && n.x > 0);
  if (blocked.length) {
    return { possible: false, total: 0, gap: Infinity, parts: [], reason: `${blocked.map((n) => n.name).join(', ')} ${blocked.length > 1 ? 'have' : 'has'} no share now, so ${direction === 'out' ? 'they can only be evened up by paying the others directly' : 'they can only be evened up by being paid directly'}. Use "Pay each other".` };
  }
  // Aim: the exact (unrounded) answer, D* = max(x_i * B / bp_i), e.g. exactly 30,000 each, not 29,999.99.
  // Lower bound: a partner's part A_i(D) is below D*bp/B + 1, so A_i(D) >= x_i needs D > (x_i - 1) * B / bp.
  // Every feasible total in a small window is tried and the one nearest D* wins (ties: the smaller).
  const xe = new Map(balances.map((b) => [b.partner_id, sign * (b.net_exact ?? b.net)]));
  // Upper bound that always works: D = max ceil(x_i * B / bp_i) gives every partner floor(D*bp/B) >= x_i.
  let lo = 0, sure = 0, target = 0;
  for (const n of nets) {
    if (!bpOf.has(n.id)) continue;
    const bp = BigInt(bpOf.get(n.id));
    if (n.x > 0) {
      lo = Math.max(lo, Number((BigInt(n.x - 1) * BigInt(B)) / bp) + 1);
      sure = Math.max(sure, Number((BigInt(n.x) * BigInt(B) + bp - 1n) / bp));
    }
    target = Math.max(target, (xe.get(n.id) * B) / bpOf.get(n.id));
  }
  const hi = Math.max(sure, Math.ceil(target) + 2 * nets.length + 2);
  let best = null;
  for (let D = lo; D <= hi; D++) {
    const A = D ? allocate(D, items, seed) : new Map();
    const parts = nets.map((n) => ({ partner_id: n.id, name: n.name, amount: (A.get(n.id) || 0) - n.x }));
    if (parts.some((p) => p.amount < 0)) continue;
    if (parts.reduce((s, p) => s + p.amount, 0) !== D) throw new Error('Even-up maths does not add up');
    // gap = how far each amount is from its exact unrounded value, in piastres (summed)
    const gap = parts.reduce((s, p) => s + Math.abs(p.amount - ((bpOf.get(p.partner_id) || 0) * target / B - xe.get(p.partner_id))), 0);
    if (!best || gap < best.gap - 1e-6 || (Math.abs(gap - best.gap) <= 1e-6 && D < best.total)) best = { gap, total: D, parts };
  }
  if (best) return { possible: true, total: best.total, gap: best.gap, parts: best.parts.filter((p) => p.amount > 0) };
  throw new Error('Could not work out the even-up amounts');
}

/**
 * evenUpPlan for several candidate group ids; returns the one nearest the exact answer
 * (the leftover-piastre rotation decides which piastre goes where).
 */
export function bestEvenUp(balances, plan, direction, groupIds) {
  let best = null;
  for (const group_id of groupIds) {
    const p = evenUpPlan(balances, plan, seedOf(group_id), direction);
    if (!best || (p.possible && (!best.possible || p.gap < best.gap - 1e-6 || (Math.abs(p.gap - best.gap) <= 1e-6 && p.total < best.total)))) best = { ...p, group_id };
  }
  return best;
}

/** Fewest transfers that bring every balance to zero. Debtors pay creditors, largest first. */
export function settleUp(balances) {
  const cred = balances.filter((b) => b.net > 0).map((b) => ({ id: b.partner_id, name: b.name, left: b.net })).sort((a, b) => b.left - a.left);
  const debt = balances.filter((b) => b.net < 0).map((b) => ({ id: b.partner_id, name: b.name, left: -b.net })).sort((a, b) => b.left - a.left);
  const out = [];
  let i = 0, j = 0;
  while (i < debt.length && j < cred.length) {
    const amount = Math.min(debt[i].left, cred[j].left);
    if (amount > 0) out.push({ from_partner_id: debt[i].id, from: debt[i].name, to_partner_id: cred[j].id, to: cred[j].name, amount });
    debt[i].left -= amount; cred[j].left -= amount;
    if (debt[i].left === 0) i++;
    if (cred[j].left === 0) j++;
  }
  return out;
}

/** Account balance = opening + inflows - outflows. */
export function accountBalances(accounts, transactions) {
  const bal = new Map(accounts.map((a) => [a.id, { ...a, inflow: 0, outflow: 0, balance: a.opening_balance || 0 }]));
  const add = (id, v) => { const a = bal.get(id); if (!a) return; if (v > 0) a.inflow += v; else a.outflow -= v; a.balance += v; };
  for (const t of transactions) {
    if (t.deleted_at || t.status !== 'approved') continue;
    switch (t.kind) {
      case 'expense': if (t.account_id) add(t.account_id, -t.amount); break;
      case 'income': case 'sale': case 'capital_in': add(t.account_id, t.amount); break;
      case 'withdrawal': add(t.account_id, -t.amount); break;
      case 'transfer': add(t.account_id, -t.amount); add(t.to_account_id, t.amount); break;
      default: break;
    }
  }
  return [...bal.values()];
}

/**
 * Books check: rules that must always hold. Each result is { key, level: 'ok'|'warn'|'fail', title, detail }.
 * 'fail' means the numbers cannot be trusted until it is fixed; 'warn' means something needs a person.
 */
export function checkBooks({ transactions, accounts, plans, partners }) {
  const out = [];
  const add = (key, level, title, detail = null) => out.push({ key, level, title, detail });
  const live = transactions.filter((t) => !t.deleted_at);

  // 1. Partner balances add up to exactly zero, and each statement ends on its card's balance.
  if (plans.length) {
    const bal = partnerBalances(transactions, plans, partners);
    const sum = bal.reduce((s, b) => s + b.net, 0);
    add('zero_sum', sum === 0 ? 'ok' : 'fail', sum === 0 ? 'Partner balances add up to exactly 0.00' : 'Partner balances do not add up to zero',
      sum === 0 ? 'What one partner is owed is exactly what the others owe.' : `They are off by ${sum} piastres.`);
    const entries = partnerEntries(transactions, plans);
    const bad = bal.filter((b) => partnerStatement(entries, b.partner_id).closing !== b.net);
    add('statements', bad.length ? 'fail' : 'ok', bad.length ? 'Some statements do not match the balances' : 'Every partner statement ends on the balance shown',
      bad.length ? bad.map((b) => b.name).join(', ') : null);
  } else add('zero_sum', 'fail', 'No share plan yet', 'Set the shares in Partners first.');

  // 2. Every expense says where its money came from: exactly one brand account or one partner per row.
  const noSource = live.filter((t) => t.kind === 'expense' && !!t.account_id === !!t.partner_id);
  add('sources', noSource.length ? 'fail' : 'ok', noSource.length ? `${noSource.length} expense rows have no clear source` : 'Every expense says where its money came from',
    noSource.length ? `Rows: ${noSource.map((t) => t.id).join(', ')}` : null);

  // 3. Grouped rows (split expenses, top-ups, pay-backs, profit payouts) are consistent.
  const groups = new Map();
  for (const t of live) if (t.group_id) { if (!groups.has(t.group_id)) groups.set(t.group_id, []); groups.get(t.group_id).push(t); }
  const broken = [];
  for (const [g, rows] of groups) {
    const kinds = new Set(rows.map((t) => t.kind));
    const dates = new Set(rows.map((t) => t.date));
    const statuses = new Set(rows.map((t) => t.status));
    const cats = new Set(rows.map((t) => t.category_id ?? null));
    if (kinds.size > 1 || dates.size > 1 || statuses.size > 1 || (kinds.has('expense') && cats.size > 1)) broken.push(g);
  }
  add('groups', broken.length ? 'fail' : 'ok', broken.length ? `${broken.length} split or grouped entries are inconsistent` : 'Split and grouped entries are consistent',
    broken.length ? 'Their parts have different dates, kinds, categories or approval states.' : null);

  // 4. No brand account is below zero (that means money coming in was not recorded, or the opening balance is missing).
  const neg = accountBalances(accounts, transactions).filter((a) => a.balance < 0);
  add('accounts', neg.length ? 'warn' : 'ok', neg.length ? `${neg.length} account${neg.length > 1 ? 's are' : ' is'} below zero` : 'No brand account is below zero',
    neg.length ? `${neg.map((a) => a.name).join(', ')}: record the money that came in, or set the opening balance.` : null);

  // 5. Expenses waiting for approval are not in any balance yet.
  const pending = live.filter((t) => t.status === 'pending');
  add('pending', pending.length ? 'warn' : 'ok', pending.length ? `${pending.length} expense${pending.length > 1 ? 's are' : ' is'} waiting for approval` : 'Nothing is waiting for approval',
    pending.length ? 'They are not counted in balances, accounts or profit until approved.' : null);
  return out;
}

/**
 * The cost of one item on a date: the latest cost entered on or before that date. Orders before the product's
 * first cost use that first cost (owners usually enter costs after the first sales; without this those sales
 * would count as free and profit would look too high). null only when the product has no cost at all.
 * Same day: a round's cost (source 'batch') wins over a typed one; between typed (manual) and Shopify rows the
 * newer created_at wins. Rows without source count as manual.
 */
const costRank = (c) => (c.source === 'batch' ? 2 : 1);
const createdMs = (c) => (c.created_at ? new Date(c.created_at).getTime() || 0 : 0);
export function costAt(history, date) {
  if (!history || !history.length) return null;
  const sorted = [...history].sort((a, b) => a.effective_from.localeCompare(b.effective_from) || costRank(a) - costRank(b) || createdMs(a) - createdMs(b));
  let chosen = sorted[0];
  for (const c of sorted) if (c.effective_from <= date) chosen = c;
  return chosen?.unit_cost ?? null;
}

// Purposes (see server/purpose.js, the same lists). Kept here so this file stays free of database imports.
const GIFT_KINDS = ['influencer', 'ugc', 'giveaway', 'other_gift'];

/** Not a test, not manually excluded, not cancelled: an order that really happened. */
export const isValidOrder = (o) => !o.test && !o.excluded && !o.cancelled_at;
/** A normal sale (a missing purpose counts as a sale). Sales analysis, customers and marketing use this. */
export const countsAsSale = (o) => isValidOrder(o) && (o.purpose ?? 'sale') === 'sale';
/** Money in: sales and friends & family. */
export const countsInRevenue = (o) => isValidOrder(o) && ['sale', 'friends_family'].includes(o.purpose ?? 'sale');
/** A gift purpose. Cancellation is ignored on purpose: courier fees of a cancelled gift still count. */
export const isGiftOrder = (o) => !o.test && !o.excluded && GIFT_KINDS.includes(o.purpose);
/** Same meaning as countsAsSale; kept because other modules import it under this name. */
export const countsInAnalytics = countsAsSale;

/**
 * Profit & loss for a set of orders and transactions in a date range.
 * Revenue side comes from orders, cost side from COGS (cost history) and approved expenses.
 * Expense categories with pnl_type 'inventory' or 'excluded' are not in the P&L (stock purchases reach it through COGS).
 * Sales (orders, units, AOV) count normal sales only. Friends & family is real revenue with its own sub-line.
 * Gifts (influencer, ugc, giveaway, other_gift) are not sales: their product cost, courier fees and shipping
 * income form the operating line "Gifts & seeding". `shipments` rows are { order_id, fee, return_fee, statement_date };
 * a shipment for a gift order moves its fees out of direct costs into that line.
 */
export function profitAndLoss({ orders, items, costs, transactions, categories, shipments = [], from, to, ctx = null }) {
  const inRange = (d) => d >= from && d <= to;
  const cx = ctx ?? costContext({ costs });
  const itemsBy = new Map();
  for (const it of items) { if (!itemsBy.has(it.order_id)) itemsBy.set(it.order_id, []); itemsBy.get(it.order_id).push(it); }
  const ordersById = new Map(orders.map((o) => [o.id, o]));

  const r = { gross_sales: 0, discounts: 0, refunds: 0, net_sales: 0, shipping_income: 0, revenue: 0, cogs: 0, cogs_missing_units: 0,
    friends_family_revenue: 0, friends_family_orders: 0,
    gross_profit: 0, direct_costs: 0, opex: 0, opex_by_category: [], net_profit: 0, orders: 0, units: 0, aov: 0, gross_margin: 0, net_margin: 0,
    gifts_cost: 0, gifts_product_cost: 0, gifts_courier_fees: 0, gifts_shipping_income: 0, gifts_orders: 0, gifts_missing_units: 0 };
  for (const o of orders) {
    if (!inRange(o.local_date)) continue;
    if (isGiftOrder(o)) {
      if (o.cancelled_at) continue; // nothing was given, so no product cost and no shipping income
      r.gifts_orders += 1;
      r.gifts_shipping_income += o.shipping;
      for (const it of itemsBy.get(o.id) || []) {
        const lc = lineCost(it, o.local_date, cx);
        if (lc.units <= 0) continue;
        r.gifts_product_cost += lc.cost;
        r.gifts_missing_units += lc.missingUnits;
      }
      continue;
    }
    if (!countsInRevenue(o)) continue;
    const friends = !countsAsSale(o);
    if (friends) { r.friends_family_orders += 1; r.friends_family_revenue += o.subtotal - o.discounts - o.refunded + o.shipping; }
    else r.orders += 1;
    r.gross_sales += o.subtotal;
    r.discounts += o.discounts;
    r.shipping_income += o.shipping;
    r.refunds += o.refunded;
    for (const it of itemsBy.get(o.id) || []) {
      const lc = lineCost(it, o.local_date, cx);
      if (lc.units <= 0) continue;
      if (!friends) r.units += lc.units;
      r.cogs += lc.cost;
      r.cogs_missing_units += lc.missingUnits;
    }
  }
  r.net_sales = r.gross_sales - r.discounts - r.refunds;
  r.revenue = r.net_sales + r.shipping_income;

  // Courier fees of gift orders sit inside the statement's courier-fee expense (one per statement, reference
  // 'courier:<statement id>'). They move out of that expense, into Gifts & seeding, before it is bucketed.
  const giftFeesByStatement = new Map();
  for (const s of shipments) {
    if (!s.order_id || s.statement_id == null || !inRange(s.statement_date)) continue;
    if (!isGiftOrder(ordersById.get(s.order_id) || {})) continue;
    giftFeesByStatement.set(s.statement_id, (giftFeesByStatement.get(s.statement_id) || 0) + (s.fee ?? 0) + (s.return_fee ?? 0)); // an unknown (blank) fee adds nothing
  }

  const catBy = new Map(categories.map((c) => [c.id, c]));
  const byCat = new Map();
  const directBy = new Map(); // the direct costs (cogs categories), one line each: they add up to direct_costs
  for (const t of transactions) {
    if (t.kind !== 'expense' || t.deleted_at || t.status !== 'approved' || !inRange(t.date)) continue;
    const cat = catBy.get(t.category_id);
    const type = cat?.pnl_type || 'opex';
    if (type === 'inventory' || type === 'excluded') continue;
    let amount = t.amount;
    const m = /^courier:(\d+)$/.exec(t.reference || '');
    const giftFee = m ? giftFeesByStatement.get(Number(m[1])) : undefined;
    if (t.subtype === 'courier_fees' && giftFee) {
      const moved = Math.min(giftFee, amount);
      amount -= moved;
      r.gifts_courier_fees += moved;
      giftFeesByStatement.set(Number(m[1]), giftFee - moved); // a second expense for the same statement moves only what is left
    }
    if (!amount) continue;
    if (type === 'cogs') {
      r.direct_costs += amount;
      const d = directBy.get(cat.id) || { category_id: cat.id, name: cat.name, color: cat.color || '#6b7280', amount: 0 };
      d.amount += amount; directBy.set(cat.id, d);
      continue;
    }
    r.opex += amount;
    const key = cat?.id ?? 0;
    byCat.set(key, { category_id: key, name: cat?.name || 'Uncategorised', color: cat?.color || '#6b7280', amount: (byCat.get(key)?.amount || 0) + amount });
  }
  r.gifts_cost = r.gifts_product_cost + r.gifts_courier_fees - r.gifts_shipping_income;
  if (r.gifts_cost) {
    r.opex += r.gifts_cost;
    byCat.set('gifts', { category_id: 'gifts', name: 'Gifts & seeding', color: '#111111', amount: r.gifts_cost });
  }
  r.opex_by_category = [...byCat.values()].sort((a, b) => b.amount - a.amount);
  r.direct_by_category = [...directBy.values()].sort((a, b) => b.amount - a.amount);
  r.gross_profit = r.revenue - r.cogs - r.direct_costs;
  r.net_profit = r.gross_profit - r.opex;
  // AOV is per normal sale, so friends & family revenue does not change it.
  r.aov = r.orders ? Math.round((r.revenue - r.friends_family_revenue) / r.orders) : 0;
  r.gross_margin = r.revenue ? r.gross_profit / r.revenue : 0;
  r.net_margin = r.revenue ? r.net_profit / r.revenue : 0;
  return r;
}

/** Parse "1,234.50" / "1234.5" / 1234.5 (EGP) into piastres. Throws on junk. */
export function toPiastres(v) {
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('Invalid amount'); return Math.round(v * 100); }
  const s = String(v ?? '').replace(/[,\s]|EGP|ج\.م/gi, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new Error(`Invalid amount: ${v}`);
  const [i, f = ''] = s.replace('-', '').split('.');
  const p = Number(i) * 100 + Number((f + '00').slice(0, 2));
  return s.startsWith('-') ? -p : p;
}
