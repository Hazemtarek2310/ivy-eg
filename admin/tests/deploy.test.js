// Hosting on Vercel: scheduled jobs, health check, login limit in the database, storage choice,
// and the Vercel entry point refusing to start without its settings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-deploy-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
delete process.env.CRON_SECRET;
delete process.env.VERCEL;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
delete process.env.VERCEL_ENV;

const { connect, db, withLock } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const storage = await import('../server/storage.js');

let server, base;
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const call = async (method, url, { headers = {}, body } = {}) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...headers }, body: body == null ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const SECRET = 'a-long-cron-secret-for-tests-123';

test('scheduled jobs: off without CRON_SECRET, refused with a wrong or missing key', async () => {
  assert.equal((await call('GET', '/cron/recurring')).status, 503);
  process.env.CRON_SECRET = SECRET;
  assert.equal((await call('GET', '/cron/recurring')).status, 401);
  assert.equal((await call('GET', '/cron/recurring', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await call('GET', '/cron/recurring', { headers: { Authorization: `Bearer ${SECRET}x` } })).status, 401);
  assert.equal((await call('GET', '/cron/sync', { headers: { Authorization: SECRET } })).status, 401, 'the word Bearer is required');
  assert.equal((await call('GET', '/cron/sync', { headers: { Authorization: `bearer   ${SECRET} ` } })).status, 200, 'spaces and lower case are forgiven');
  process.env.CRON_SECRET = `${SECRET}\n`;
  assert.equal((await call('GET', '/cron/sync', { headers: { Authorization: `Bearer ${SECRET}` } })).status, 200, 'a line break pasted into the Vercel setting is forgiven');
  process.env.CRON_SECRET = SECRET;
});

test('recurring expenses through the scheduled job: each month added once, even if run twice at the same time', async () => {
  process.env.CRON_SECRET = SECRET;
  const cat = await db.one('select id from categories order by id limit 1');
  const acc = await db.one("select id from accounts where kind = 'bank'");
  await db.query("insert into recurring(description, amount, category_id, account_id, day_of_month, start_month, active) values ('Shopify plan', 150000, $1, $2, 1, '2026-01', true)", [cat.id, acc.id]);
  const auth = { headers: { Authorization: `Bearer ${SECRET}` } };
  const [a, b] = await Promise.all([call('GET', '/cron/recurring', auth), call('GET', '/cron/recurring', auth)]);
  assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(b.status, 200);
  const rows = await db.rows("select date from transactions where subtype = 'recurring' and deleted_at is null order by date");
  const months = rows.map((r) => r.date.slice(0, 7));
  assert.equal(new Set(months).size, months.length, `a month was added twice: ${months}`);
  assert.ok(months.length >= 1 && months[0] === '2026-01');
  const again = await call('GET', '/cron/recurring', auth);
  assert.equal(again.body.result.created, 0, 'nothing new on a second run');
});

test('Shopify sync job answers "not connected" instead of failing', async () => {
  process.env.CRON_SECRET = SECRET;
  const r = await call('GET', '/cron/sync', { headers: { Authorization: `Bearer ${SECRET}` } });
  assert.equal(r.status, 200);
  assert.equal(r.body.result.shopify, 'not connected');
});

test('health check answers without signing in and tells nothing else', async () => {
  const r = await call('GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
});

test('sign-in limit is kept in the database: 8 wrong tries lock that email for 15 minutes', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'wrong' } })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'owner-password-123' } })).status, 429, 'even the right password waits');
  assert.equal((await db.one("select count from login_attempts where key like 'owner@test.local|%'")).count, 8);
  // Once the window has passed, the right password works again and clears the count.
  await db.query("update login_attempts set first_at = now() - interval '16 minutes'");
  assert.equal((await call('POST', '/auth/login', { body: { email: 'owner@test.local', password: 'owner-password-123' } })).status, 200);
  assert.equal((await db.one('select count(*)::int n from login_attempts')).n, 0);
});

test('the sign-in counter is never in a backup', async () => {
  const { makeBackup } = await import('../server/routes/books.js');
  const b = await makeBackup();
  assert.ok(!('login_attempts' in b.tables));
  assert.ok(!('sessions' in b.tables));
});

test('withLock runs the job (single-process database)', async () => {
  assert.equal(await withLock('job:sync', async () => 42), 42);
  await assert.rejects(() => withLock('nope', async () => 1), /Unknown lock/);
});

test('receipt storage: disk on a computer, private Blob when connected, never a vanishing disk on Vercel', () => {
  assert.equal(storage.kind(), 'disk');
  process.env.VERCEL = '1';
  assert.throws(() => storage.kind(), /Receipt storage is not set up/);
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_token';
  assert.equal(storage.kind(), 'blob');
  delete process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_STORE_ID = 'store_test123';
  assert.equal(storage.kind(), 'blob', 'newer stores give only a store id; Vercel signs in by itself');
  delete process.env.VERCEL; delete process.env.BLOB_STORE_ID;
  assert.equal(storage.MAX_BYTES, 4 * 1024 * 1024, 'one file must fit under the host 4.5 MB limit');
});

test('Vercel entry point: refuses to start without its settings, and says which ones', async () => {
  const saved = { DATABASE_URL: process.env.DATABASE_URL, ADMIN_SECRET_KEY: process.env.ADMIN_SECRET_KEY };
  delete process.env.DATABASE_URL; delete process.env.ADMIN_SECRET_KEY;
  const { default: handler } = await import('../api/index.js');
  const res = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await handler({ url: '/api/health', method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 503);
  assert.match(JSON.parse(res.body).error, /DATABASE_URL, ADMIN_SECRET_KEY, a connected private Blob store/);
  // A preview copy refuses to start, even with every setting present.
  Object.assign(process.env, { VERCEL_ENV: 'preview', DATABASE_URL: 'postgres://x@localhost/x', ADMIN_SECRET_KEY: 'k', BLOB_STORE_ID: 'store_x' });
  const res2 = { ...res, statusCode: 200, body: '' };
  await handler({ url: '/api/health', method: 'GET', headers: {} }, res2);
  assert.equal(res2.statusCode, 503);
  assert.match(JSON.parse(res2.body).error, /preview copy/);
  for (const k of ['VERCEL_ENV', 'DATABASE_URL', 'ADMIN_SECRET_KEY', 'BLOB_STORE_ID']) delete process.env[k];
  Object.assign(process.env, Object.fromEntries(Object.entries(saved).filter(([, v]) => v)));
});

test('a hosted database without ADMIN_SECRET_KEY is refused, so Shopify never silently disconnects', async () => {
  const { setSecret } = await import('../server/settings.js');
  const key = process.env.ADMIN_SECRET_KEY;
  delete process.env.ADMIN_SECRET_KEY;
  process.env.VERCEL = '1';
  await assert.rejects(() => setSecret('test', 'x'), /ADMIN_SECRET_KEY is not set/);
  delete process.env.VERCEL;
  if (key) process.env.ADMIN_SECRET_KEY = key;
});
