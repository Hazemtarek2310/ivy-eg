import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, hit, packAttrs } from './fake.js';
import { CHECK_TAG } from '../src/ledger.js';

const BM = 'Black Essential Basics (Black / M)';
const WL = 'White Essential Basics (White / L)';
const PS = 'Pink Cotton Candy (Pink / S)';
const O = 'gid://shopify/Order/1';

function newPackOrder(shop, extra = {}) {
  return shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, WL, PS) }], ...extra });
}

test('a new pack order takes its boxers off Shopify stock once', async () => {
  const { ps, shop } = setup();
  newPackOrder(shop);
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.level('White Essential Basics', 'L'), 9);
  assert.equal(shop.level('Pink Cotton Candy', 'S'), 9);
  assert.equal(shop.applied, 1);
  // Shopify sends orders/updated, orders/create again, ... : nothing more happens.
  await hit(ps, O); await hit(ps, O);
  assert.equal(shop.applied, 1);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.catalogReads, 1); // matched once, then frozen
});

test('a cancellation (several webhooks at once) puts each boxer back exactly once', async () => {
  const { ps, shop } = setup();
  newPackOrder(shop);
  await hit(ps, O);
  shop.cancel(O);
  // orders/cancelled + refunds/create + orders/updated arrive together, before the alarm runs
  await Promise.all([ps.enqueue(O), ps.enqueue(O), ps.enqueue(O)]);
  await Promise.all([ps.alarm(), ps.alarm()]);
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
  assert.equal(shop.level('White Essential Basics', 'L'), 10);
  assert.equal(shop.applied, 2);
});

test('a lost reply is retried with the same key and Shopify applies it only once', async () => {
  const { ps, shop, storage } = setup();
  newPackOrder(shop);
  shop.loseNextReply = 1; // Shopify applies the change, but the reply never arrives
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.ok((await storage.get(`order:${O}`)).pending, 'kept as pending');
  assert.ok(await storage.get(`dirty:${O}`), 'still queued');
  await ps.alarm(); // the retry
  assert.equal(shop.level('Black Essential Basics', 'M'), 9, 'not taken off twice');
  assert.equal(shop.applied, 1);
  assert.equal(shop.adjustCalls, 2);
  assert.equal((await storage.get(`order:${O}`)).pending, null);
});

test('a lost reply followed by a cancellation: the interrupted change is finished first, then reversed', async () => {
  const { ps, shop } = setup();
  newPackOrder(shop);
  shop.loseNextReply = 1;
  await hit(ps, O);
  shop.cancel(O);
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
  assert.equal(shop.applied, 2);
});

test('Shopify down: nothing is lost, it catches up later', async () => {
  const { ps, shop, storage } = setup();
  newPackOrder(shop);
  shop.down = true;
  await hit(ps, O);
  assert.ok(await storage.get(`dirty:${O}`));
  assert.ok(storage.alarm, 'a retry is scheduled');
  shop.down = false;
  await ps.alarm();
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('an interrupted change older than a day is not resent: the order is flagged for a person', async () => {
  const { ps, shop, storage, clock } = setup();
  newPackOrder(shop);
  shop.loseNextReply = 1;
  await hit(ps, O); // applied in Shopify, reply lost: pending
  assert.ok((await storage.get(`order:${O}`)).pending);
  clock.t += 25 * 3600_000;
  await ps.alarm();
  const after = await storage.get(`order:${O}`);
  assert.ok(after.check, 'waiting for a person');
  assert.equal(after.pending, null);
  assert.ok(shop.tags.get(O)?.has(CHECK_TAG), 'tagged in Shopify');
  const st = await ps.status();
  assert.equal(st.needs_a_look[0].kind, 'check');
  // a person confirms the stock did change: the helper takes it from there, nothing is sent twice
  await ps.resolve({ orderId: O, applied: true });
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.applied, 1);
  shop.cancel(O);
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
});

test('Shopify refuses the change: nothing changed, the order is flagged, no endless retry', async () => {
  const { ps, shop, storage } = setup();
  newPackOrder(shop);
  shop.failNextAdjust = { userErrors: [{ field: ['input'], message: 'The inventory item is not stocked at the location' }] };
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
  assert.equal(await storage.get(`dirty:${O}`), undefined);
  const L = await storage.get(`order:${O}`);
  assert.equal(L.problems.at(-1).type, 'refused');
  assert.ok(shop.tags.get(O)?.has(CHECK_TAG));
  // the next webhook tries again (the problem may be fixed by then)
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('a Shopify 500 is treated as unknown: kept pending and retried with the same key', async () => {
  const { ps, shop, storage } = setup();
  newPackOrder(shop);
  shop.failNextAdjust = { status: 500 };
  await hit(ps, O);
  assert.ok((await storage.get(`order:${O}`)).pending);
  await ps.alarm();
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.applied, 1);
});

test('orders placed before the start are never touched, even when cancelled later', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, createdAt: '2026-11-09T23:00:00Z', lines: [{ customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, O, '2026-11-10T01:00:00+02:00'); // same moment as 23:00Z, written in Cairo time
  shop.cancel(O);
  await hit(ps, O);
  assert.equal(shop.adjustCalls, 0);
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
});

test('switched off (no START_AT): webhooks are ignored', async () => {
  const { ps, shop } = setup({ START_AT: '' });
  newPackOrder(shop);
  assert.match((await ps.enqueue(O)).ignored, /not switched on/);
  await ps.alarm();
  assert.equal(shop.orderReads, 0);
});

test('preview mode (DRY_RUN) logs what it would do and changes nothing', async () => {
  const { ps, shop, env } = setup({ DRY_RUN: 'true', LOCATION_ID: '' });
  newPackOrder(shop);
  await hit(ps, O);
  await hit(ps, O);
  assert.equal(shop.adjustCalls, 0);
  const st = await ps.status();
  assert.equal(st.log.filter((x) => x.action === 'preview').length, 1, 'logged once, not on every webhook');
  assert.deepEqual(st.log[0].changes.sort(), [`${BM} -1`, `${PS} -1`, `${WL} -1`].sort());
  // switching to live sends it for real
  env.DRY_RUN = 'false'; env.LOCATION_ID = 'gid://shopify/Location/1';
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('live mode without a location waits instead of guessing', async () => {
  const { ps, shop, storage } = setup({ LOCATION_ID: '' });
  newPackOrder(shop);
  await hit(ps, O);
  assert.equal(shop.orderReads, 0);
  assert.ok(await storage.get(`dirty:${O}`));
  assert.deepEqual((await ps.status()).config.missing, ['LOCATION_ID']);
});

test('an unknown boxer: order tagged pack-stock-check and shown on the status page', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, 'Green Something (Green / M)', PS) }] });
  await hit(ps, O);
  assert.equal(shop.adjustCalls, 0);
  assert.ok(shop.tags.get(O)?.has(CHECK_TAG));
  const st = await ps.status();
  assert.equal(st.needs_a_look[0].problems[0].type, 'unmatched');
});

