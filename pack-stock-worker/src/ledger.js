// The one Durable Object that does the work. Every webhook only marks an order "dirty"; an alarm then
// reconciles dirty orders one at a time, so two webhooks for the same order (a cancel sends several)
// can never both send the same change.
//
// Storage keys (only ever added to; never renamed, so live data keeps working):
//   order:<gid>   ledger { name, version, lines, applied, refunds, pending, check, problems, tagged, ignored }
//   dirty:<gid>   { at, token } queued for a run
//   flag:<gid>    { name, kind: 'problem' | 'check', at } orders that need a look
//   move:<iso>:<gid>  { at, orderId, order, kind, changes: [{ label, delta }] } every change Shopify accepted
//   log           last 100 events
//   settings      { mode, start_at, refund_mode, updated_at } set from the screen; overrides wrangler.toml
//   origin        the helper's public URL (saved by /setup, used to keep webhooks registered)
import { planOrder, buildRequest, commit, needsCatalog, catalogIndex } from './plan.js';
import { client, sendAdjust, loadCatalog, ORDER_QUERY, SWEEP_QUERY, TAG_MUTATION, HOOKS_QUERY, HOOK_CREATE, LOCATIONS_QUERY, adjustBody } from './shopify.js';

export const TOPICS = ['ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_CANCELLED', 'ORDERS_EDITED', 'REFUNDS_CREATE'];
export const CHECK_TAG = 'pack-stock-check';
export const MODES = ['live', 'preview', 'paused'];
const KEY_LIFETIME_MS = 23 * 3600_000; // Shopify remembers an idempotency key for 24h; stay inside that
const SWEEP_HOURS = 48;
const CATALOG_TTL_MS = 5 * 60_000;
const LOCATIONS_TTL_MS = 3600_000;

const json = (x, status = 200) => new Response(JSON.stringify(x, null, 2), { status, headers: { 'Content-Type': 'application/json' } });
const sign = (n) => (n > 0 ? `+${n}` : `${n}`);
class Refusal extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const CAIRO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
const cairoDay = (ms) => CAIRO_DAY.format(new Date(ms)); // one formatter, made once (keeps the overview cheap)

export class PackStock {
  constructor(state, env, deps = {}) {
    this.storage = state.storage;
    this.env = env;
    this.now = deps.now || (() => Date.now());
    this.uuid = deps.uuid || (() => crypto.randomUUID());
    this.sh = client(env, deps.fetch || ((...a) => fetch(...a)), deps.pause ? { pause: deps.pause } : {});
    this.chain = Promise.resolve();
    this.catalog = null;
    this.locations = null;
  }

