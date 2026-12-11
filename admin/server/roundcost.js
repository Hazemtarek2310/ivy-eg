// Production rounds, database side (spec A3 to A5). Turns the received rounds of a product, and its typed and
// Shopify cost rows, into the round rows of product_costs (source 'batch') and into batch_outputs round_cost / new_avg.
// The maths is in rounds.js; this file only loads and writes. Every function takes a transaction handle `t`.
import { roundCosts, costChain } from './rounds.js';
import { assertOpenIn } from './locks.js';
import { HttpError } from './http.js';

/**
 * Round cost per output of one round (integer piastres per good piece).
 * Outputs whose product was removed (product_id null) are skipped: cost lines that apply to all outputs divide
 * over the good pieces of the remaining real products only. A line that applied to one product, when that product
 * is removed, is set to "all" by the foreign key (ON DELETE SET NULL), so it divides over the remaining products too.
 */
export function roundCostFor(lines, outputs) {
  const real = outputs.filter((o) => o.product_id != null).map((o) => ({ product_id: o.product_id, good: Number(o.good ?? 0) }));
  return roundCosts(lines.map((l) => ({ amount: Number(l.amount), product_id: l.product_id ?? null })), real);
}

/**
 * Everything the chain needs for these products: the receipts of every received, non-legacy round that has one of
 * them, the typed and Shopify rows (in the order costAt uses), and the cost steps. A round with cost problems
 * cannot feed the chain, so it refuses (the whole change rolls back).
 */
export async function loadChain(t, productIds) {
  const rounds = (await t.query(
    `select distinct b.id, b.name, b.received_at from batches b join batch_outputs o on o.batch_id = b.id
     where b.status = 'received' and b.legacy = false and b.received_at is not null and o.product_id = any($1::text[])
     order by b.received_at, b.id`, [productIds])).rows;
  const receipts = [];
  const names = new Map();
  for (const rd of rounds) {
    names.set(rd.id, rd.name);
    const lines = (await t.query('select amount, product_id from batch_costs where batch_id = $1', [rd.id])).rows;
    const outs = (await t.query('select product_id, good, before_qty from batch_outputs where batch_id = $1', [rd.id])).rows;
    const { byProduct, problems } = roundCostFor(lines, outs);
    if (problems.length) throw new HttpError(400, `${rd.name}: ${problems.join(' ')}`);
    for (const o of outs) {
      if (o.product_id == null || !productIds.includes(o.product_id) || !(Number(o.good) > 0)) continue;
      const roundCost = byProduct.get(o.product_id);
      if (roundCost === undefined) throw new HttpError(400, `${rd.name}: no cost per piece for one of its products`);
      receipts.push({ batch_id: rd.id, product_id: o.product_id, date: rd.received_at, before: Number(o.before_qty ?? 0), received: Number(o.good), roundCost });
    }
  }
  const manual = (await t.query(
    `select product_id, effective_from, unit_cost, source, created_at from product_costs
     where source <> 'batch' and product_id = any($1::text[]) order by effective_from, created_at, id`, [productIds])).rows
    .map((m) => ({ product_id: m.product_id, effective_from: m.effective_from, unit_cost: Number(m.unit_cost) }));
  return { steps: costChain({ manual, receipts }), receipts, names };
}

/**
 * Rewrites the round rows of these products from `fromDate` on (spec A5). Deletes the batch rows dated on or after
 * that date, rebuilds them from the chain, and writes batch_outputs.round_cost / new_avg. Every date deleted or written
 * must be in an open month: assertOpenIn throws otherwise, and the caller's transaction rolls back.
 */
export async function recomputeProductCosts(t, productIds, fromDate) {
  const pids = [...new Set(productIds.filter((x) => x != null))];
  if (!pids.length) return;
  if (!fromDate) throw new Error('recomputeProductCosts needs the date to recompute from');
  const { steps, receipts, names } = await loadChain(t, pids);
  const deleted = (await t.query(
    "select effective_from from product_costs where source = 'batch' and product_id = any($1::text[]) and effective_from >= $2",
    [pids, fromDate])).rows.map((r) => r.effective_from);
  const writes = steps.filter((s) => s.effective_from >= fromDate);
  await assertOpenIn(t, ...deleted, ...writes.map((s) => s.effective_from));

  await t.query("delete from product_costs where source = 'batch' and product_id = any($1::text[]) and effective_from >= $2", [pids, fromDate]);
  for (const s of writes) {
    const note = `Round · ${s.batch_ids.map((id) => names.get(id)).join(', ')}`.slice(0, 200);
    await t.query(
      "insert into product_costs(product_id, effective_from, unit_cost, breakdown, note, source, batch_id) values ($1,$2,$3,$4,$5,'batch',$6)",
      [s.product_id, s.effective_from, s.unit_cost, JSON.stringify(s.breakdown), note, s.batch_ids[0]]);
  }

  // Round cost and new average on each output. Outputs that do not count (not received, legacy) stay empty.
  await t.query('update batch_outputs set round_cost = null, new_avg = null where product_id = any($1::text[])', [pids]);
  const avgAt = new Map(steps.map((s) => [`${s.product_id}|${s.effective_from}`, s.unit_cost]));
  for (const r of receipts) {
    await t.query('update batch_outputs set round_cost = $1, new_avg = $2 where batch_id = $3 and product_id = $4',
      [r.roundCost, avgAt.get(`${r.product_id}|${r.date}`), r.batch_id, r.product_id]);
  }
}
