// Test doubles: an in-memory Durable Object storage and a fake Shopify that behaves like the real one
// where it matters (idempotency keys, parameter fingerprints, stock levels, lost replies).
import { PackStock } from '../src/ledger.js';

export class MemStorage {
  constructor() { this.m = new Map(); this.alarm = null; }
  async get(k) { return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async delete(k) { return this.m.delete(k); }
  async list({ prefix = '', start, limit } = {}) {
    let rows = [...this.m].filter(([k]) => k.startsWith(prefix) && (start === undefined || k >= start)).sort(([a], [b]) => (a < b ? -1 : 1));
    if (limit) rows = rows.slice(0, limit);
    return new Map(rows);
  }
  async getAlarm() { return this.alarm; }
  async setAlarm(t) { this.alarm = t; }
  async deleteAlarm() { this.alarm = null; }
}

const COLORS = [['Black Essential Basics', 'Black'], ['White Essential Basics', 'White'], ['Pink Cotton Candy', 'Pink'], ['Blue Cotton Candy', 'Blue'], ['Orange Tropical Society', 'Orange']];

export function makeCatalog() {
  const products = [];
  let n = 1;
  for (const [title, color] of COLORS) {
    const variants = ['S', 'M', 'L'].map((size) => {
      const id = n++;
      return { id: `gid://shopify/ProductVariant/${id}`, title: `${color} / ${size}`, inventoryItem: { id: `gid://shopify/InventoryItem/${id}`, tracked: true } };
    });
    products.push({ title, variants: { nodes: variants } });
  }
  products.push({ title: 'Build Your Own Pack (3 Pack)', variants: { nodes: [{ id: 'gid://shopify/ProductVariant/900', title: 'Default Title', inventoryItem: { id: 'gid://shopify/InventoryItem/900', tracked: false } }] } });
  return products;
}

/** Inventory item id for "Black Essential Basics", "M". */
export function item(products, title, size) {
  const p = products.find((x) => x.title === title);
  return p.variants.nodes.find((v) => v.title.endsWith(`/ ${size}`)).inventoryItem.id;
}

export function packAttrs(...pieces) {
  const a = [{ key: '_pack', value: `Pack of ${pieces.length}` }];
  pieces.forEach((p, i) => a.push({ key: `Item ${i + 1}`, value: p }));
  return a;
}

export class FakeShopify {
  constructor() {
    this.products = makeCatalog();
    this.stock = new Map();
    for (const p of this.products) for (const v of p.variants.nodes) this.stock.set(v.inventoryItem.id, 10);
    this.orders = new Map();
    this.keys = new Map(); // idempotency key -> { fp, reply }
    this.adjustCalls = 0;
    this.applied = 0;
    this.tags = new Map();
    this.hooks = [];
    this.loseNextReply = 0; // apply the change, then fail the HTTP reply (network cut)
    this.failNextAdjust = null; // { status } or { userErrors } or { gqlError }
    this.orderReads = 0;
    this.catalogReads = 0;
    this.tokenCalls = 0;
    this.down = false;
    this.holdOrderRead = null; // a promise: the order is read, then the reply waits for it (slow network)
  }

  addOrder(o) {
    const full = { name: `#${1000 + this.orders.size + 1}`, createdAt: '2026-11-10T10:00:00Z', cancelledAt: null, test: false, tags: [], refunds: [], ...o };
    full.lineItems = { nodes: (o.lines || []).map((l, i) => ({ id: `${o.id}/L${i + 1}`, name: 'Build Your Own Pack (3 Pack)', quantity: 1, currentQuantity: l.quantity ?? 1, ...l })) };
    delete full.lines;
    this.orders.set(o.id, full);
    return full;
  }

  get(id) { return this.orders.get(id); }
  level(title, size) { return this.stock.get(item(this.products, title, size)); }

  refund(orderId, lineIndex, quantity, restockType) {
    const o = this.orders.get(orderId);
    const li = o.lineItems.nodes[lineIndex];
    o.refunds.push({ id: `R${o.refunds.length + 1}`, refundLineItems: { nodes: [{ quantity, restockType, restocked: restockType !== 'NO_RESTOCK', lineItem: { id: li.id } }] } });
    li.currentQuantity -= quantity;
  }

  cancel(orderId, { restock = true } = {}) {
    const o = this.orders.get(orderId);
    o.cancelledAt = '2026-11-10T12:00:00Z';
    // Shopify records the cancellation as a refund of the unfulfilled units.
    const nodes = o.lineItems.nodes.filter((li) => li.currentQuantity > 0).map((li) => ({ quantity: li.currentQuantity, restockType: restock ? 'CANCEL' : 'NO_RESTOCK', restocked: restock, lineItem: { id: li.id } }));
    if (nodes.length) o.refunds.push({ id: `R${o.refunds.length + 1}`, refundLineItems: { nodes } });
    for (const li of o.lineItems.nodes) li.currentQuantity = 0;
  }

