// Pure production-round maths (spec A3 to A5). No database access here.
// All money is integer piastres. Every stored value is computed from exact integer
// sums and rounded once, half up, with BigInt, so no intermediate rounding happens.

// Round num/den to the nearest integer, halves away from zero. den must be > 0.
function roundHalfUp(num, den) {
  const n = BigInt(num);
  const d = BigInt(den);
  if (d <= 0n) throw new Error('roundHalfUp: denominator must be positive');
  const neg = n < 0n;
  const a = neg ? -n : n;
  const q = (2n * a + d) / (2n * d);
  return Number(neg ? -q : q);
}

// A3: cost per good piece for each output product.
// lines: [{ amount, product_id | null }]  (null = applies to all outputs)
// outputs: [{ product_id, good }]
// Returns { byProduct: Map<product_id, round_cost>, problems: string[] }.
export function roundCosts(lines, outputs) {
  const problems = [];
  const good = new Map(outputs.map((o) => [o.product_id, BigInt(o.good)]));

  let shared = 0n;
  const own = new Map();
  for (const line of lines) {
    const amount = BigInt(line.amount);
    if (line.product_id == null) {
      shared += amount;
      continue;
    }
    if (!good.has(line.product_id)) {
      problems.push(`Cost line for product ${line.product_id} is not an output of this round; it was not counted.`);
      continue;
    }
    own.set(line.product_id, (own.get(line.product_id) ?? 0n) + amount);
  }

  let G = 0n;
  for (const g of good.values()) G += g;

  for (const pid of own.keys()) {
    if (good.get(pid) === 0n) {
      problems.push(`${pid} has its own cost lines but 0 good pieces: enter the received count or move the lines to "all".`);
    }
  }

  if (G === 0n) {
    problems.push('No good pieces received: the cost per piece cannot be computed.');
    return { byProduct: new Map(), problems };
  }

  const byProduct = new Map();
  for (const [pid, g] of good) {
    if (g <= 0n) continue; // no cost row for a product with no good pieces
    const ownSum = own.get(pid) ?? 0n;
    // shared / G + own / g, as one fraction: (shared*g + own*G) / (G*g)
    byProduct.set(pid, roundHalfUp(shared * g + ownSum * G, G * g));
  }
  return { byProduct, problems };
}

// A4: average cost after a round is received.
// Returns roundCost when old is null or before <= 0; otherwise
// (before*old + received*roundCost) / (before + received), rounded once.
export function averageCost({ before, old, received, roundCost }) {
  if (old == null || before <= 0) return roundCost;
  const b = BigInt(before);
  const r = BigInt(received);
  return roundHalfUp(b * BigInt(old) + r * BigInt(roundCost), b + r);
}

// A5: the cost chain for each product.
// manual:   [{ product_id, effective_from, unit_cost }]   (source manual or shopify)
// receipts: [{ batch_id, product_id, date, before, received, roundCost }]
// Returns one row per batch step (manual rows are not echoed):
//   [{ product_id, effective_from, unit_cost, batch_ids, breakdown: { before, old, received, round_cost, batches } }]
export function costChain({ manual = [], receipts = [] }) {
  const products = [...new Set(receipts.map((r) => r.product_id))].sort();
  const out = [];

  for (const product_id of products) {
    const rs = receipts
      .filter((r) => r.product_id === product_id)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.batch_id - b.batch_id));
    const ms = manual
      .filter((m) => m.product_id === product_id)
      .sort((a, b) => (a.effective_from < b.effective_from ? -1 : a.effective_from > b.effective_from ? 1 : 0));

    // Group receipts by date: each date is one step (spec A5).
    const groups = [];
    for (const r of rs) {
      const last = groups[groups.length - 1];
      if (last && last.date === r.date) last.items.push(r);
      else groups.push({ date: r.date, items: [r] });
    }

    let prev = null; // { date, unit_cost } of the previous step
    for (const { date, items } of groups) {
      const first = items[0]; // lowest batch_id on this date
      const before = first.before;
      const received = items.reduce((s, r) => s + r.received, 0);
      const weighted = items.reduce((s, r) => s + BigInt(r.received) * BigInt(r.roundCost), 0n);

      // old: the newer of the previous step and the latest manual row dated on or before this step.
      // A manual row on the previous step's date loses to the batch row.
      let old = prev ? { date: prev.date, unit: prev.unit_cost } : null;
      let latestManual = null;
      for (const m of ms) if (m.effective_from <= date) latestManual = m;
      if (latestManual && (!old || latestManual.effective_from > old.date)) {
        old = { date: latestManual.effective_from, unit: latestManual.unit_cost };
      }
      const oldCost = old ? old.unit : null;

      let unit_cost;
      if (received === 0) {
        // No good pieces on this date: nothing to average in. Keep the old cost, or the first roundCost.
        unit_cost = oldCost ?? first.roundCost;
      } else if (oldCost == null || before <= 0) {
        unit_cost = roundHalfUp(weighted, received);
      } else {
        unit_cost = roundHalfUp(BigInt(before) * BigInt(oldCost) + weighted, BigInt(before) + BigInt(received));
      }

      const batch_ids = items.map((r) => r.batch_id).sort((a, b) => a - b);
      const step = {
        product_id,
        effective_from: date,
        unit_cost,
        batch_ids,
        breakdown: {
          before,
          old: oldCost,
          received,
          round_cost: received === 0 ? first.roundCost : roundHalfUp(weighted, received),
          batches: batch_ids,
        },
      };
      out.push(step);
      prev = { date, unit_cost };
    }
  }
  return out;
}
