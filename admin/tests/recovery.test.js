// Owner login recovery: RESET_OWNER_EMAIL + RESET_OWNER_PASSWORD reset the main owner once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-recovery-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { recoverOwner } = await import('../server/recovery.js');

let server, base;
before(async () => { await connect({ memory: true }); await bootstrap({ log: () => {} }); server = createApp().listen(0); base = `http://127.0.0.1:${server.address().port}/api`; });
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const login = async (email, password) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1' }, body: JSON.stringify({ email, password }) })).status;

test('nothing happens without the settings, or with a weak password', async () => {
  assert.deepEqual(await recoverOwner({}), { done: false, reason: 'not requested' });
  assert.equal((await recoverOwner({ RESET_OWNER_EMAIL: 'x@y.com', RESET_OWNER_PASSWORD: 'short' })).done, false);
  assert.equal(await login('owner@test.local', 'owner-password-123'), 200);
});

test('resets the owner email and password once, ends 2FA and sessions, and asks for a new password', async () => {
  await db.query("update users set totp_secret = 'SECRET' where email = 'owner@test.local'");
  const env = { RESET_OWNER_EMAIL: 'Hazem@Ivy-Wear.com', RESET_OWNER_PASSWORD: 'temporary-pass-42' };
  assert.equal((await recoverOwner(env)).done, true);
  const u = await db.one("select email, must_change_password, totp_secret from users where role = 'owner' order by id limit 1");
  assert.deepEqual(u, { email: 'hazem@ivy-wear.com', must_change_password: true, totp_secret: null });
  assert.equal(await login('hazem@ivy-wear.com', 'temporary-pass-42'), 200);
  assert.equal(await login('owner@test.local', 'owner-password-123'), 401);
  // after the owner chooses a new password, a restart with the same settings changes nothing
  assert.deepEqual(await recoverOwner(env), { done: false, reason: 'already applied' });
  assert.equal((await db.one("select count(*)::int n from audit_log where action = 'owner_recovery'")).n, 1);
});

test('every lock the server takes is registered (an unknown one stops the live server from starting)', async () => {
  const { withLock } = await import('../server/db.js');
  const files = ['api/index.js', 'server/db.js', 'server/routes/cron.js'].map((f) => fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8'));
  const names = new Set(files.flatMap((s) => [...s.matchAll(/withLock\('([^']+)'/g)].map((m) => m[1])));
  for (const s of files) for (const m of s.matchAll(/r\.get\('\/cron\/[^']+', h\(\(req, res\) => job\(req, res, '([^']+)'/g)) names.add(`job:${m[1]}`);
  assert.ok(names.has('owner-recovery') && names.has('job:sync'), [...names].join(','));
  for (const name of names) assert.equal(await withLock(name, async () => 'ran'), 'ran', name);
});
