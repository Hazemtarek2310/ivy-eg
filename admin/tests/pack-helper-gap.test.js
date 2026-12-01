// With the IVY pack stock helper on (PACK_HELPER_FROM), build-your-own pack boxers from orders after its start are not
// "to correct by hand": only ready-made packs (and older orders) stay in the stock gap.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-helper-gap-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
process.env.PACK_HELPER_FROM = '2000-01-01T00:00:00Z'; // every sample order is after the start
const { connect } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { loadSample } = await import('../server/sample.js');

let server, base, cookie = '';
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  await loadSample();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};

test('stock gap: build-your-own packs after the helper start are left out; ready-made packs stay', async () => {
  assert.equal((await call('POST', '/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const d = (await call('GET', '/packs')).body;
  assert.equal(d.stock_helper_from, '2000-01-01T00:00:00Z');
  const sum = (kind) => d.packs.filter((p) => p.kind === kind).reduce((s, p) => s + p.pieces_sold, 0);
  assert.ok(sum('byo') > 0, 'the sample has build-your-own packs');
  const gap = d.stock_gap.reduce((s, x) => s + x.units, 0);
  assert.equal(gap, sum('fixed'), 'only ready-made pack pieces remain to correct by hand');
});
