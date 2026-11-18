import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { verifySessionToken, signSessionToken } from '../src/auth.js';
import { setup, hit, packAttrs, ENV } from './fake.js';

const BM = 'Black Essential Basics (Black / M)';
const WL = 'White Essential Basics (White / L)';
const PS = 'Pink Cotton Candy (Pink / S)';
const O = 'gid://shopify/Order/1';
const NOW = Date.parse('2026-11-10T10:05:00Z');
const claims = (over = {}) => ({ iss: `https://${ENV.SHOP}/admin`, dest: `https://${ENV.SHOP}`, aud: ENV.SHOPIFY_CLIENT_ID, sub: '42', exp: Math.floor(NOW / 1000) + 60, nbf: Math.floor(NOW / 1000) - 1, iat: Math.floor(NOW / 1000) - 1, jti: 'x', sid: 'y', ...over });

test('session token: a real one passes; expired, wrong app, wrong shop, bad signature, alg none all fail', async () => {
  assert.equal((await verifySessionToken(await signSessionToken(claims(), ENV.SHOPIFY_CLIENT_SECRET), ENV, NOW))?.sub, '42');
  assert.equal(await verifySessionToken(await signSessionToken(claims({ exp: Math.floor(NOW / 1000) - 60 }), ENV.SHOPIFY_CLIENT_SECRET), ENV, NOW), null);
  assert.equal(await verifySessionToken(await signSessionToken(claims({ nbf: Math.floor(NOW / 1000) + 120 }), ENV.SHOPIFY_CLIENT_SECRET), ENV, NOW), null);
  assert.equal(await verifySessionToken(await signSessionToken(claims({ aud: 'other-app' }), ENV.SHOPIFY_CLIENT_SECRET), ENV, NOW), null);
  assert.equal(await verifySessionToken(await signSessionToken(claims({ dest: 'https://evil.myshopify.com', iss: 'https://evil.myshopify.com/admin' }), ENV.SHOPIFY_CLIENT_SECRET), ENV, NOW), null);
  assert.equal(await verifySessionToken(await signSessionToken(claims({ iss: 'https://evil.myshopify.com/admin' }), ENV.SHOPIFY_CLIENT_SECRET), ENV, NOW), null);
  assert.equal(await verifySessionToken(await signSessionToken(claims(), 'wrong-secret'), ENV, NOW), null);
  const [, p] = (await signSessionToken(claims(), ENV.SHOPIFY_CLIENT_SECRET)).split('.');
  const none = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' })).replace(/=+$/, '');
  assert.equal(await verifySessionToken(`${none}.${p}.`, ENV, NOW), null);
  assert.equal(await verifySessionToken('garbage', ENV, NOW), null);
  assert.equal(await verifySessionToken('', ENV, NOW), null);
});

