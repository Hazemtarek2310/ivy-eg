// Build-your-own packs have no stock of their own: Shopify's minus number for them is ignored on Products and in alerts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-byo-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');

let server, base, cookie = '';
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};

test('Products: packs (build-your-own and ready-made) have no stock of their own; singles keep theirs; no false low-stock alert', async () => {
  assert.equal((await call('POST', '/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const product = (id, title, status = 'active') => db.query("insert into products(id, title, status, source) values ($1,$2,$3,'shopify')", [id, title, status]);
  const variant = (id, pid, title, inv) => db.query("insert into variants(id, product_id, title, price, inventory, source) values ($1,$2,$3,80000,$4,'shopify')", [id, pid, title, inv]);
  await product('p-byo3', 'Build Your Own Pack (3 Pack)'); await variant('v-byo3', 'p-byo3', 'Default Title', -5);
  await product('p-byo4', 'Build Your Own Pack (4 Pack)'); await variant('v-byo4', 'p-byo4', 'Default Title', -2);
  await product('p-duo', 'Cotton Candy - Pack of 2'); await variant('v-duo-s', 'p-duo', 'S', 4); await variant('v-duo-m', 'p-duo', 'M', 6);
  await product('p-single', 'Black Essential Basics'); await variant('v-s-s', 'p-single', 'S', 12); await variant('v-s-m', 'p-single', 'M', 3);
  await product('p-back', 'Canvas Backpack'); await variant('v-back', 'p-back', 'Default Title', 7);
  const r = await call('GET', '/products');
  const by = Object.fromEntries(r.body.products.map((p) => [p.id, p]));
  assert.equal(by['p-byo3'].byo_pack, true);
  assert.equal(by['p-byo3'].stock, null);
  assert.equal(by['p-byo3'].variants[0].inventory, null);
  assert.equal(by['p-byo3'].variants[0].shopify_inventory, -5);
  assert.equal(by['p-byo4'].stock, null);
  assert.equal(by['p-byo3'].pack, 'byo');
  assert.equal(by['p-duo'].pack, 'fixed');
  assert.equal(by['p-duo'].byo_pack, false);
  assert.equal(by['p-duo'].stock, null); // the Pack of 2 is the same boxers again, not extra stock
  assert.equal(by['p-duo'].variants.find((v) => v.title === 'S').shopify_inventory, 4);
  assert.equal(by['p-single'].pack, null);
  assert.equal(by['p-single'].stock, 15);
  assert.equal(by['p-back'].pack, null); // "Backpack" is not a pack
  const d = await call('GET', '/dashboard');
  const alert = d.body.alerts.find((a) => a.type === 'stock');
  assert.ok(alert, 'the single design with 3 left is low');
  assert.ok(alert.items.some((x) => /Black Essential Basics M: 3/.test(x)), alert.items.join(', '));
  assert.ok(!alert.items.some((x) => /Pack/.test(x)), alert.items.join(', '));
});
