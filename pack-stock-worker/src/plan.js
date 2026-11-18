// Pure planning: which boxers a Build Your Own pack line holds, and how far Shopify stock is from right.
//
// A pack line stays one "Build Your Own Pack" item in Shopify. The boxers inside are line properties
// written by the theme's pack builder: "Item 1" = "Black Essential Basics (Black / M)", and optionally
// "_vid 1" = the variant id (hidden from customers). Shopify never touches the boxers' stock for these,
// so this helper does: for every pack line, the TARGET is "each chosen boxer is off stock, except units
// that came back". The ledger holds what was already sent; only the difference is sent.

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const variantGid = (v) => (/^gid:\/\//.test(String(v)) ? String(v) : `gid://shopify/ProductVariant/${v}`);

/** The boxers listed on a cart line, in order, or null when the line is not a Build Your Own pack. */
export function packLine(line) {
  const items = [];
  const vids = new Map();
  let isPack = false;
  for (const a of line.customAttributes || []) {
    if (a.key === '_pack') isPack = true;
    let m = /^Item (\d+)$/.exec(a.key);
    if (m && a.value) items.push({ n: Number(m[1]), text: a.value });
    m = /^_vid (\d+)$/.exec(a.key);
    if (m && a.value) vids.set(Number(m[1]), a.value);
  }
  if (!isPack && !items.length) return null;
  return items.sort((a, b) => a.n - b.n).map((i) => ({ text: i.text, vid: vids.get(i.n) || null }));
}

/** Index the store's variants by "Product title (Variant title)" (what the pack builder writes) and by id. */
export function catalogIndex(products) {
  const byText = new Map();
  const byVariant = new Map();
  for (const p of products) {
    for (const v of p.variants?.nodes || []) {
      const e = {
        variantId: v.id,
        inventoryItemId: v.inventoryItem?.id || null,
        tracked: v.inventoryItem?.tracked !== false,
        label: v.title === 'Default Title' ? p.title : `${p.title} (${v.title})`,
      };
      byVariant.set(v.id, e);
      const k = norm(e.label);
      byText.set(k, byText.has(k) ? null : e); // two variants with the same name: ambiguous, never guess
    }
  }
  return { byText, byVariant };
}

export function resolvePiece(piece, cat) {
  if (piece.vid) {
    const e = cat.byVariant.get(variantGid(piece.vid));
    if (e) return e;
  }
  return cat.byText.get(norm(piece.text)) || null;
}

/** True when some pack line still has to be matched to real products (so the catalog must be loaded). */
export function needsCatalog(order, ledger) {
  return (order.lineItems?.nodes || []).some((li) => !ledger.lines?.[li.id] && packLine(li));
}

const RESTOCKED = new Set(['RETURN', 'CANCEL', 'LEGACY_RESTOCK']);

/**
 * order: Shopify Order (id, name, cancelledAt, lineItems.nodes[{ id, quantity, currentQuantity, customAttributes }],
 *        refunds[{ refundLineItems.nodes[{ quantity, restockType, restocked, lineItem { id } }] }])
 * ledger: { lines: { lineId: [{ variantId, inventoryItemId, count, label }] }, applied: { key: { n, inventoryItemId, label } } }
 * cat: catalogIndex(...) or null (only needed for lines not matched yet)
 * refundMode: 'flag' = a refunded unit comes back only when Shopify marks it restocked; 'always' = every refunded unit comes back.
 *
 * Returns { lines, changes: [{ k, delta, inventoryItemId, label, reverse? }], problems: [{ type, text }] }.
 * A line is matched once and then frozen in the ledger, so renaming a product later never moves stock.
 */
export function planOrder({ order, ledger, cat, refundMode = 'flag' }) {
  const lines = { ...(ledger.lines || {}) };
  const decisions = { ...(ledger.refunds || {}) };
  const problems = [];
  const refunded = new Map(); // line id -> refunded units
  const refundLines = new Map(); // line id -> [{ dk, quantity, flagged }]
  (order.refunds || []).forEach((r, ri) => {
    for (const rl of r.refundLineItems?.nodes || []) {
      const id = rl.lineItem?.id;
      if (!id) continue;
      refunded.set(id, (refunded.get(id) || 0) + rl.quantity);
      if (!refundLines.has(id)) refundLines.set(id, []);
      refundLines.get(id).push({ dk: `${r.id || `r${ri}`}|${id}`, quantity: rl.quantity, flagged: !!(rl.restocked || RESTOCKED.has(rl.restockType)) });
    }
  });
  // Each refund is decided once, under the rule in force when it was first seen, and remembered.
  // Changing the refund rule later only affects new refunds, so stock never moves twice.
  const restockedUnits = (lineId) => {
    let n = 0;
    for (const x of refundLines.get(lineId) || []) {
      if (decisions[x.dk] == null) decisions[x.dk] = refundMode === 'always' || x.flagged ? x.quantity : 0;
      n += decisions[x.dk];
    }
    return n;
  };

  const target = new Map();
  for (const li of order.lineItems?.nodes || []) {
    let parts = lines[li.id];
    if (!parts) {
      const pieces = packLine(li);
      if (!pieces) continue;
      if (!pieces.length) { problems.push({ type: 'empty', text: `${li.name || 'Pack'}: no boxers listed on the line` }); continue; }
      if (!cat) { problems.push({ type: 'catalog', text: 'Could not read the products from Shopify' }); continue; }
      const byVariant = new Map();
      let ok = true;
      for (const pc of pieces) {
        const e = resolvePiece(pc, cat);
        if (!e) { ok = false; problems.push({ type: 'unmatched', text: `No product called "${pc.text}"` }); continue; }
        if (!e.inventoryItemId || !e.tracked) { ok = false; problems.push({ type: 'untracked', text: `${e.label} does not track stock in Shopify` }); continue; }
        const cur = byVariant.get(e.variantId) || { variantId: e.variantId, inventoryItemId: e.inventoryItemId, count: 0, label: e.label };
        cur.count += 1;
        byVariant.set(e.variantId, cur);
      }
      if (!ok) continue; // a half-matched pack is left alone (nothing moved) until it can be matched in full
      parts = [...byVariant.values()];
      lines[li.id] = parts;
    }
    const q = li.quantity || 0;
    const refAll = refunded.get(li.id) || 0;
    // Units taken off the order by an order edit (not by a refund) never left the shelf.
    const removed = Math.max(0, q - (li.currentQuantity ?? q) - refAll);
    const back = Math.min(refAll, restockedUnits(li.id));
    const kept = order.cancelledAt ? 0 : Math.max(0, q - back - removed); // a cancelled order puts every boxer back
    for (const p of parts) target.set(`${li.id}|${p.variantId}`, { want: -p.count * kept, inventoryItemId: p.inventoryItemId, label: p.label });
  }

  const applied = ledger.applied || {};
  const changes = [];
  for (const [k, t] of target) {
    const delta = t.want - (applied[k]?.n || 0);
    if (delta) changes.push({ k, delta, inventoryItemId: t.inventoryItemId, label: t.label });
  }
  for (const [k, a] of Object.entries(applied)) {
    if (!target.has(k) && a.n) changes.push({ k, delta: -a.n, inventoryItemId: a.inventoryItemId, label: a.label, reverse: true });
  }
  const seen = new Set();
  return { lines, refunds: decisions, changes, problems: problems.filter((p) => !seen.has(p.text) && seen.add(p.text)) };
}

/** One Shopify stock change for the whole order; null when the deltas cancel out. Stable order = stable body. */
export function buildRequest(changes, locationId) {
  const by = new Map();
  for (const c of changes) by.set(c.inventoryItemId, (by.get(c.inventoryItemId) || 0) + c.delta);
  const list = [...by]
    .filter(([, d]) => d !== 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([inventoryItemId, delta]) => ({ delta, inventoryItemId, locationId, changeFromQuantity: null }));
  return list.length ? { name: 'available', reason: 'correction', changes: list } : null;
}

/** Record changes Shopify accepted. */
export function commit(ledger, entries) {
  const applied = { ...(ledger.applied || {}) };
  for (const e of entries) {
    const prev = applied[e.k]?.n || 0;
    applied[e.k] = { n: prev + e.delta, inventoryItemId: e.inventoryItemId, label: e.label };
  }
  return { ...ledger, applied };
}
