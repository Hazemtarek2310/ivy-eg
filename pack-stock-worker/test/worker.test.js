import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker, { verifyShopifyHmac, orderFromWebhook } from '../src/index.js';
import { setup, packAttrs } from './fake.js';

const sign = (body, secret) => crypto.createHmac('sha256', secret).update(body, 'utf8').digest('base64');

function wire(envOver = {}) {
  const s = setup(envOver);
  const env = { ...s.env, PACK: { idFromName: () => 'main', get: () => ({ fetch: (url, init) => s.ps.fetch(new Request(url, init)) }) } };
  return { ...s, env };
}

const hook = (env, topic, payload, { secret = env.SHOPIFY_CLIENT_SECRET, shop = env.SHOP } = {}) => {
  const body = JSON.stringify(payload);
  return worker.fetch(new Request('https://helper.example/webhooks', {
    method: 'POST', body,
    headers: { 'X-Shopify-Hmac-Sha256': sign(body, secret), 'X-Shopify-Topic': topic, 'X-Shopify-Shop-Domain': shop, 'Content-Type': 'application/json' },
  }), env);
};

test('signature check: right secret passes, wrong secret or edited body fails', async () => {
  const body = new TextEncoder().encode('{"id":1,"note":"عربي"}');
  const good = crypto.createHmac('sha256', 's3').update(body).digest('base64');
  assert.equal(await verifyShopifyHmac(body, good, 's3'), true);
  assert.equal(await verifyShopifyHmac(body, good, 'other'), false);
  assert.equal(await verifyShopifyHmac(new TextEncoder().encode('{"id":2}'), good, 's3'), false);
  assert.equal(await verifyShopifyHmac(body, 'not base64 !!', 's3'), false);
  assert.equal(await verifyShopifyHmac(body, null, 's3'), false);
});

test('which order a webhook is about, for each topic', () => {
  assert.deepEqual(orderFromWebhook('orders/create', { id: 5, admin_graphql_api_id: 'gid://shopify/Order/5', created_at: 'T' }), { orderId: 'gid://shopify/Order/5', createdAt: 'T' });
  assert.deepEqual(orderFromWebhook('orders/cancelled', { id: 6 }), { orderId: 'gid://shopify/Order/6', createdAt: null });
  assert.deepEqual(orderFromWebhook('refunds/create', { id: 99, order_id: 7 }), { orderId: 'gid://shopify/Order/7', createdAt: null });
  assert.deepEqual(orderFromWebhook('orders/edited', { order_edit: { order_id: 8 } }), { orderId: 'gid://shopify/Order/8', createdAt: null });
  assert.equal(orderFromWebhook('products/update', { id: 1 }), null);
});

test('a signed orders/create webhook queues the order; the alarm takes the boxers off', async () => {
  const { env, ps, shop } = wire();
  shop.addOrder({ id: 'gid://shopify/Order/1', lines: [{ customAttributes: packAttrs('Black Essential Basics (Black / M)') }] });
  const r = await hook(env, 'orders/create', { id: 1, admin_graphql_api_id: 'gid://shopify/Order/1', created_at: '2026-11-10T10:00:00Z' });
  assert.equal(r.status, 200);
  await ps.alarm();
  assert.equal(shop.level('Black Essential Basics', 'M'), 9);
});

test('forged or wrong-shop webhooks are rejected and queue nothing', async () => {
  const { env, storage } = wire();
  assert.equal((await hook(env, 'orders/create', { id: 1 }, { secret: 'guess' })).status, 401);
  assert.equal((await hook(env, 'orders/create', { id: 1 }, { shop: 'evil.myshopify.com' })).status, 401);
  assert.equal((await storage.list({ prefix: 'dirty:' })).size, 0);
});

test('owner routes need the admin key; without it they look like they do not exist', async () => {
  const { env } = wire();
  assert.equal((await worker.fetch(new Request('https://helper.example/status'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('https://helper.example/status', { headers: { Authorization: 'Bearer wrong-key-0000000000' } }), env)).status, 404);
  const ok = await worker.fetch(new Request('https://helper.example/status', { headers: { Authorization: `Bearer ${env.ADMIN_KEY}` } }), env);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).config.ok, true);
  // a too-short admin key disables the owner routes entirely
  assert.equal((await worker.fetch(new Request('https://helper.example/status', { headers: { Authorization: 'Bearer short' } }), { ...env, ADMIN_KEY: 'short' })).status, 404);
});

test('POST /setup registers webhooks at this helper\'s own address', async () => {
  const { env, shop } = wire();
  const r = await worker.fetch(new Request('https://ivy-pack-stock.acct.workers.dev/setup', { method: 'POST', headers: { Authorization: `Bearer ${env.ADMIN_KEY}` } }), env);
  assert.equal(r.status, 200);
  assert.equal(shop.hooks.length, 5);
  assert.equal(shop.hooks[0].uri, 'https://ivy-pack-stock.acct.workers.dev/webhooks');
});