function wire(envOver = {}) {
  const s = setup(envOver);
  const env = { ...s.env, PACK: { idFromName: () => 'main', get: () => ({ fetch: (url, init) => s.ps.fetch(new Request(url, init)) }) } };
  return { ...s, env };
}
// The worker checks tokens against the real clock; sign them for "now".
const liveToken = (over = {}) => {
  const t = Math.floor(Date.now() / 1000);
  return signSessionToken(claims({ exp: t + 60, nbf: t - 1, iat: t - 1, ...over }), ENV.SHOPIFY_CLIENT_SECRET);
};
const call = async (env, method, path, body, token) => worker.fetch(new Request(`https://helper.example${path}`, {
  method, headers: { Authorization: `Bearer ${token ?? (await liveToken())}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
}), env);

test('the screen loads with App Bridge and may only be framed by this store\'s admin', async () => {
  const { env } = wire();
  const r = await worker.fetch(new Request('https://helper.example/app'), env);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Content-Security-Policy'), `frame-ancestors https://${ENV.SHOP} https://admin.shopify.com;`);
  const html = await r.text();
  assert.match(html, /<meta name="shopify-api-key" content="id">\n<script src="https:\/\/cdn\.shopify\.com\/shopifycloud\/app-bridge\.js"><\/script>/);
  assert.doesNotMatch(html, /shh-secret/, 'the client secret never reaches the page');
  assert.doesNotMatch(html, new RegExp(ENV.ADMIN_KEY), 'nor the admin key');
});

test('screen data needs a valid Shopify session token', async () => {
  const { env } = wire();
  assert.equal((await call(env, 'GET', '/api/status', null, 'nope')).status, 401);
  assert.equal((await call(env, 'GET', '/api/status', null, await liveToken({ aud: 'x' }))).status, 401);
  assert.equal((await call(env, 'GET', '/api/status', null, ENV.ADMIN_KEY)).status, 401, 'the admin key is not a screen login');
  const ok = await call(env, 'GET', '/api/status');
  assert.equal(ok.status, 200);
  const s = await ok.json();
  assert.equal(s.config.mode, 'live');
  assert.equal(s.location_name, 'Shop location');
  assert.equal((await call(env, 'DELETE', '/api/status')).status, 404);
});

test('settings from the screen override wrangler.toml and say where they come from', async () => {
  const { env } = wire({ DRY_RUN: 'true' });
  let r = await (await call(env, 'GET', '/api/status')).json();
  assert.equal(r.config.mode, 'preview');
  assert.equal(r.config.source.mode, 'wrangler.toml');
  r = await (await call(env, 'PUT', '/api/settings', { refund_mode: 'always' })).json();
  assert.equal(r.config.refundMode, 'always');
  assert.equal(r.config.source.refund, 'screen');
  assert.equal((await call(env, 'PUT', '/api/settings', { mode: 'turbo' })).status, 400);
});

test('going live from preview moves the start to now, so preview orders are never taken off', async () => {
  const { ps, shop, clock } = setup({ DRY_RUN: 'true' });
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, O, '2026-11-10T10:00:00Z');
  clock.t += 3600_000;
  const r = await ps.updateSettings({ mode: 'live' });
  assert.equal(r.config.mode, 'live');
  assert.equal(r.config.start, new Date(clock.t).toISOString());
  await hit(ps, O);
  await ps.sweep();
  assert.equal(shop.adjustCalls, 0);
});

test('moving the start earlier needs an explicit confirm', async () => {
  const { ps } = setup();
  await assert.rejects(ps.updateSettings({ start_at: '2026-11-01T00:00:00Z' }), (e) => e.status === 409);
  const r = await ps.updateSettings({ start_at: '2026-11-01T00:00:00Z', confirm_earlier: true });
  assert.equal(r.config.start, '2026-11-01T00:00:00.000Z');
  const later = await ps.updateSettings({ start_at: '2026-11-12T00:00:00+02:00' });
  assert.equal(later.config.start, '2026-11-11T22:00:00.000Z', 'later needs no confirm');
  await assert.rejects(ps.updateSettings({ start_at: 'soon' }), (e) => e.status === 400);
});

test('paused: orders wait without the helper waking itself up; resuming handles them', async () => {
  const { ps, shop, storage } = setup();
  await ps.updateSettings({ mode: 'paused' });
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, WL, PS) }] });
  await ps.enqueue(O);
  assert.equal(storage.alarm, null, 'no wake-up scheduled while paused');
  await ps.alarm();
  assert.equal(storage.alarm, null, 'and an alarm run does not reschedule itself');
  assert.equal(shop.orderReads, 0);
  assert.equal((await ps.sweep()).skipped, 'paused');
  await ps.updateSettings({ mode: 'live' });
  assert.ok(storage.alarm, 'resuming schedules a run');
  await ps.alarm();
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('switching the refund rule back and forth never moves stock twice', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, lines: [{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 8);
  await ps.updateSettings({ refund_mode: 'always' });
  shop.refund(O, 0, 1, 'NO_RESTOCK'); // under "every refund", this one puts its pack back
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  await ps.updateSettings({ refund_mode: 'flag' });
  await hit(ps, O); await ps.sweep();
  assert.equal(shop.level('Black Essential Basics', 'M'), 9, 'not taken off again after switching back');
  await ps.updateSettings({ refund_mode: 'always' });
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9, 'nor put back twice');
  shop.refund(O, 0, 1, 'NO_RESTOCK'); // a NEW refund under "only restocked": stays off
  await ps.updateSettings({ refund_mode: 'flag' });
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('orders handled before refund decisions existed keep their stock on the first re-check', async () => {
  const { ps, shop, storage } = setup();
  shop.addOrder({ id: O, lines: [{ quantity: 2, customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, O);
  shop.refund(O, 0, 1, 'RETURN');
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  const L = await storage.get(`order:${O}`);
  delete L.refunds; // what a ledger written by the earlier version looks like
  await storage.put(`order:${O}`, L);
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  assert.equal(shop.applied, 2);
});

test('overview counts pack orders, boxers off and back, top boxers and sizes', async () => {
  const { ps, shop, clock } = setup();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, BM, PS) }] });
  await hit(ps, O);
  clock.t += 86400_000;
  shop.addOrder({ id: 'gid://shopify/Order/2', lines: [{ customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, 'gid://shopify/Order/2');
  shop.cancel('gid://shopify/Order/2');
  await hit(ps, 'gid://shopify/Order/2');
  const o = await ps.overview(7);
  assert.equal(o.pack_orders, 2);
  assert.equal(o.boxers_off, 6);
  assert.equal(o.boxers_back, 3);
  assert.equal(o.net, 3);
  assert.deepEqual(o.top_boxers[0], { label: BM, n: 2 });
  assert.deepEqual(o.sizes.map((s) => s.size), ['M', 'S']);
  assert.equal(o.daily.length, 7);
  assert.equal(o.daily.at(-1).off, 3);
  assert.equal(o.daily.at(-1).back, 3);
  assert.equal(o.daily.at(-2).off, 3);
});

test('overview fills in changes made before the screen existed, from the log, once', async () => {
  const { ps, storage } = setup();
  await storage.put('log', [{ at: '2026-11-10T09:00:00.000Z', order: '#1006', action: 'sent', changes: [`${BM} -1`, `${PS} -2`] }, { at: '2026-11-10T08:00:00.000Z', order: '#1005', action: 'preview', changes: [`${BM} -1`] }]);
  const o = await ps.overview(30);
  assert.equal(o.boxers_off, 3);
  assert.equal(o.pack_orders, 1);
  assert.equal((await ps.overview(30)).boxers_off, 3, 'not counted twice');
});

test('needs a look: try again after fixing a product, or mark fixed by hand', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, 'Green Basics (Green / M)', PS) }] });
  await hit(ps, O);
  assert.equal((await ps.status()).needs_a_look.length, 1);
  shop.products.push({ title: 'Green Basics', variants: { nodes: [{ id: 'gid://shopify/ProductVariant/50', title: 'Green / M', inventoryItem: { id: 'gid://shopify/InventoryItem/50', tracked: true } }] } });
  shop.stock.set('gid://shopify/InventoryItem/50', 5);
  ps.catalog = null;
  const r = await ps.retry({ orderId: O });
  assert.equal(r.flag, null, 'cleared');
  assert.equal(shop.stock.get('gid://shopify/InventoryItem/50'), 4);

  const O2 = 'gid://shopify/Order/2';
  shop.addOrder({ id: O2, lines: [{ customAttributes: packAttrs('Mystery (X / M)') }] });
  await hit(ps, O2);
  await ps.dismiss({ orderId: O2 });
  assert.equal((await ps.status()).needs_a_look.length, 0);
  shop.cancel(O2);
  await hit(ps, O2);
  assert.equal((await ps.status()).needs_a_look.length, 0, 'left alone from then on');
});