test('a refund marked restocked puts that pack back; NO_RESTOCK does not', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, lines: [{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 8);
  shop.refund(O, 0, 1, 'NO_RESTOCK');
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 8);
  shop.refund(O, 0, 1, 'RETURN');
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('the hourly sweep re-registers missing webhooks and catches an order whose webhook never came', async () => {
  const { ps, shop, storage } = setup();
  await storage.put('origin', 'https://ivy-pack-stock.example.workers.dev');
  newPackOrder(shop); // no webhook at all
  const r = await ps.sweep();
  assert.equal(r.queued, 1);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.hooks.length, 5);
  assert.ok(shop.hooks.every((h) => h.uri === 'https://ivy-pack-stock.example.workers.dev/webhooks'));
  await ps.sweep();
  assert.equal(shop.hooks.length, 5, 'not registered twice');
  assert.equal(shop.applied, 1);
});

test('setup saves the address, registers the webhooks and lists the locations', async () => {
  const { ps, shop, storage } = setup({ LOCATION_ID: '', DRY_RUN: 'true' });
  const r = await ps.setup('https://ivy-pack-stock.example.workers.dev');
  assert.equal(r.hooks.created.length, 5);
  assert.equal(r.locations[0].id, 'gid://shopify/Location/1');
  assert.equal(await storage.get('origin'), 'https://ivy-pack-stock.example.workers.dev');
  assert.equal(shop.hooks.length, 5);
});

test('the work survives a restart of the object (state lives in storage, not memory)', async () => {
  const { shop, storage, make } = setup();
  newPackOrder(shop);
  shop.loseNextReply = 1;
  await hit(make(), O);
  const fresh = make(); // new instance, same storage
  await fresh.alarm();
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.applied, 1);
});

test('two pack lines with the same boxer are sent as one change for that boxer', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, BM, WL) }, { customAttributes: packAttrs(BM, PS, PS) }] });
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 7);
  assert.equal(shop.level('Pink Cotton Candy', 'S'), 8);
  assert.equal(shop.applied, 1);
});

test('a cancellation that arrives while the same order is being worked on is not lost', async () => {
  const { ps, shop, storage } = setup();
  newPackOrder(shop);
  let release;
  shop.holdOrderRead = new Promise((r) => { release = r; });
  await ps.enqueue(O);
  const run = ps.alarm(); // reads the order (not cancelled yet), then waits on the slow reply
  await new Promise((r) => setTimeout(r, 5));
  shop.cancel(O);
  await ps.enqueue(O); // orders/cancelled arrives mid-run
  release();
  await run;
  assert.equal(shop.level('Black Essential Basics', 'M'), 9, 'first run took the boxers off');
  assert.ok(await storage.get(`dirty:${O}`), 'the cancellation is still queued');
  assert.ok(storage.alarm, 'and another run is scheduled');
  await ps.alarm();
  assert.equal(shop.level('Black Essential Basics', 'M'), 10, 'put back without waiting for the hourly check');
});

test('the client secret is always required (it is what checks each webhook is really from Shopify)', async () => {
  const { ps } = setup({ SHOPIFY_CLIENT_SECRET: '', SHOPIFY_ACCESS_TOKEN: 'shpat_x' });
  assert.deepEqual((await ps.config()).missing, ['SHOPIFY_CLIENT_SECRET']);
  const t = setup({ SHOPIFY_CLIENT_ID: '', SHOPIFY_ACCESS_TOKEN: 'shpat_x' });
  assert.equal((await t.ps.config()).ok, true);
});

test('going live with a later START_AT never takes preview-period orders off', async () => {
  const { ps, shop, env, clock } = setup({ DRY_RUN: 'true' });
  newPackOrder(shop); // placed 10:00, previewed only (maybe corrected by hand meanwhile)
  await hit(ps, O, '2026-11-10T10:00:00Z');
  env.DRY_RUN = 'false';
  env.START_AT = '2026-11-11T09:00:00Z';
  clock.t = Date.parse('2026-11-11T09:30:00Z');
  await hit(ps, O); // a later webhook for that old order
  await ps.sweep();
  assert.equal(shop.adjustCalls, 0);
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
});