  /** Run one job at a time inside this object, even across awaits on the network. */
  serial(fn) {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  /** Settings from the screen win; wrangler.toml gives the starting values. Always await this. */
  async config() {
    const e = this.env;
    const s = (await this.storage.get('settings')) || {};
    const start = s.start_at !== undefined ? s.start_at : (e.START_AT || null);
    const mode = MODES.includes(s.mode) ? s.mode : (e.DRY_RUN === 'false' ? 'live' : 'preview');
    const refundMode = s.refund_mode || (e.REFUND_RESTOCK === 'always' ? 'always' : 'flag');
    const missing = [];
    if (!e.SHOP) missing.push('SHOP');
    if (!e.SHOPIFY_CLIENT_SECRET) missing.push('SHOPIFY_CLIENT_SECRET'); // also checks every webhook's signature
    if (!e.SHOPIFY_ACCESS_TOKEN && !e.SHOPIFY_CLIENT_ID) missing.push('SHOPIFY_CLIENT_ID');
    if (!start || Number.isNaN(Date.parse(start))) missing.push('START_AT');
    if (mode === 'live' && !e.LOCATION_ID) missing.push('LOCATION_ID');
    return {
      ok: missing.length === 0,
      missing,
      mode,
      dryRun: mode === 'preview',
      paused: mode === 'paused',
      pausedFrom: mode === 'paused' ? (s.paused_from || 'live') : null,
      start,
      refundMode,
      location: e.LOCATION_ID || null,
      source: { mode: s.mode ? 'screen' : 'wrangler.toml', start: s.start_at !== undefined ? 'screen' : 'wrangler.toml', refund: s.refund_mode ? 'screen' : 'wrangler.toml' },
      updatedAt: s.updated_at || null,
    };
  }

  async fetch(req) {
    const url = new URL(req.url);
    const body = async () => (req.method === 'GET' ? {} : await req.json().catch(() => ({})));
    try {
      switch (url.pathname) {
        case '/enqueue': { const b = await body(); return json(await this.enqueue(b.orderId, b.createdAt)); }
        case '/sweep': return json(await this.serial(() => this.sweep()));
        case '/status': return json(await this.status());
        case '/overview': return json(await this.overview(Number(url.searchParams.get('days')) || 30));
        case '/setup': return json(await this.serial(() => this.setup(url.searchParams.get('origin'))));
        case '/settings': { const b = await body(); return json(await this.serial(() => this.updateSettings(b))); }
        case '/resolve': { const b = await body(); return json(await this.serial(() => this.resolve(b))); }
        case '/retry': { const b = await body(); return json(await this.serial(() => this.retry(b))); }
        case '/dismiss': { const b = await body(); return json(await this.serial(() => this.dismiss(b))); }
        default: return json({ error: 'not found' }, 404);
      }
    } catch (e) {
      return json({ error: e.message }, e.status || 500);
    }
  }

  async enqueue(orderId, createdAt) {
    if (!orderId) return { ignored: 'no order' };
    const cfg = await this.config();
    if (!cfg.start) return { ignored: 'not switched on (START_AT is empty)' };
    // Orders placed before the start are never touched, unless this helper already changed stock for them.
    if (createdAt && Date.parse(createdAt) < Date.parse(cfg.start) && !(await this.storage.get(`order:${orderId}`))) return { ignored: 'placed before the start' };
    await this.markDirty(orderId);
    // While paused, orders are only queued; resuming runs them.
    if (!cfg.paused && (await this.storage.getAlarm()) == null) await this.storage.setAlarm(this.now() + 500);
    return { queued: orderId };
  }

  /** A fresh token each time, so an event that arrives while the order is being worked on is never lost. */
  async markDirty(orderId) {
    await this.storage.put(`dirty:${orderId}`, { at: this.now(), token: `${this.now()}-${Math.random().toString(36).slice(2)}` });
  }

  async alarm() {
    const r = await this.serial(() => this.processDirty());
    if (r.paused || r.missing) return; // resumes when switched back on / set up
    if (!r.remaining && (await this.storage.list({ prefix: 'dirty:' })).size) {
      await this.storage.setAlarm(this.now() + 500); // something arrived while this run was busy
    } else if (r.remaining) {
      const attempt = ((await this.storage.get('retry')) || 0) + 1;
      await this.storage.put('retry', attempt);
      await this.storage.setAlarm(this.now() + Math.min(3600_000, 30_000 * 2 ** Math.min(attempt, 7)));
    } else {
      await this.storage.delete('retry');
    }
  }

  async processDirty() {
    const cfg = await this.config();
    const dirty = await this.storage.list({ prefix: 'dirty:' });
    if (!cfg.ok) return { remaining: 0, waiting: dirty.size, missing: cfg.missing }; // kept until it's set up
    if (cfg.paused) return { remaining: 0, waiting: dirty.size, paused: true };
    let done = 0;
    let remaining = 0;
    const results = [];
    for (const [k, mark] of dirty) {
      const id = k.slice('dirty:'.length);
      try {
        results.push({ order: id, ...(await this.reconcile(id, cfg)) });
        const now = await this.storage.get(k);
        if (now?.token === mark?.token) await this.storage.delete(k); // marked again meanwhile: keep it for another pass
        done++;
      } catch (e) {
        remaining++;
        results.push({ order: id, error: e.message, retry: true });
        await this.log({ orderId: id, order: id, action: 'retry', note: e.message });
      }
    }
    return { done, remaining, results };
  }

  async reconcile(orderId, cfg) {
    cfg ??= await this.config();
    const key = `order:${orderId}`;
    let L = (await this.storage.get(key)) || { name: null, version: 0, lines: {}, applied: {}, refunds: {}, pending: null, check: null, problems: [], tagged: false };
    if (L.ignored) return { ignored: 'handled by a person' };

    // 1. A change from an interrupted run is finished first, with the same key and the same text.
    if (L.pending) {
      if (this.now() - L.pending.at > KEY_LIFETIME_MS) {
        L.check = { at: this.now(), entries: L.pending.entries, note: 'A stock change was interrupted more than a day ago. Check these boxers in Shopify, then mark it done or not done.' };
        L.pending = null;
        await this.save(key, L);
        await this.tag(orderId, L);
        await this.log({ orderId, order: L.name || orderId, action: 'check', note: L.check.note });
        return { check: true };
      }
      const { body, entries } = L.pending;
      try {
        await sendAdjust(this.sh, body);
        L = { ...commit(L, entries), pending: null, version: L.version + 1 };
        await this.save(key, L);
        await this.recordMove(orderId, L.name, entries, 'sent');
        await this.log({ orderId, order: L.name || orderId, action: 'sent', changes: entries, note: 'finished an interrupted change', moved: true });
      } catch (e) {
        if (!e.definitive) throw e; // still unknown: keep it pending and try again later
        L = { ...L, pending: null, problems: [...L.problems, { type: 'refused', text: e.message }] };
        await this.save(key, L);
        await this.log({ orderId, order: L.name || orderId, action: 'refused', note: e.message });
      }
    }
    if (L.check) return { blocked: 'waiting for a person to check it' };

    // 2. Read the order as it is now and work out where its boxers' stock should be.
    const d = await this.sh.gql(ORDER_QUERY, { id: orderId });
    const order = d?.order;
    if (!order) return { ignored: 'order not found' };
    const touched = L.version > 0 || Object.keys(L.applied).length > 0;
    if (!touched && Date.parse(order.createdAt) < Date.parse(cfg.start)) return { ignored: 'placed before the start' };

    let cat = null;
    if (needsCatalog(order, L)) cat = await this.loadCatalog();
    const plan = planOrder({ order, ledger: L, cat, refundMode: cfg.refundMode });
    L = { ...L, name: order.name, lines: plan.lines, refunds: plan.refunds, problems: plan.problems };
    const entries = plan.changes.map(({ k, delta, inventoryItemId, label }) => ({ k, delta, inventoryItemId, label }));

    if (!entries.length) {
      await this.save(key, L);
      await this.tag(orderId, L, order.tags);
      return { changes: 0, problems: plan.problems.length };
    }

    if (cfg.dryRun) {
      const sig = JSON.stringify(entries);
      if (L.lastPreview !== sig) {
        L.lastPreview = sig;
        await this.log({ orderId, order: order.name, action: 'preview', changes: entries, note: 'Preview only: nothing was sent to Shopify' });
      }
      await this.save(key, L);
      return { preview: entries.length };
    }

    const input = buildRequest(entries, this.env.LOCATION_ID);
    if (!input) { // e.g. a boxer moved from one line to another: the totals cancel out
      L = { ...commit(L, entries), version: L.version + 1 };
      await this.save(key, L);
      return { changes: 0 };
    }
    const body = adjustBody(input, this.uuid());
    L = { ...L, pending: { body, entries, at: this.now() } };
    await this.save(key, L); // written down BEFORE sending, so a crash can't lose track of it
    try {
      await sendAdjust(this.sh, body);
      L = { ...commit(L, entries), pending: null, version: L.version + 1 };
      await this.save(key, L);
      await this.recordMove(orderId, order.name, entries, 'sent');
      await this.log({ orderId, order: order.name, action: 'sent', changes: entries, moved: true });
    } catch (e) {
      if (!e.definitive) throw e; // unknown outcome: stays pending, retried with the same key
      L = { ...L, pending: null, problems: [...L.problems, { type: 'refused', text: e.message }] };
      await this.save(key, L);
      await this.log({ orderId, order: order.name, action: 'refused', changes: entries, note: e.message });
    }
    await this.tag(orderId, L, order.tags);
    return { changes: entries.length };
  }

  async loadCatalog() {
    if (this.catalog && this.now() - this.catalog.at < CATALOG_TTL_MS) return this.catalog.index;
    const index = catalogIndex(await loadCatalog(this.sh));
    this.catalog = { at: this.now(), index };
    return index;
  }

  async save(key, L) {
    await this.storage.put(key, L);
    const id = key.slice('order:'.length);
    if (L.check) await this.storage.put(`flag:${id}`, { name: L.name, kind: 'check', at: this.now(), note: L.check.note, entries: L.check.entries });
    else if (L.problems?.length && !L.ignored) await this.storage.put(`flag:${id}`, { name: L.name, kind: 'problem', at: this.now(), problems: L.problems });
    else await this.storage.delete(`flag:${id}`);
  }

  /** Put a tag on orders that need a person, so the owners see them in Shopify's order list. Best effort. */
  async tag(orderId, L, tags = []) {
    if (!(L.problems?.length || L.check) || L.tagged || tags?.includes?.(CHECK_TAG)) return;
    try {
      await this.sh.gql(TAG_MUTATION, { id: orderId, tags: [CHECK_TAG] });
      await this.storage.put(`order:${orderId}`, { ...L, tagged: true });
    } catch { /* the screen still lists it */ }
  }

  /** Every change Shopify accepted, kept for the overview numbers. */
  async recordMove(orderId, name, entries, kind) {
    const at = new Date(this.now()).toISOString();
    const id = `${at}:${orderId}:${Math.random().toString(36).slice(2, 10)}`; // unique even within one millisecond
    await this.storage.put(`move:${id}`, { at, orderId, order: name, kind, changes: entries.map((e) => ({ label: e.label, delta: e.delta })) });
  }

  async log(entry) {
    const log = (await this.storage.get('log')) || [];
    log.unshift({
      at: new Date(this.now()).toISOString(),
      ...entry,
      changes: entry.changes?.map((c) => `${c.label} ${sign(c.delta)}`),
    });
    await this.storage.put('log', log.slice(0, 100));
  }

  /** Hourly safety net: re-check every order changed in the last two days (a webhook can go missing). */
  async sweep() {
    const cfg = await this.config();
    if (!cfg.ok) return { skipped: `not set up yet: ${cfg.missing.join(', ')}` };
    if (cfg.paused) return { skipped: 'paused' };
    const origin = await this.storage.get('origin');
    let hooks = null;
    if (origin) { try { hooks = await this.ensureWebhooks(origin); } catch (e) { hooks = { error: e.message }; } }
    // Every order changed in the last two days, whatever its date: the start can move later, and orders the
    // helper already changed must still be caught (reconcile ignores untouched orders from before the start).
    const q = `updated_at:>='${new Date(this.now() - SWEEP_HOURS * 3600_000).toISOString()}'`;
    let cursor = null;
    let queued = 0;
    for (let page = 0; page < 10; page++) {
      const d = await this.sh.gql(SWEEP_QUERY, { q, cursor });
      for (const n of d.orders.nodes) { await this.markDirty(n.id); queued++; }
      if (!d.orders.pageInfo.hasNextPage) break;
      cursor = d.orders.pageInfo.endCursor;
    }
    const run = await this.processDirty();
    if (run.remaining && (await this.storage.getAlarm()) == null) await this.storage.setAlarm(this.now() + 60_000);
    return { queued, ...run, hooks };
  }

  async ensureWebhooks(origin) {
    const uri = `${origin.replace(/\/$/, '')}/webhooks`;
    const d = await this.sh.gql(HOOKS_QUERY);
    const have = new Set(d.webhookSubscriptions.nodes.filter((n) => n.uri === uri).map((n) => n.topic));
    const created = [];
    for (const topic of TOPICS) {
      if (have.has(topic)) continue;
      const r = await this.sh.gql(HOOK_CREATE, { topic, uri });
      const errs = r.webhookSubscriptionCreate.userErrors;
      if (errs?.length) throw new Error(`Could not subscribe to ${topic}: ${errs.map((e) => e.message).join('; ')}`);
      created.push(topic);
    }
    return { uri, created, existing: [...have] };
  }

  async setup(origin) {
    if (!origin) throw new Error('origin missing');
    await this.storage.put('origin', origin);
    const hooks = await this.ensureWebhooks(origin);
    const loc = await this.sh.gql(LOCATIONS_QUERY);
    return { hooks, locations: loc.locations.nodes, config: await this.config() };
  }

  async locationName() {
    if (!this.env.LOCATION_ID) return null;
    if (!this.locations || this.now() - this.locations.at > LOCATIONS_TTL_MS) {
      try {
        const d = await this.sh.gql(LOCATIONS_QUERY);
        this.locations = { at: this.now(), list: d.locations.nodes };
      } catch { return null; }
    }
    return this.locations.list.find((l) => l.id === this.env.LOCATION_ID)?.name || null;
  }

  /** Change settings from the screen. Guards: going live moves the start to now; moving it earlier needs a confirm. */
  async updateSettings(b = {}) {
    const cur = await this.config();
    const s = { ...((await this.storage.get('settings')) || {}) };
    const notes = [];
    if (b.start_at !== undefined && b.start_at !== null) {
      const t = Date.parse(b.start_at);
      if (Number.isNaN(t)) throw new Refusal('That start time could not be read.');
      if (cur.start && t < Date.parse(cur.start) && !b.confirm_earlier) {
        throw new Refusal('An earlier start would also take boxers off for orders placed before the current start, which may have been corrected by hand already. Tick the confirm box to do it anyway.', 409);
      }
      s.start_at = new Date(t).toISOString();
      notes.push(`start set to ${s.start_at}`);
    }
    if (b.mode !== undefined) {
      if (!MODES.includes(b.mode)) throw new Refusal('Unknown mode.');
      const wasPreview = cur.mode === 'preview' || (cur.mode === 'paused' && cur.pausedFrom === 'preview');
      if (b.mode === 'preview' && !wasPreview) {
        // Once live, preview would drop real cancellations and skip real orders. Use Paused instead.
        throw new Refusal('Preview is only for before going live. To stop for a while, use Paused: orders wait and are handled when you resume.', 409);
      }
      if (b.mode === 'paused' && cur.mode !== 'paused') s.paused_from = cur.mode; // so Resume returns to it
      if (b.mode === 'live' && wasPreview && (b.start_at === undefined || b.start_at === null)) {
        // Orders from the preview period were never changed by the helper (and may have been fixed by hand).
        s.start_at = new Date(this.now()).toISOString();
        notes.push('start moved to now');
      }
      s.mode = b.mode;
      notes.push(`mode ${b.mode}`);
    }
    if (b.refund_mode !== undefined) {
      if (!['flag', 'always'].includes(b.refund_mode)) throw new Refusal('Unknown refund rule.');
      s.refund_mode = b.refund_mode;
      notes.push(`refund rule ${b.refund_mode === 'always' ? 'every refund' : 'only restocked refunds'} (from new refunds on)`);
    }
    if (!notes.length) return { config: cur };
    s.updated_at = new Date(this.now()).toISOString();
    await this.storage.put('settings', s);
    await this.log({ action: 'settings', note: `Changed on the screen: ${notes.join(', ')}` });
    const next = await this.config();
    if (cur.paused && !next.paused && (await this.storage.list({ prefix: 'dirty:' })).size) await this.storage.setAlarm(this.now() + 500);
    return { config: next };
  }

  /** A person checked an interrupted change in Shopify: applied = true if the stock did change. */
  async resolve({ orderId, applied }) {
    const key = `order:${orderId}`;
    const L = await this.storage.get(key);
    if (!L?.check) throw new Refusal('Nothing to resolve for this order.', 404);
    let next = applied ? commit(L, L.check.entries) : { ...L };
    next = { ...next, check: null, version: L.version + 1 };
    await this.save(key, next);
    if (applied) await this.recordMove(orderId, L.name, L.check.entries, 'resolved');
    await this.log({ orderId, order: L.name || orderId, action: 'resolved', note: applied ? 'marked as done in Shopify' : 'marked as not done' });
    await this.markDirty(orderId);
    return await this.processDirty();
  }

  /** Try an order again now (e.g. after fixing a product's name or stock tracking). */
  async retry({ orderId }) {
    if (!orderId) throw new Refusal('No order given.');
    await this.markDirty(orderId);
    const r = await this.processDirty();
    return { ...r, flag: (await this.storage.get(`flag:${orderId}`)) || null };
  }

  /** A person fixed this order's stock by hand: never touch it again. */
  async dismiss({ orderId }) {
    const key = `order:${orderId}`;
    const L = await this.storage.get(key);
    if (!L) throw new Refusal('Unknown order.', 404);
    if (L.pending) throw new Refusal('A change for this order is still being sent. Try again in a minute.', 409);
    const next = { ...L, ignored: true, problems: [], check: null };
    await this.save(key, next);
    await this.log({ orderId, order: L.name || orderId, action: 'dismissed', note: 'Fixed by hand; the helper will leave this order alone' });
    return { ok: true };
  }

  async status() {
    const flags = [...(await this.storage.list({ prefix: 'flag:' })).entries()].map(([k, v]) => ({ order_id: k.slice(5), ...v }));
    return {
      config: await this.config(),
      location_name: await this.locationName(),
      origin: (await this.storage.get('origin')) || null,
      waiting: (await this.storage.list({ prefix: 'dirty:' })).size,
      needs_a_look: flags,
      log: (await this.storage.get('log')) || [],
    };
  }

  /** Moves recorded before the screen existed are rebuilt once from the log (it has every 'sent' entry). */
  async backfillMoves() {
    if (await this.storage.get('moves_backfilled')) return;
    const log = (await this.storage.get('log')) || [];
    for (const x of log) {
      if (x.action !== 'sent' || x.moved || !x.changes?.length) continue; // only entries from before history existed
      const changes = x.changes.map((c) => { const m = /^(.*) ([+-]\d+)$/.exec(c); return m ? { label: m[1], delta: Number(m[2]) } : null; }).filter(Boolean);
      await this.storage.put(`move:${x.at}:${x.orderId || x.order}:log`, { at: x.at, orderId: x.orderId || null, order: x.order, kind: 'sent', changes });
    }
    await this.storage.put('moves_backfilled', true);
  }

  /** Numbers for the overview: last `days` days, by Cairo day. */
  async overview(days = 30) {
    days = Math.max(1, Math.min(365, Math.round(days)));
    await this.backfillMoves();
    const since = this.now() - days * 86400_000;
    // Keys start with the time, so only the period is read (history can grow for years).
    const moves = [...(await this.storage.list({ prefix: 'move:', start: `move:${new Date(since).toISOString()}` })).values()];
    const first = [...(await this.storage.list({ prefix: 'move:', limit: 1 })).values()][0];
    const daily = new Map();
    for (let i = days - 1; i >= 0; i--) daily.set(cairoDay(this.now() - i * 86400_000), { date: cairoDay(this.now() - i * 86400_000), off: 0, back: 0 });
    const top = new Map();
    const sizes = new Map();
    const orders = new Set();
    let off = 0;
    let back = 0;
    for (const m of moves) {
      const day = daily.get(cairoDay(Date.parse(m.at)));
      for (const c of m.changes) {
        if (c.delta < 0) { off += -c.delta; if (day) day.off += -c.delta; orders.add(m.orderId || m.order); }
        else { back += c.delta; if (day) day.back += c.delta; }
        // ranked by net boxers taken off (a cancelled pack cancels itself out)
        top.set(c.label, (top.get(c.label) || 0) - c.delta);
        const size = /\/\s*([^/()]+)\)\s*$/.exec(c.label)?.[1]?.trim();
        if (size) sizes.set(size, (sizes.get(size) || 0) - c.delta);
      }
    }
    const rank = (m) => [...m].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    return {
      days,
      first_record: first?.at || null,
      pack_orders: orders.size,
      boxers_off: off,
      boxers_back: back,
      net: off - back,
      daily: [...daily.values()],
      top_boxers: rank(top).slice(0, 10).map(([label, n]) => ({ label, n })),
      sizes: rank(sizes).map(([size, n]) => ({ size, n })),
    };
  }
}