test('screen actions through the API: resolve an interrupted change', async () => {
  const { env, ps, shop, clock } = wire();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM) }] });
  shop.loseNextReply = 1;
  await hit(ps, O);
  clock.t += 25 * 3600_000;
  await ps.alarm();
  const st = await (await call(env, 'GET', '/api/status')).json();
  assert.equal(st.needs_a_look[0].kind, 'check');
  const r = await call(env, 'POST', '/api/resolve', { orderId: O, applied: true });
  assert.equal(r.status, 200);
  assert.equal((await (await call(env, 'GET', '/api/status')).json()).needs_a_look.length, 0);
  assert.equal((await call(env, 'POST', '/api/resolve', { orderId: O, applied: true })).status, 404);
});

test('a change made by this version is never counted twice by the one-time fill-in', async () => {
  const { ps, shop } = setup();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, PS) }] });
  await hit(ps, O); // records a move AND a log entry
  const o = await ps.overview(30); // first overview runs the fill-in
  assert.equal(o.boxers_off, 2);
});

test('after the start moves later, the hourly check still catches a missed cancellation', async () => {
  const { ps, shop, clock } = setup();
  shop.addOrder({ id: O, lines: [{ customAttributes: packAttrs(BM, WL, PS) }] });
  await hit(ps, O);
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
  clock.t += 3600_000;
  await ps.updateSettings({ start_at: new Date(clock.t).toISOString() });
  shop.cancel(O); // the cancellation webhook never arrives
  shop.sweepQueries = [];
  await ps.sweep();
  assert.equal(shop.level('Black Essential Basics', 'M'), 10);
});

test('once live, Preview is refused (only Live and Paused)', async () => {
  const { ps } = setup();
  await assert.rejects(ps.updateSettings({ mode: 'preview' }), (e) => e.status === 409);
  await ps.updateSettings({ mode: 'paused' });
  await assert.rejects(ps.updateSettings({ mode: 'preview' }), (e) => e.status === 409);
  const p = setup({ DRY_RUN: 'true' });
  assert.equal((await p.ps.updateSettings({ mode: 'paused' })).config.mode, 'paused', 'before going live, pausing a preview is fine');
});

test('resume returns to the mode before the pause; a paused preview can still go live (start moves to now)', async () => {
  const live = setup();
  await live.ps.updateSettings({ mode: 'paused' });
  assert.equal((await live.ps.config()).pausedFrom, 'live');
  const pre = setup({ DRY_RUN: 'true' });
  await pre.ps.updateSettings({ mode: 'paused' });
  assert.equal((await pre.ps.config()).pausedFrom, 'preview');
  assert.equal((await pre.ps.updateSettings({ mode: 'preview' })).config.mode, 'preview');
  await pre.ps.updateSettings({ mode: 'paused' });
  pre.clock.t += 60_000;
  const r = await pre.ps.updateSettings({ mode: 'live' });
  assert.equal(r.config.start, new Date(pre.clock.t).toISOString());
});