  fetch = async (url, init = {}) => {
    if (this.down) throw new Error('network down');
    if (String(url).endsWith('/admin/oauth/access_token')) {
      this.tokenCalls++;
      return Response.json({ access_token: 'tok', expires_in: 86399 });
    }
    const body = init.body;
    const { query, variables } = JSON.parse(body);
    const data = (d) => Response.json({ data: d });

    if (query.includes('AdjustPackStock')) {
      this.adjustCalls++;
      const fp = JSON.stringify(variables.input);
      const seen = this.keys.get(variables.key);
      if (seen) {
        if (seen.fp !== fp) return Response.json({ errors: [{ message: 'The same idempotency key cannot be used with different operation parameters.', extensions: { code: 'IDEMPOTENCY_KEY_PARAMETER_MISMATCH' } }] });
        return Response.json(seen.reply);
      }
      if (this.failNextAdjust) {
        const f = this.failNextAdjust; this.failNextAdjust = null;
        if (f.status) return new Response('oops', { status: f.status });
        if (f.userErrors) return data({ inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: f.userErrors } });
        if (f.gqlError) return Response.json({ errors: [{ message: f.gqlError, extensions: { code: f.code || 'BAD_REQUEST' } }] });
      }
      for (const ch of variables.input.changes) {
        if (!('changeFromQuantity' in ch)) return Response.json({ errors: [{ message: 'changeFromQuantity must be given', extensions: { code: 'BAD_REQUEST' } }] });
        this.stock.set(ch.inventoryItemId, (this.stock.get(ch.inventoryItemId) ?? 0) + ch.delta);
      }
      this.applied++;
      const reply = { data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: `gid://shopify/InventoryAdjustmentGroup/${this.applied}` }, userErrors: [] } } };
      this.keys.set(variables.key, { fp, reply });
      if (this.loseNextReply > 0) { this.loseNextReply--; throw new Error('connection reset'); }
      return Response.json(reply);
    }
    if (query.includes('PackOrder')) {
      this.orderReads++;
      const snap = structuredClone(this.orders.get(variables.id) || null);
      if (this.holdOrderRead) { const h = this.holdOrderRead; this.holdOrderRead = null; await h; }
      return data({ order: snap });
    }
    if (query.includes('PackCatalog')) { this.catalogReads++; return data({ products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: structuredClone(this.products) } }); }
    if (query.includes('PackSweep')) {
      // Honour created_at:>='…' like Shopify does (every fake order counts as recently updated).
      const m = /created_at:>='([^']+)'/.exec(variables.q || '');
      const from = m ? Date.parse(m[1]) : -Infinity;
      const nodes = [...this.orders.values()].filter((o) => Date.parse(o.createdAt) >= from).map((o) => ({ id: o.id }));
      return data({ orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } });
    }
    if (query.includes('PackTag')) {
      const t = this.tags.get(variables.id) || new Set();
      for (const x of variables.tags) t.add(x);
      this.tags.set(variables.id, t);
      const o = this.orders.get(variables.id);
      if (o) o.tags = [...t];
      return data({ tagsAdd: { userErrors: [] } });
    }
    if (query.includes('PackHooks')) return data({ webhookSubscriptions: { nodes: this.hooks } });
    if (query.includes('PackHook(')) {
      const h = { id: `gid://shopify/WebhookSubscription/${this.hooks.length + 1}`, topic: variables.topic, uri: variables.uri };
      this.hooks.push(h);
      return data({ webhookSubscriptionCreate: { webhookSubscription: h, userErrors: [] } });
    }
    if (query.includes('PackLocations')) return data({ locations: { nodes: [{ id: 'gid://shopify/Location/1', name: 'Shop location', isActive: true }] } });
    throw new Error(`fake shopify: unknown query ${query.slice(0, 40)}`);
  };
}

export const ENV = {
  SHOP: 'ivy-test.myshopify.com',
  SHOPIFY_CLIENT_ID: 'id',
  SHOPIFY_CLIENT_SECRET: 'shh-secret',
  ADMIN_KEY: 'admin-key-0123456789',
  LOCATION_ID: 'gid://shopify/Location/1',
  START_AT: '2026-11-10T00:00:00Z',
  DRY_RUN: 'false',
  REFUND_RESTOCK: 'flag',
};

/** A helper object wired to a fake Shopify and a controllable clock. */
export function setup(envOver = {}, { shop = new FakeShopify(), storage = new MemStorage() } = {}) {
  const clock = { t: Date.parse('2026-11-10T10:05:00Z') };
  let n = 0;
  const env = { ...ENV, ...envOver };
  const make = () => new PackStock({ storage }, env, { fetch: shop.fetch, now: () => clock.t, uuid: () => `key-${++n}`, pause: async () => {} });
  const ps = make();
  return { ps, shop, storage, clock, env, make };
}

/** Queue one order and run the alarm, like a webhook followed by the Durable Object waking up. */
export async function hit(ps, orderId, createdAt) {
  await ps.enqueue(orderId, createdAt);
  await ps.alarm();
}
